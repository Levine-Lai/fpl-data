import albumRoster from './album-roster.json';
import artwork from './card-workbench.json';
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
const labels = { standard: '普通', gold: '黄金', special: '特殊闪卡' };
const states = { missing: '未制作', review: '待审', revise: '需调整', approved: '已确认' };
const controls = ['x', 'y', 'scale', 'height'];
const storageKey = 'chosen-1-card-workbench-v1';
const escape = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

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
        .sort((a, b) => a.name.localeCompare(b.name)).map(player => {
          const art = cardArt?.[player.code];
          return { ...player, id: art?.asset ?? `player-${team.code}-${player.code}`,
            name: art?.name ?? player.name, standard: standardCodes.has(player.code), art };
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

function crest({ code, short }) {
  const { columns, rows, codes } = crestIndex;
  const index = codes.indexOf(code);
  if (index < 0) return `<span class="crest" aria-hidden="true">${escape(short)}</span>`;
  const position = `${index % columns / (columns - 1) * 100}% ${Math.floor(index / columns) / (rows - 1) * 100}%`;
  return `<span class="crest crest-packed" aria-hidden="true"><span class="crest-short">${escape(short)}</span><span class="crest-art" style="background-position:${position};background-size:${columns * 100}% ${rows * 100}%"></span></span>`;
}

function cardFor(team, player, tier) {
  const { art } = player;
  if (tier === 'standard') {
    if (!art?.standard && !player.standard) return null;
    const full = art?.standard ? `./layers/${art.standard}` : `../album/2026/${player.code}.webp`;
    return { player, team, tier, full, thumb: full };
  }
  const filename = tier === 'gold' ? art?.gold : art?.special ?? (art?.asset && `${art.asset}.webp`);
  if (!filename) return null;
  return {
    player, team, tier, full: `./layers/${filename}`,
    thumb: `./layers/${filename.replace(/\.webp$/, '-preview.webp')}`,
    key: `${team.code}/${player.code}/${tier}`,
    defaults: { x: 0, y: 0, scale: 100, height: 100, ...art[`${tier}Placement`] },
  };
}

function statusFor(card) {
  if (!card) return 'missing';
  const value = reviews[card.key]?.status;
  return value === 'approved' || value === 'revise' ? value : 'review';
}

function placement(card) {
  return Object.fromEntries(controls.map(key => {
    const value = reviews[card.key]?.[key];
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

function face(card, full = false) {
  const source = escape(new URL(full ? card.full : card.thumb, document.baseURI).href);
  const img = `<img src="${source}" alt="" decoding="async"${full ? '' : ' loading="lazy"'}>`;
  if (card.tier === 'standard') return `<div class="workbench-face workbench-standard">${img}</div>`;
  const { name, art } = card.player;
  const firstSpace = name.indexOf(' ');
  const given = firstSpace < 0 ? '' : name.slice(0, firstSpace);
  const surname = firstSpace < 0 ? name : name.slice(firstSpace + 1);
  const fit = Math.min(15, 112 / Math.max(surname.length, 1));
  const bleed = card.tier === 'special' ? ` style="--art-bleed:url('${source}')"` : '';
  return `<div class="workbench-face workbench-${card.tier}${art.brand === 'compact' ? ' workbench-compact-brand' : ''}" style="--surname-size:${fit}cqw">
    <div class="workbench-picture"${bleed}>${img}</div>
    <div class="workbench-shade"></div>
    <div class="workbench-brand"><img src="${logo}" alt="" width="40" height="40"><span>Chosen 1</span></div>
    <div class="workbench-wordmark">
      <span class="workbench-given">${escape(given)}</span>
      <strong class="workbench-surname">${escape(surname)}</strong>
      <div class="workbench-meta"><span>${escape(card.team.name)}</span><span>${escape(art.position)}</span></div>
    </div>
  </div>`;
}

function slot(team, player, tier) {
  const card = cardFor(team, player, tier);
  const status = statusFor(card);
  const suffix = tier === 'standard' && card ? '' : `<span class="gallery-status" data-status="${status}">${states[status]}</span>`;
  return `<div class="gallery-slot">
    <div class="gallery-slot-label"><span>${labels[tier]}</span>${suffix}</div>
    ${card ? `<button class="gallery-card" type="button" data-player="${player.code}" data-tier="${tier}" aria-label="${tier === 'standard' ? '查看' : '编辑'} ${escape(player.name)} ${labels[tier]}" aria-haspopup="dialog">${face(card)}</button>`
      : '<div class="gallery-empty" aria-hidden="true"></div>'}
  </div>`;
}

const navigation = document.querySelector('.gallery-teams');
const catalog = document.querySelector('.gallery-catalog');
const preview = document.querySelector('.gallery-preview');
const previewTitle = document.querySelector('#gallery-preview-title');
const previewArt = document.querySelector('.gallery-preview-art');
const editor = document.querySelector('.gallery-editor');
const savedMessage = document.querySelector('.gallery-save');
let currentTeam;
let active;
let activeButton;
let filter = 'all';

function renderNavigation() {
  navigation.innerHTML = teams.map(team => {
    const count = team.players.filter(player => cardFor(team, player, 'special')).length;
    return `<a class="panel album-club" href="#${team.anchor}" title="${escape(team.label)}" aria-label="${escape(team.label)}，特殊闪卡 ${count}/${team.players.length}">
      ${crest(team)}<span class="album-club-name">${escape(team.label)}</span><small>${count}/${team.players.length}</small>
    </a>`;
  }).join('');
}

function renderTeam() {
  const team = currentTeam;
  const completed = team.players.filter(player => cardFor(team, player, 'special')).length;
  const players = team.players.filter(player => filter === 'all' || statusFor(cardFor(team, player, 'special')) === filter);
  catalog.innerHTML = `<section class="gallery-team" id="${team.anchor}" aria-labelledby="team-heading">
    <div class="gallery-team-heading">
      ${crest(team)}<h2 id="team-heading" tabindex="-1">${escape(team.label)}</h2>
      <span class="gallery-count">特殊闪卡 ${completed}/${team.players.length}</span>
      <label class="gallery-filter">
        <span class="sr-only">按特殊闪卡状态筛选</span>
        <select aria-label="按特殊闪卡状态筛选">
          <option value="all">全部球员</option>
          ${Object.entries(states).map(([value, text]) => `<option value="${value}"${filter === value ? ' selected' : ''}>${text}</option>`).join('')}
        </select>
      </label>
    </div>
    ${players.length ? `<div class="gallery-players">${players.map(player => `
      <article class="gallery-player panel" id="${player.id}" aria-labelledby="${player.id}-name">
        <h3 id="${player.id}-name" lang="en">${escape(player.name)}</h3>
        <div class="gallery-slots">${Object.keys(labels).map(tier => slot(team, player, tier)).join('')}</div>
      </article>`).join('')}</div>` : '<p class="gallery-no-results">没有符合条件的球员</p>'}
  </section>`;
  const byCode = new Map(players.map(player => [String(player.code), player]));
  for (const button of catalog.querySelectorAll('[data-tier]:not([data-tier="standard"])')) {
    const card = cardFor(team, byCode.get(button.dataset.player), button.dataset.tier);
    setLayer(button.firstElementChild, placement(card));
  }
}

function selectTeamFromHash(scroll) {
  if (!teams.length) return;
  const anchor = location.hash.slice(1);
  const team = teams.find(item => item.anchor === anchor || item.players.some(player => player.id === anchor))
    ?? teams.find(item => item.code === 3) ?? teams[0];
  if (currentTeam !== team) {
    currentTeam = team;
    filter = 'all';
    for (const link of navigation.querySelectorAll('a')) {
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

function saveReview(values, status) {
  reviews = { ...(readReviews() ?? reviews), [active.key]: { ...values, status } };
  try {
    localStorage.setItem(storageKey, JSON.stringify(reviews));
    savedMessage.textContent = '已保存到此浏览器';
  } catch {
    savedMessage.textContent = '浏览器暂时无法保存，本次调整仍可预览';
  }
  setLayer(activeButton.firstElementChild, values);
  const label = activeButton.parentElement.querySelector('.gallery-status');
  label.dataset.status = status;
  label.textContent = states[status];
}

catalog.addEventListener('click', event => {
  if (event.target.closest('[data-action="retry-roster"]')) {
    loadRoster();
    return;
  }
  const button = event.target.closest('[data-tier]');
  if (!button) return;
  const player = currentTeam.players.find(item => String(item.code) === button.dataset.player);
  active = cardFor(currentTeam, player, button.dataset.tier);
  activeButton = button;
  previewTitle.textContent = `${player.name} · ${labels[active.tier]}`;
  previewArt.innerHTML = face(active, true);
  const image = previewArt.querySelector('img');
  image.addEventListener('error', () => {
    if (image.isConnected) previewArt.textContent = '暂时无法载入图片';
  }, { once: true });
  editor.hidden = active.tier === 'standard';
  preview.classList.toggle('gallery-preview-readonly', editor.hidden);
  if (!editor.hidden) {
    editor.elements.status.value = statusFor(active);
    savedMessage.textContent = '调整保存在此浏览器';
    previewValues(placement(active));
  }
  preview.showModal();
});

editor.addEventListener('input', () => {
  if (!active) return;
  const values = Object.fromEntries(controls.map(key => [key, editor.elements[key].valueAsNumber]));
  previewValues(values);
  saveReview(values, editor.elements.status.value);
});
editor.addEventListener('reset', event => {
  event.preventDefault();
  if (!active) return;
  previewValues(active.defaults);
  saveReview(active.defaults, editor.elements.status.value);
});
preview.addEventListener('close', () => {
  const removedByFilter = active?.tier === 'special' && filter !== 'all' && statusFor(active) !== filter;
  previewArt.replaceChildren();
  active = activeButton = null;
  if (removedByFilter) {
    renderTeam();
    catalog.querySelector('.gallery-filter select').focus({ preventScroll: true });
  }
});
