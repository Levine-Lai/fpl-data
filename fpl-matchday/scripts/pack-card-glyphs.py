"""Run with fonttools[woff] when refreshing the local Montserrat card lettering."""
import json
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

src = Path(__file__).resolve().parents[1] / 'src'
# Include the Latin alphabets used in FPL names, including their uppercase forms.
letters = set(" '-.0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz’")
for filename in ['card-portrait-labels.json', 'card-workbench.json', 'album-roster.json']:
    data = (src / filename).read_text(encoding='utf8')
    letters.update(ch for ch in data + data.upper() if ch.isalpha())

glyphs = {}
for subset in ['latin', 'latin-ext']:
    font = TTFont(src / 'fonts' / f'montserrat-{subset}.woff2')
    instantiateVariableFont(font, {'wght': 800}, inplace=True)
    assert font['head'].unitsPerEm == 1000
    cmap = font.getBestCmap()
    glyph_set = font.getGlyphSet()
    for char in sorted(letters - glyphs.keys()):
        if ord(char) not in cmap:
            continue
        glyph = glyph_set[cmap[ord(char)]]
        path = SVGPathPen(glyph_set, ntos=lambda v: str(round(v)))
        bounds = BoundsPen(glyph_set)
        glyph.draw(path)
        glyph.draw(bounds)
        box = bounds.bounds or (0, 0, 0, 0)
        glyphs[char] = [round(glyph.width), *map(round, box), path.getCommands()]

assert letters <= glyphs.keys(), letters - glyphs.keys()
out = src / 'media' / 'card-glyphs.json'
out.write_text(json.dumps(glyphs, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf8')
