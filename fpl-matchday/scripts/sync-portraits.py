"""Build a transparent, same-origin WebP pack from the current FPL roster."""

from concurrent.futures import ThreadPoolExecutor
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
FPL = 'https://fantasy.premierleague.com/api/bootstrap-static/'
HEADSHOTS = 'https://resources.premierleague.com/premierleague25/photos/players/110x140'
FOIL_HEADSHOTS = 'https://resources.premierleague.com/premierleague25/photos/players/500x500'
BADGES = 'https://resources.premierleague.com/premierleague25/badges'


def download(url):
    for delay in (0, 0.5, 1.5):
        sleep(delay)
        try:
            with urlopen(Request(url, headers={'User-Agent': 'FPL Matchday Portrait Sync/1.0'}), timeout=10) as response:
                return response.read()
        except HTTPError as error:
            if error.code in (403, 404):
                return None
            if error.code != 429 and error.code < 500:
                raise
        except (URLError, TimeoutError):
            continue
    raise RuntimeError(f'Could not fetch {url}')


def create_asset(code, directory, size, *, foil=False):
    source = download(f'{FOIL_HEADSHOTS if foil else HEADSHOTS}/{code}.png')
    if source is None:
        return None
    with Image.open(BytesIO(source)) as official:
        image = official.convert('RGBA')
    low, high = image.getchannel('A').getextrema()
    if low != 0 or high == 0:
        return None
    if size == (220, 280) and (image.width < size[0] or image.height < size[1]):
        return None
    if foil and image.size != size:
        return None
    image.thumbnail(size, Image.Resampling.LANCZOS)
    output = BytesIO()
    if foil:
        image.save(output, format='WEBP', lossless=True, method=6)
    else:
        image.save(output, format='WEBP', quality=82, alpha_quality=100, method=4)
    content = output.getvalue()
    filename = f'{code}-{sha256(content).hexdigest()[:10]}.webp'
    (directory / filename).write_bytes(content)
    return filename


def sync_badges(bootstrap):
    season = bootstrap['events'][0]['deadline_time'][:4]
    directory = ROOT / 'public' / 'badges' / season
    directory.mkdir(parents=True, exist_ok=True)

    def save(team):
        code = int(team['code'])
        content = download(f'{BADGES}/{code}.svg')
        if content and b'<svg' in content:
            (directory / f'{code}.svg').write_bytes(b'\n'.join(line.rstrip() for line in content.splitlines()) + b'\n')
            return True
        return False

    with ThreadPoolExecutor(max_workers=8) as pool:
        print(f'{sum(pool.map(save, bootstrap["teams"]))} official club crests')


def sync_foil_portraits(codes):
    directory = ROOT / 'public' / 'portraits-foil'
    directory.mkdir(parents=True, exist_ok=True)
    index = ROOT / 'src' / 'portrait-foil-index.json'
    catalog = json.loads(index.read_text(encoding='utf-8')) if index.exists() else {}
    assets = catalog.setdefault('assets', {})
    for code in dict.fromkeys(codes):
        filename = create_asset(code, directory, (500, 500), foil=True)
        if filename:
            assets[str(code)] = filename
        else:
            print(f'{code}: no transparent 500×500 original')
    index.write_text(json.dumps(catalog, indent=2) + '\n', encoding='utf-8')


def sync_card_labels(bootstrap, season, codes):
    positions = {t['id']: t['singular_name'].upper() for t in bootstrap['element_types']}
    players = {}
    for player in bootstrap['elements']:
        if player['code'] not in codes:
            continue
        given, surname = player['first_name'].strip(), player['second_name'].strip()
        display = player['web_name'].strip()
        if display.startswith(given + ' '):
            surname = display[len(given) + 1:]
        elif display in given.split() or len(given) > 16:
            given, surname = '', display
        elif display.startswith(given[:1] + '.') and len(surname.split()) > 1:
            surname = surname.split()[0]
        elif len(surname) > 15:
            given, surname = '', display
        elif display in surname.split():
            surname = display
        players[player['code']] = dict(given=given, surname=surname, position=positions[player['element_type']])
    index = ROOT / 'src' / 'card-portrait-labels.json'
    index.write_text(json.dumps(dict(season=season, players=players), ensure_ascii=False,
                                sort_keys=True, indent=2) + '\n', encoding='utf-8')


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--resume', action='store_true', help='Reuse files already downloaded during an interrupted refresh')
    parser.add_argument('--hd', action='store_true', help='Build the optional 220×280 Personal portrait pack')
    parser.add_argument('--foil', type=int, nargs='+', metavar='CODE', help='Add official 500×500 originals for these earned-card players')
    args = parser.parse_args()
    if args.foil:
        sync_foil_portraits(args.foil)
        return
    bootstrap = json.loads(download(FPL))
    if not args.hd:
        sync_badges(bootstrap)
    season = bootstrap['events'][0]['deadline_time'][:4]
    size = (220, 280) if args.hd else (110, 140)
    directory = ROOT / 'public' / ('portraits-hd' if args.hd else 'portraits') / season
    directory.mkdir(parents=True, exist_ok=True)
    codes = sorted({p['code'] for p in bootstrap['elements'] if p['can_select'] and not p['removed'] and not p['has_temporary_code']})
    assets = {int(path.name.split('-')[0]): path.name for path in directory.glob('[0-9]*-*.webp')} if args.resume else {}
    assets = {code: assets[code] for code in codes if code in assets}
    pending = [code for code in codes if code not in assets]
    missing = []
    with ThreadPoolExecutor(max_workers=12) as pool:
        for code, filename in zip(pending, pool.map(lambda code: create_asset(code, directory, size), pending)):
            if filename:
                assets[code] = filename
            else:
                missing.append(code)
    if not assets:
        raise RuntimeError('No transparent official photos were found')
    sync_card_labels(bootstrap, season, set(codes))
    if args.hd:
        (ROOT / 'src' / 'portrait-hd-index.json').write_text(json.dumps({
            'season': season, 'assets': assets,
        }, separators=(',', ':')) + '\n', encoding='utf-8')
        print(f'{season}: {len(assets)} transparent 220×280 player photos, {len(missing)} unavailable')
        return
    placeholder = create_asset('placeholder', directory, size)
    if not placeholder:
        raise RuntimeError('Official transparent placeholder unavailable')
    (ROOT / 'src' / 'portrait-index.json').write_text(json.dumps({
        'season': season, 'placeholder': placeholder, 'assets': assets, 'missing': missing,
    }, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'{season}: {len(assets)} transparent player photos, {len(missing)} unavailable')


if __name__ == '__main__':
    main()
