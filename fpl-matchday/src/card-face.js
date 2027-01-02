import portraitLabels from './card-portrait-labels.json';
import portraits from './portrait-index.json';
import portraitsHd from './portrait-hd-index.json';
import foilPortraits from './portrait-foil-index.json';
import cardPortraits from './card-portrait-index.json';
import extraPortraits from './card-extra-portraits.json';
import portraitClips from './media/card-portrait-clips.svg?raw';
import defaultPortrait from './media/card-player-default.webp';
import logo from './media/chosen-1-header-logo.png';
import { cardLettering, cardPosition } from './card-layout.js';
import './card-workbench-face.css';

const escape = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

export function portraitTemplate(player, season = cardPortraits.season, base = import.meta.env.BASE_URL) {
  const code = Number(player.code);
  const info = String(season) === portraitLabels.season && portraitLabels.players[code];
  const sources = [];
  // The list and the dialog both use the original square portrait. Keep the
  // smaller portraits available only as a fallback for a failed download.
  if (season === cardPortraits.season) {
    const full = cardPortraits.assets[code];
    const foil = foilPortraits.assets[code];
    if (full) sources.push(`${base}portraits-extra/${season}/${full}`);
    else if (foil) sources.push(`${base}portraits-foil/${foil}`);
  }
  const square = sources.length > 0;
  for (const [index, directory] of [[portraitsHd, 'portraits-hd'], [portraits, 'portraits']]) {
    if (String(season) === index.season && index.assets[code]) {
      sources.push(`${base}${directory}/${season}/${index.assets[code]}`);
    }
  }
  const extra = !sources.length && season === extraPortraits.season && extraPortraits.players[code];
  if (extra?.file) sources.push(`${base}portraits-extra/${season}/${extra.file}`);
  // New arrivals can appear in the live roster before the next portrait sync.
  if (!sources.length && !extra && !info && Number.isInteger(code) && code > 0) {
    sources.push(`https://resources.premierleague.com/premierleague25/photos/players/110x140/${code}.png`);
  }
  if (!sources.length) sources.push(defaultPortrait);
  return { given: info?.given ?? '', surname: info?.surname,
    standardSource: extra?.standardFile && `${base}portraits-extra/${season}/${extra.standardFile}`,
    position: info?.position ?? '', sources, framing: square ? 'square' : extra?.style,
    code };
}

// Placement is expressed in hundredths of the card width. A percentage
// fade follows the image height, a cqw fade is anchored to the card.
export function photoLayout(code, frame, special = false) {
  const extra = extraPortraits.players[code];
  const clip = frame && frame === extra?.style && (extra.cutout || ['photo', 'group'].includes(frame));
  const layout = { left: -5, top: 19.6, width: 110, fade: [56, 74], clip };
  if (frame === 'square' && !special) {
    return { left: 0, top: cardPortraits.standardTop[code] ?? 20.5, width: 100, fade: [73, 96] };
  }
  if (frame === 'square' || frame === 'tall') {
    return { ...layout, top: frame === 'tall' ? 16.8 : 19.6, fade: [71, 93], fixedFade: true };
  }
  if (frame === 'photo') return { ...layout, left: 0, width: 100, fade: [68, 93] };
  if (frame === 'group') return { ...layout, left: -264, top: -54, width: 397, fade: [47, 52] };
  if (frame === 'studio' || frame === 'default') {
    const crop = frame === 'studio' ? extra.crop : { left: 0, top: 19, width: 100 };
    return { ...crop, clip, fade: [86 - crop.top, 113 - crop.top], fixedFade: true };
  }
  return layout;
}

function portraitStyle(code, frame, special) {
  const { left, top, width, fade, fixedFade, clip } = photoLayout(code, frame, special);
  const start = fixedFade ? `${fade[0]}cqw` : `${fade[0]}%`;
  const end = fixedFade ? `min(100%, ${fade[1]}cqw)` : `${fade[1]}%`;
  return `left:${left}%;top:${top}cqw;width:${width}%;mask-image:linear-gradient(#000 ${start}, transparent ${end});` +
    (clip ? `clip-path:url(#portrait-${code})` : '');
}

export function cardFace({ portrait, artwork, full, compact, special = false, collection = false, ...labels }) {
  const original = !special && portrait?.standardSource;
  const source = artwork || original || portrait.sources[0];
  const fallback = original ? ` data-preview="${escape(portrait.sources[0])}"`
    : portrait?.sources[1] ? ` data-fallback="${escape(portrait.sources[1])}"` : '';
  const frame = source === defaultPortrait ? 'default' : portrait?.framing;
  const crop = portrait ? ` data-code="${portrait.code}" data-framing="${frame ?? ''}"` : '';
  const style = portrait ? portraitStyle(portrait.code, frame, special)
    : `--art-bleed:url('${new URL(source, document.baseURI).href}')`;
  const tier = special ? 'special' : 'standard';
  const position = cardPosition(labels.position, portrait?.position);
  return `<span class="workbench-face workbench-${tier}${portrait ? ' workbench-template' : ''}${collection ? ' foil-face' : ''}">
    <span class="workbench-picture"${crop}${portrait ? '' : ` style="${escape(style)}"`}>
      <img src="${escape(source)}" alt="" decoding="async"${fallback}${full ? '' : ' loading="lazy"'}${portrait ? ` style="${style}"` : ''}>
    </span>
    <span class="workbench-shade"></span>
    ${cardLettering({ ...labels, position, special, compact, logo })}
  </span>`;
}

document.body.insertAdjacentHTML('beforeend', portraitClips);
document.addEventListener('error', ({ target }) => {
  if (!target.matches?.('.workbench-template .workbench-picture img')) return;
  if (target.getAttribute('src') === defaultPortrait) return target.remove();
  if (target.dataset.preview) {
    // A smaller copy of the same photo still needs its original cutout.
    target.src = target.dataset.preview;
    delete target.dataset.preview;
    return;
  }
  const picture = target.parentElement;
  const fallback = target.dataset.fallback || defaultPortrait;
  const frame = fallback === defaultPortrait ? 'default' : '';
  picture.dataset.framing = frame;
  target.style.cssText = portraitStyle(picture.dataset.code, frame, Boolean(target.closest('.workbench-special')));
  delete target.dataset.fallback;
  target.src = fallback;
}, true);
