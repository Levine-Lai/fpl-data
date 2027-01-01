import albumRoster from './album-roster.json';
import artwork from './card-workbench.json';
import alternates from './card-versions.json';
import portraitLabels from './card-portrait-labels.json';
import portraits from './portrait-index.json';
import portraitsHd from './portrait-hd-index.json';
import foilPortraits from './portrait-foil-index.json';
import cardPortraits from './card-portrait-index.json';
import extraPortraits from './card-extra-portraits.json';
import portraitClips from './media/card-portrait-clips.svg?raw';
import { reviewFor, reviewStatus, selectedVersion, updateReview } from './card-reviews.js';
import crestIndex from './media/club-crests.json';
import logo from './media/chosen-1-header-logo.png';
import './style.css';
import './card-gallery.css';
import './card-workbench-face.css';

const localNames = new Map([
  [3, '阿森纳'], [7, '阿斯顿维拉'], [91, '伯恩茅斯'], [94, '布伦特福德'], [36, '布莱顿'],
  [8, '切尔西'], [9, '考文垂'], [31, '水晶宫'], [11, '埃弗顿'], [54, '富勒姆'],
  [88, '赫尔城'], [40, '伊普斯维奇'], [2, '利兹联'], [14, '利物浦'], [43, '曼城'],
  [1, '曼联'], [4, '纽卡斯尔联'], [17, '诺丁汉森林'], [6, '热刺'], [56, '桑德兰'],
]);
const anchors = new Map([[3, 'arsenal'], [7, 'aston-villa'], [43, 'man-city']]);
const apiBase = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '');
let teams = [];
const labels = { standard: '普通', special: '特殊闪卡' };
const states = { template: '模板', review: '待审', revise: '需调整', approved: '已定稿' };
const silhouette = `../portraits/${portraits.season}/${portraits.placeholder}`;
const controls = ['x', 'y', 'scale', 'height'];
const storageKey = 'chosen-1-card-workbench-v1';
const escape = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function byOwnership(a, b) {
  return (b.ownership ?? -1) - (a.ownership ?? -1) || a.name.localeCompare(b.name);
}

function portraitTemplate(season, player) {
  const code = player.code;
  const info = String(season) === portraitLabels.season && portraitLabels.players[code];
  const sources = [];
  // The list and the dialog both use the original square portrait. Keep the
  // smaller portraits available only as a fallback for a failed download.
  if (season === cardPortraits.season) {
    const full = cardPortraits.assets[code];
    const foil = foilPortraits.assets[code];
    if (full) sources.push(`../portraits-extra/${season}/${full}`);
    else if (foil) sources.push(`../portraits-foil/${foil}`);
  }
  const square = sources.length > 0;
  for (const [index, directory] of [[portraitsHd, 'portraits-hd'], [portraits, 'portraits']]) {
    if (String(season) === index.season && index.assets[code]) {
      sources.push(`../${directory}/${season}/${index.assets[code]}`);
    }
  }
  const extra = !sources.length && season === extraPortraits.season && extraPortraits.players[code];
  if (extra) sources.push(`../portraits-extra/${season}/${extra.file}`);
  // New arrivals can appear in the live roster before the next portrait sync.
  if (!sources.length && !info && Number.isInteger(code) && code > 0) {
    sources.push(`https://resources.premierleague.com/premierleague25/photos/players/110x140/${code}.png`);
  }
  return { given: info?.given ?? '', surname: info?.surname || player.name,
    standardSource: extra?.standardFile && `../portraits-extra/${season}/${extra.standardFile}`,
    standardTop: square ? cardPortraits.standardTop[code] : undefined,
    position: info?.position ?? '', sources, framing: square ? 'square' : extra?.style, extra };
}

// The head-only photos share a club kit layer. The polygon follows its neckline
// in the 250 × 250 reference grid, keeping only fabric below the collar.
function kitLayer(extra) {
  if (!extra?.shirt) return '';
  const { file, x, y, points } = extraPortraits.shirts[extra.shirt];
  const collar = [];
  const percent = n => `${n / 2.5}%`;
  for (let i = 0; i < points.length; i += 2) collar.push(`${percent(points[i])} ${percent(points[i + 1])}`);
  const style = [
    `--kit:url('../portraits-extra/${extraPortraits.season}/${file}')`,
    `--neck:${extra.tone}`, `--x:${percent(x)}`, `--y:${percent(y)}`,
    `--collar:polygon(0 0,${collar.join(',')},100% 0,100% 100%,0 100%)`,
  ].join(';');
  return `<div class="portrait-kit" style="${style}"></div>`;
}

function workbenchTeams({ season, teams, players }) {
  return teams.toSorted((a, b) => a.name.localeCompare(b.name)).map(team => {
    const cardArt = season === 2026 ? artwork[team.code] : undefined;
    const albumArt = season === 2026 ? albumRoster.find(club => club.code === team.code)?.players : [];
    const standardCodes = new Set(albumArt?.filter(player => player.art).map(player => player.code));
    return {
      ...team,
      anchor: anchors.get(team.code) ?? `team-${team.code}`,
      label: localNames.get(team.code) ?? team.name,
      players: players.filter(player => player.team === team.id)
        .sort(byOwnership)
        .map(player => {
          const art = cardArt?.[player.code];
          return { ...player, id: art?.asset ?? `player-${team.code}-${player.code}`,
            name: art?.name ?? player.name, albumFooter: standardCodes.has(player.code) && !art?.standard, art,
            portrait: portraitTemplate(season, player), illustrated: Boolean(art?.special || art?.asset) };
        }),
    };
  });
}

function readReviews() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
  } catch {
    // The workbench is usable without browser storage.
  }
  return null;
}
let reviews = readReviews() ?? {};
let localOnly = false;

function crest({ code, short }) {
  const { columns, rows, codes } = crestIndex;
  const index = codes.indexOf(code);
  if (index < 0) return `<span class="crest" aria-hidden="true">${escape(short)}</span>`;
  const position = `${index % columns / (columns - 1) * 100}% ${Math.floor(index / columns) / (rows - 1) * 100}%`;
  return `<span class="crest crest-packed" aria-hidden="true"><span class="crest-short">${escape(short)}</span><span class="crest-art" style="background-position:${position};background-size:${columns * 100}% ${rows * 100}%"></span></span>`;
}

function cardFor(team, player, tier, previewFile) {
  if (team === collection) team = teams.find(club => club.id === player.team);
  const { art } = player;
  if (tier === 'standard' || !player.illustrated) return { player, team, tier, template: player.portrait };
  const primary = art.special ?? `${art.asset}.webp`;
  const key = `${team.code}/${player.code}/${tier}`;
  const older = alternates[player.code] ?? [];
  const versions = [...older, { file: primary, placement: art.specialPlacement }];
  const review = reviewFor(reviews[key], versions);
  const version = selectedVersion(versions, review, previewFile);
  const filename = version.file;
  return {
    player, team, tier, key, versions, review, file: filename, index: versions.indexOf(version),
    full: `./layers/${filename}`,
    thumb: `./layers/${filename.replace(/\.webp$/, '-preview.webp')}`,
    defaults: { x: 0, y: 0, scale: 100, height: 100, ...version.placement },
  };
}

function statusFor(card) {
  if (card.template) return 'template';
  return card.review ? reviewStatus(card.review, card.file) : 'review';
}

function placement(card) {
  return Object.fromEntries(controls.map(key => {
    const value = card.review.byFile[card.file]?.[key];
    const input = editor.elements[key];
    return [key, Number.isFinite(value) ? Math.max(Number(input.min), Math.min(Number(input.max), value)) : card.defaults[key]];
  }));
}

function setLayer(cardFace, values) {
  cardFace.style.setProperty('--art-x', `${values.x}%`);
  cardFace.style.setProperty('--art-y', `${values.y}%`);
  cardFace.style.setProperty('--art-scale', `${values.scale}%`);
  cardFace.style.setProperty('--art-height', `${values.height}%`);
  if (!cardFace.classList.contains('workbench-special')) return;

  // Translation is relative to the layer before scaling around its center.
  const width = values.scale;
  const height = values.height * width / 100;
  const left = (100 - width) / 2 + values.x;
  const top = (values.height - height) / 2 + values.y * values.height / 100;
  const gaps = { top, right: 100 - left - width, bottom: 100 - top - height, left };
  cardFace.classList.toggle('workbench-blend-edges', Object.values(gaps).some(gap => gap > .1));
  for (const [edge, gap] of Object.entries(gaps)) {
    const fade = gap > .1 ? Math.min(20, 6 + gap * .45) : 0;
    cardFace.style.setProperty(`--art-fade-${edge}`, `${fade}%`);
  }
}

// Measure the actual single-line text after font loading and on card resize.
// Scaling leaves the intrinsic width intact, so subsequent measurements stay stable.
const nameObserver = new ResizeObserver(entries => {
  for (const { target, contentRect } of entries) {
    if (!target.isConnected) {
      nameObserver.unobserve(target);
      continue;
    }
    if (!contentRect.width) continue;
    const style = getComputedStyle(target);
    const overhang = style.fontStyle === 'italic' ? parseFloat(style.fontSize) * .22 : 0;
    const available = target.parentElement.getBoundingClientRect().width;
    const ratio = available / (contentRect.width + overhang);
    target.style.scale = ratio < 1 ? String(ratio) : '';
  }
});

function fitNames(area) {
  for (const line of area.querySelectorAll('.workbench-given, .workbench-surname')) nameObserver.observe(line);
}

function face(card, full = false) {
  const { template } = card;
  const standard = card.tier === 'standard';
  const original = standard && template.standardSource;
  const source = original || (template ? template.sources[0] ?? silhouette : full ? card.full : card.thumb);
  const fallback = original ? ` data-preview="${escape(template.sources[0])}"`
    : template?.sources[1] ? ` data-fallback="${escape(template.sources[1])}"` : '';
  const img = source ? `<img src="${escape(source)}" alt="" decoding="async"${fallback}${full ? '' : ' loading="lazy"'}>` : '';
  const { name, art } = card.player;
  const label = art?.name ? null : template;
  const firstSpace = name.indexOf(' ');
  const given = label?.given ?? (firstSpace < 0 ? '' : name.slice(0, firstSpace));
  const surname = label?.surname ?? (firstSpace < 0 ? name : name.slice(firstSpace + 1));
  const fit = Math.min(15, (standard ? 128 : template ? 105 : 112) / Math.max(surname.length, 1));
  const meta = standard && card.player.albumFooter
    ? `<span class="workbench-club"><img src="../badges/${cardPortraits.season}/${card.team.code}.svg" alt="">${escape(card.team.short)}</span>`
    : `<span>${escape(card.team.name)}</span><span>${escape(template?.position ?? art?.position)}</span>`;
  const bleed = !template ? ` style="--art-bleed:url('${escape(new URL(source, document.baseURI).href)}')"` : '';
  const framing = template?.framing ? ` data-framing="${template.framing}"` : '';
  const top = standard && template.standardTop != null ? `;--portrait-top:${template.standardTop}cqw` : '';
  const clip = ['photo', 'group'].includes(template?.framing) ? ` style="--cutout:url(#portrait-${card.player.code})"` : '';
  return `<div class="workbench-face workbench-${card.tier}${template ? ' workbench-template' : ''}${!standard && art?.brand === 'compact' ? ' workbench-compact-brand' : ''}" style="--surname-size:${fit}cqw${top}">
    <div class="workbench-picture"${bleed}${framing}${clip}>${kitLayer(template?.extra)}${img}</div>
    <div class="workbench-shade"></div>
    <div class="workbench-brand"><img src="${logo}" alt="" width="40" height="40"><span>Chosen 1</span></div>
    <div class="workbench-wordmark">
      <span class="workbench-given">${escape(given)}</span>
      <strong class="workbench-surname">${escape(surname)}</strong>
      <div class="workbench-meta">${meta}</div>
    </div>
  </div>`;
}

function pager(card) {
  const arrow = (step, label) => `<button type="button" class="gallery-arrow" data-step="${step}" aria-label="${label}版" title="${label}版">
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="${step < 0 ? 'm12.5 4-6 6 6 6' : 'm7.5 4 6 6-6 6'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
  </button>`;
  return `<div class="gallery-pager" role="group" aria-label="${escape(card.player.name)} 画稿版本">
    ${arrow(-1, '上一')}<span aria-live="polite" aria-atomic="true">${card.index + 1}/${card.versions.length}</span>${arrow(1, '下一')}
  </div>`;
}

function slot(team, player, tier) {
  const card = cardFor(team, player, tier);
  const status = statusFor(card);
  const suffix = tier === 'standard' ? '' : `<span class="gallery-status" data-status="${status}">${states[status]}</span>`;
  return `<div class="gallery-slot">
    <div class="gallery-slot-label"><span>${escape(team === collection ? card.team.label : labels[tier])}</span>${suffix}</div>
    <button class="gallery-card" type="button" data-player="${player.code}" data-tier="${tier}" data-file="${escape(card.file ?? '')}" aria-label="${card.versions ? '编辑' : '查看'} ${escape(player.name)} ${labels[tier]}" aria-haspopup="dialog">${face(card)}</button>
    ${card?.versions?.length > 1 ? pager(card) : ''}
  </div>`;
}

const navigation = document.querySelector('.gallery-teams');
const catalog = document.querySelector('.gallery-catalog');
const preview = document.querySelector('.gallery-preview');
const previewTitle = document.querySelector('#gallery-preview-title');
const previewArt = document.querySelector('.gallery-preview-art');
const editor = document.querySelector('.gallery-editor');
const savedMessage = document.querySelector('.gallery-save');
const collectionLink = document.querySelector('.gallery-actions a');
const exportButton = document.querySelector('.gallery-export');
const decision = document.querySelector('.gallery-decision');
const versionSwitch = decision.querySelector('.gallery-switch');
const finalize = decision.querySelector('.gallery-final');
let collection;
let currentTeam;
let active;
let activeButton;
let filter = 'all';

function renderNavigation() {
  collection = { anchor: 'versions', label: '多版本闪卡', players: teams.flatMap(team =>
    team.players.filter(player => player.art && alternates[player.code]?.length)).sort(byOwnership) };
  collectionLink.hidden = !collection.players.length;
  collectionLink.textContent = `多版本 ${collection.players.length}`;
  updateExport();
  navigation.innerHTML = teams.map(team => {
    const count = team.players.filter(player => player.illustrated).length;
    return `<a class="panel album-club" href="#${team.anchor}" title="${escape(team.label)} · 手绘 ${count}/${team.players.length}" aria-label="${escape(team.label)}，手绘闪卡 ${count}/${team.players.length}">
      ${crest(team)}<span class="album-club-name">${escape(team.label)}</span><small>${count}/${team.players.length}</small>
    </a>`;
  }).join('');
}

function renderTeam() {
  const team = currentTeam;
  const comparing = team === collection;
  const completed = team.players.filter(player => player.illustrated).length;
  const players = team.players.filter(player => filter === 'all' || statusFor(cardFor(team, player, 'special')) === filter);
  catalog.innerHTML = `<section class="gallery-team" id="${team.anchor}" aria-labelledby="team-heading">
    <div class="gallery-team-heading">
      ${comparing ? '' : crest(team)}<h2 id="team-heading" tabindex="-1">${escape(team.label)}</h2>
      <span class="gallery-count">${comparing ? `${players.length} 人` : `手绘 ${completed} · 模板 ${team.players.length - completed}`}</span>
      <label class="gallery-filter">
        <span class="sr-only">按特殊闪卡状态筛选</span>
        <select aria-label="按特殊闪卡状态筛选">
          <option value="all">全部球员</option>
          ${Object.entries(states).filter(([value]) => !comparing || value !== 'template').map(([value, text]) => `<option value="${value}"${filter === value ? ' selected' : ''}>${text}</option>`).join('')}
        </select>
      </label>
    </div>
    ${players.length ? `<div class="gallery-players">${players.map(player => `
      <article class="gallery-player panel" id="${player.id}" aria-labelledby="${player.id}-name">
        <h3 id="${player.id}-name" lang="en">${escape(player.name)}</h3>
        <div class="gallery-slots">${(comparing ? ['special'] : Object.keys(labels)).map(tier => slot(team, player, tier)).join('')}</div>
      </article>`).join('')}</div>` : '<p class="gallery-no-results">没有符合条件的球员</p>'}
  </section>`;
  fitNames(catalog);
  const byCode = new Map(players.map(player => [String(player.code), player]));
  for (const button of catalog.querySelectorAll('[data-tier]:not([data-tier="standard"])')) {
    const card = cardFor(team, byCode.get(button.dataset.player), button.dataset.tier);
    if (card.versions) setLayer(button.firstElementChild, placement(card));
  }
}

function selectTeamFromHash(scroll) {
  if (!teams.length) return;
  const anchor = location.hash.slice(1);
  const team = anchor === collection.anchor ? collection : teams.find(item => item.anchor === anchor || item.players.some(player => player.id === anchor))
    ?? teams.find(item => item.code === 3) ?? teams[0];
  if (currentTeam !== team) {
    currentTeam = team;
    filter = 'all';
    for (const link of [collectionLink, ...navigation.querySelectorAll('a')]) {
      if (link.hash === `#${team.anchor}`) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    renderTeam();
  }
  if (scroll && anchor) document.getElementById(anchor)?.scrollIntoView();
}

async function loadRoster() {
  catalog.innerHTML = '<p class="gallery-no-results" role="status">正在载入球员名单…</p>';
  try {
    const response = await fetch(`${apiBase}/api/cards/roster`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error('Roster unavailable');
    teams = workbenchTeams(await response.json());
  } catch {
    catalog.innerHTML = '<p class="gallery-no-results" role="status">暂时无法加载球员名单。 <button class="plain" type="button" data-action="retry-roster">重试</button></p>';
    return;
  }
  if (!teams.length) {
    catalog.innerHTML = '<p class="gallery-no-results">暂无球队名单</p>';
    return;
  }
  renderNavigation();
  selectTeamFromHash(true);
}

// A new arrival or a failed download can still use the league's neutral silhouette.
for (const area of [catalog, previewArt]) {
  area.addEventListener('error', ({ target }) => {
    if (!target.matches('.workbench-template .workbench-picture img')) return;
    if (target.getAttribute('src') === silhouette) return target.remove();
    // A smaller copy of the same club photo still needs its original cutout.
    if (target.dataset.preview) {
      const preview = target.dataset.preview;
      delete target.dataset.preview;
      target.src = preview;
      return;
    }
    const fallback = target.dataset.fallback || silhouette;
    const picture = target.closest('.workbench-picture');
    delete picture.dataset.framing;
    picture.querySelector('.portrait-kit')?.remove();
    delete target.dataset.fallback;
    target.src = fallback;
  }, true);
}
document.body.insertAdjacentHTML('beforeend', portraitClips);
loadRoster();
window.addEventListener('hashchange', () => selectTeamFromHash(true));
navigation.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  history.pushState(null, '', link.hash);
  selectTeamFromHash(false);
});
catalog.addEventListener('change', event => {
  if (!event.target.matches('.gallery-filter select')) return;
  filter = event.target.value;
  renderTeam();
  catalog.querySelector('.gallery-filter select').focus({ preventScroll: true });
});

function previewValues(values) {
  for (const key of controls) {
    const input = editor.elements[key];
    input.value = values[key];
    input.closest('label').querySelector('output').value = `${input.value}%`;
  }
  setLayer(previewArt.firstElementChild, values);
}

function updateExport() {
  exportButton.hidden = !Object.entries(reviews).some(([key, entry]) =>
    key.endsWith('/special') && (entry?.final || entry?.status === 'approved'));
}

window.addEventListener('storage', event => {
  if (event.key !== storageKey || localOnly) return;
  reviews = readReviews() ?? {};
  updateExport();
  if (active?.versions) showVersion(cardFor(active.team, active.player, active.tier, active.file));
  if (!preview.open && currentTeam) renderTeam();
});

exportButton.addEventListener('click', () => {
  const cards = [];
  for (const team of teams) {
    for (const player of team.players) {
      const card = cardFor(team, player, 'special');
      if (statusFor(card) !== 'approved') continue;
      cards.push({ team: team.code, player: player.code, name: player.name, tier: card.tier,
        file: card.file, placement: placement(card) });
    }
  }
  const file = new Blob([JSON.stringify({ season: 2026, cards }, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.download = 'chosen-1-定稿.json';
  link.href = URL.createObjectURL(file);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

function updateSlot(button, card) {
  if (button.dataset.file !== card.file) {
    button.dataset.file = card.file;
    button.innerHTML = face(card);
    fitNames(button);
  }
  setLayer(button.firstElementChild, placement(card));
  const label = button.parentElement.querySelector('.gallery-status');
  label.dataset.status = statusFor(card);
  label.textContent = states[label.dataset.status];
  const counter = button.parentElement.querySelector('.gallery-pager span');
  if (counter) counter.textContent = `${card.index + 1}/${card.versions.length}`;
}

function updateDecision(message) {
  const status = statusFor(active);
  const chosen = active.versions.findIndex(v => v.file === active.review.final);
  editor.elements.status.value = status;
  const isFinal = status === 'approved';
  finalize.className = `gallery-final ${isFinal ? 'plain' : 'primary'}`;
  finalize.textContent = isFinal ? '撤销定稿' : chosen < 0 ? '定为终稿' : '改用此版';
  const finalText = !decision.hidden && chosen >= 0 ? `第 ${chosen + 1} 版已定稿 · ` : '';
  savedMessage.textContent = finalText + message;
}

function saveReview(values, status) {
  const latest = localOnly ? reviews : readReviews() ?? reviews;
  const prior = reviewFor(latest[active.key], active.versions);
  active.review = updateReview(prior, active.file, values, status ?? reviewStatus(prior, active.file));
  reviews = { ...latest, [active.key]: active.review };
  try {
    localStorage.setItem(storageKey, JSON.stringify(reviews));
    localOnly = false;
    updateDecision('已保存到此浏览器');
  } catch {
    localOnly = true;
    updateDecision('浏览器无法保存，仅本次有效');
  }
  updateSlot(activeButton, active);
  updateExport();
}

function showVersion(card) {
  active = card;
  previewArt.innerHTML = face(card, true);
  fitNames(previewArt);
  if (!card.template) {
    const image = previewArt.querySelector('img');
    image.addEventListener('error', () => {
      if (image.isConnected) previewArt.textContent = '暂时无法载入图片';
    }, { once: true });
  }
  editor.hidden = !card.versions;
  preview.classList.toggle('gallery-preview-readonly', editor.hidden);
  decision.hidden = !(card.versions?.length > 1);
  if (!decision.hidden) {
    const count = versionSwitch.querySelector('.gallery-pager span');
    if (count) count.textContent = `${card.index + 1}/${card.versions.length}`;
    else versionSwitch.innerHTML = pager(card);
  }
  if (!editor.hidden) {
    updateDecision(localOnly ? '浏览器无法保存，仅本次有效' : '调整保存在此浏览器');
    previewValues(placement(card));
  }
}

function cardAt(button) {
  const player = currentTeam.players.find(item => String(item.code) === button.dataset.player);
  return cardFor(currentTeam, player, button.dataset.tier, button.dataset.file);
}

function stepVersion(card, step) {
  const index = (card.index + step + card.versions.length) % card.versions.length;
  return cardFor(card.team, card.player, card.tier, card.versions[index].file);
}

function turnPage(target, step) {
  if (preview.open) {
    if (decision.hidden) return false;
    showVersion(stepVersion(active, step));
  } else {
    const slot = target.closest('.gallery-slot');
    if (!slot?.querySelector('.gallery-pager')) return false;
    const button = slot.querySelector('.gallery-card');
    updateSlot(button, stepVersion(cardAt(button), step));
  }
  return true;
}

catalog.addEventListener('click', event => {
  if (event.target.closest('[data-action="retry-roster"]')) {
    loadRoster();
    return;
  }
  const button = event.target.closest('[data-tier]');
  if (!button) return;
  activeButton = button;
  const card = cardAt(button);
  previewTitle.textContent = card.versions?.length > 1 ? card.player.name : `${card.player.name} · ${labels[card.tier]}`;
  showVersion(card);
  preview.showModal();
  preview.scrollTop = 0;
});

for (const area of [catalog, preview]) {
  area.addEventListener('click', event => {
    const arrow = event.target.closest('[data-step]');
    if (arrow) turnPage(arrow, Number(arrow.dataset.step));
  });
  area.addEventListener('keydown', event => {
    if (event.target.matches('input, select') || event.altKey || event.metaKey || event.ctrlKey) return;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step && turnPage(event.target, step)) event.preventDefault();
  });
  let start;
  area.addEventListener('touchstart', event => {
    start = event.touches.length === 1 && event.target.closest('.gallery-card, .gallery-preview-art')
      ? event.touches[0] : null;
  }, { passive: true });
  area.addEventListener('touchend', event => {
    if (!start) return;
    const dx = event.changedTouches[0].clientX - start.clientX;
    const dy = event.changedTouches[0].clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > Math.max(32, Math.abs(dy) * 1.5) && turnPage(event.target, dx < 0 ? 1 : -1)) {
      event.preventDefault();
    }
  }, { passive: false });
}

finalize.addEventListener('click', () => {
  const status = statusFor(active) === 'approved' ? 'review' : 'approved';
  saveReview(placement(active), status);
});

editor.addEventListener('input', event => {
  if (!active) return;
  const values = Object.fromEntries(controls.map(key => [key, editor.elements[key].valueAsNumber]));
  previewValues(values);
  saveReview(values, event.target === editor.elements.status ? editor.elements.status.value : undefined);
});
editor.addEventListener('reset', event => {
  event.preventDefault();
  if (!active) return;
  previewValues(active.defaults);
  saveReview(active.defaults);
});
preview.addEventListener('close', () => {
  if (!active) return;
  const resolved = cardFor(active.team, active.player, active.tier);
  const removedByFilter = resolved.tier === 'special' && filter !== 'all' && statusFor(resolved) !== filter;
  if (!editor.hidden && activeButton.isConnected) updateSlot(activeButton, resolved);
  previewArt.replaceChildren();
  versionSwitch.replaceChildren();
  active = activeButton = null;
  if (removedByFilter) {
    renderTeam();
    catalog.querySelector('.gallery-filter select').focus({ preventScroll: true });
  }
});
