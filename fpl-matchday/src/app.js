import { sealPicks } from '../seal.js';
import '@fontsource/barlow/latin-700.css';
import '@fontsource/barlow/latin-800.css';
import './style.css';

const root = document.querySelector('#app');
const apiBase = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '');
const localKey = 'matchday-v1';
const formatDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const formatScore = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const positions = { 1: '门将', 2: '后卫', 3: '中场', 4: '前锋' };
const state = { token: sessionStorage.getItem(localKey), user: null, rounds: [], round: null, editor: null, pending: null, picks: {}, draftKnown: false, tab: 'picks', query: '', busy: false, message: '', signup: false, timeOffset: 0 };

const safe = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const score = quarters => formatScore.format(quarters / 4);
const teamFor = id => state.round.snapshot.teams.find(team => team.id === id);
const playerFor = id => state.round.snapshot.players.find(player => player.id === id);
const keyFor = () => `${localKey}:${state.user.id}:${state.round.id}`;
const clock = () => Date.now() + state.timeOffset;
const mobile = matchMedia('(max-width: 760px)');

async function api(path, method = 'GET', body) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(`${apiBase}/api/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error ?? '请求失败'), { status: response.status });
  return value;
}

function mark() {
  return '<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>';
}

function crest(team, extra = '') {
  if (!team) return '';
  return `<span class="crest ${extra}"><span aria-hidden="true">${safe(team.short)}</span><img src="https://resources.premierleague.com/premierleague/badges/t${Number(team.code)}.svg" alt="" width="34" height="34" decoding="async"></span>`;
}

function nextDeadline() {
  return state.rounds.find(round => round.deadline > clock()) ?? state.rounds[0];
}

function clearSession() {
  sessionStorage.removeItem(localKey);
  Object.assign(state, { token: null, user: null, rounds: [], round: null, message: '', picks: {}, editor: null, pending: null });
}

async function enter() {
  const listing = await api('rounds');
  state.user = listing.user;
  state.rounds = listing.rounds;
  state.timeOffset = listing.now - Date.now();
  const round = nextDeadline();
  if (round) await openRound(round.id);
  else render();
}

async function openRound(id) {
  const round = await api(`rounds/${id}`);
  state.round = round;
  state.timeOffset = round.now - Date.now();
  state.picks = {};
  state.draftKnown = !round.receipt;
  try {
    const saved = JSON.parse(localStorage.getItem(keyFor()) ?? 'null');
    if (saved && saved.receipt === round.receipt?.receipt) {
      state.picks = saved.picks ?? {};
      state.draftKnown = true;
    }
  } catch { /* A cleared browser cache does not affect the sealed submission. */ }
  state.editor = mobile.matches ? null : round.snapshot.fixtures[0]?.id;
  state.pending = state.picks[state.editor] ?? null;
  state.query = '';
  state.message = '';
  state.tab = round.cutoffPassed ? 'results' : 'picks';
  render();
}

function renderAuth() {
  const title = state.signup ? '加入测试' : '登录';
  root.innerHTML = `<main class="auth-shell"><section class="auth-card">
    <div class="auth-side"><div class="brand">${mark()} 逐场范特西</div><div class="pitch" aria-hidden="true"><b></b><b></b><b></b><b></b><b></b></div></div>
    <form class="auth-form" id="auth-form">
      <h1>${title}</h1>
      ${state.signup ? '<label>邀请码<input name="invitation" required autocomplete="off" maxlength="128"></label>' : ''}
      <label>账号<input name="username" required autocomplete="username" maxlength="24"></label>
      <label>密码<input name="password" type="password" required autocomplete="${state.signup ? 'new-password' : 'current-password'}" minlength="10" maxlength="128"></label>
      <div class="form-message" id="auth-message" role="alert">${safe(state.message)}</div>
      <button class="primary" type="submit">${title}</button>
      <button class="plain auth-switch" type="button" data-action="signup">${state.signup ? '已有账号，去登录' : '有邀请码？注册'}</button>
    </form></section></main>`;
}

function fixtureButton(fixture) {
  const selected = playerFor(state.picks[fixture.id]);
  const [home, away] = fixture.teams.map(teamFor);
  const opened = state.editor === fixture.id;
  return `<button class="fixture ${opened ? 'current' : ''}" type="button" data-action="fixture" data-id="${fixture.id}" aria-expanded="${opened}" aria-controls="editor-${fixture.id}">
    <span class="fixture-crests">${crest(home)}${crest(away)}</span>
    <span class="fixture-body"><strong>${safe(home.short)} <span>vs</span> ${safe(away.short)}</strong><span>${selected ? safe(selected.name) : safe(formatDate.format(new Date(fixture.kickoff)))}</span></span>
    <span class="fixture-end ${selected ? 'checked' : ''}" aria-hidden="true">${selected ? '✓' : '›'}</span>
  </button>`;
}

function playerButtons(fixture) {
  const query = state.query.trim().toLocaleLowerCase();
  return fixture.teams.map(teamId => {
    const team = teamFor(teamId);
    const players = state.round.snapshot.players.filter(player => player.team === teamId && `${player.name} ${player.fullName}`.toLocaleLowerCase().includes(query))
      .toSorted((a, b) => b.ownership - a.ownership || a.id - b.id);
    return `<section class="player-team"><h3>${safe(team.name)}</h3><div class="player-stack">${players.length ? players.map(player => `<button type="button" class="player ${state.pending === player.id ? 'selected' : ''}" aria-pressed="${state.pending === player.id}" data-action="player" data-id="${player.id}">
      <span class="player-pos">${safe(positions[player.position] ?? '')}</span><strong title="${safe(player.fullName)}">${safe(player.name)}</strong><span class="ownership">${safe(player.ownership)}%</span>
    </button>`).join('') : '<p class="muted empty-small">无匹配球员</p>'}</div></section>`;
  }).join('');
}

function editor(fixture) {
  const [home, away] = fixture.teams.map(teamFor);
  const stored = playerFor(state.picks[fixture.id]);
  const isDirty = state.pending !== (stored?.id ?? null);
  const savedElsewhere = state.round.receipt && !state.draftKnown;
  return `<section class="editor panel" id="editor-${fixture.id}" aria-label="当场可选球员">
    <header class="editor-head"><h2>${safe(home.name)} <span>vs</span> ${safe(away.name)}</h2><span class="muted">${safe(formatDate.format(new Date(fixture.kickoff)))}</span></header>
    <div class="editor-tools"><input type="search" id="player-search" aria-label="搜索球员" placeholder="搜索球员" value="${safe(state.query)}"><span class="muted">FPL 持有率</span></div>
    <div class="player-grid" id="player-list">${playerButtons(fixture)}</div>
    <footer class="editor-footer">
      <div class="save-status"><span id="save-selection">${safe(playerFor(state.pending)?.name ?? '')}</span><span id="save-message" role="status">${safe(state.message || (!state.round.groupReady ? '三人到齐后可提交' : ''))}</span></div>
      ${stored ? '<button class="plain" type="button" data-action="remove">清除</button>' : ''}
      <button id="save" type="button" class="primary" data-action="save" ${!isDirty || state.busy || !state.round.groupReady || savedElsewhere ? 'disabled' : ''}>${state.busy ? '封存中…' : '确认保存'}</button>
    </footer>
    ${savedElsewhere ? '<div class="editor-alert">已在另一设备提交。请回到原设备改选。 <button class="plain" type="button" data-action="replace">重选本轮</button></div>' : ''}
  </section>`;
}

function renderPicks() {
  const fixtures = state.round.snapshot.fixtures;
  const active = fixtures.find(fixture => fixture.id === state.editor);
  const inline = mobile.matches;
  return `<div class="workspace">
    <aside class="fixture-list" aria-label="赛程">${fixtures.map(fixture => fixtureButton(fixture) + (inline && active?.id === fixture.id ? editor(fixture) : '')).join('')}</aside>
    ${!inline && active ? editor(active) : ''}
  </div>`;
}

function renderResults() {
  const result = state.round.results;
  if (!result) return `<section class="panel empty"><p>${state.round.cutoffPassed ? (state.round.groupReady ? '名单揭晓中' : '本轮未成组') : '截止后公布名单'}</p>${state.round.cutoffPassed ? '<button class="plain" type="button" data-action="refresh">刷新</button>' : ''}</section>`;
  return `<section class="standings" aria-label="本轮排名">${result.totals.map(entry => `<div class="total panel"><strong>${safe(entry.name)}</strong><b>${score(entry.points)}</b></div>`).join('')}</section>
    <div class="match-results">${result.matches.map(match => {
      const fixture = state.round.snapshot.fixtures.find(item => item.id === match.fixture);
      const [home, away] = fixture.teams.map(teamFor);
      return `<section class="panel result"><h2>${crest(home)}${safe(home.short)} <span>vs</span> ${safe(away.short)}${crest(away)}</h2>
      ${match.void ? '<p class="muted">比赛已移出本轮</p>' : `<div class="result-entries">${match.entries.map(entry => `<div class="result-entry"><span class="muted">${safe(entry.name)}</span><strong>${safe(playerFor(entry.player)?.name ?? '—')}${entry.auto ? ' <small>补选</small>' : ''}</strong><b>${match.scored ? score(entry.earned + entry.bonus) : '—'}</b>${entry.bonus ? `<small>${score(entry.earned)} + ${score(entry.bonus)} ${safe(playerFor(entry.from)?.name)}撞选</small>` : ''}</div>`).join('')}</div>`}</section>`;
    }).join('')}</div>`;
}

function render() {
  if (!state.user) return renderAuth();
  const round = state.round;
  const selected = Object.keys(state.picks).length;
  root.innerHTML = `<header class="site-head"><div class="site-bar"><div class="brand">${mark()} 逐场范特西</div><div class="account"><span>${safe(state.user.name)}</span><button class="plain" type="button" data-action="logout">退出</button></div></div></header>
  <main class="site-main">${round ? `<section class="round-head"><div class="round-title"><h1>第 ${round.event} 轮</h1><span class="deadline">${round.cutoffPassed ? (round.final ? '已结算' : '已截止') : `${safe(formatDate.format(new Date(round.deadline)))} 截止`}</span></div>
  ${state.rounds.length > 1 ? `<select id="round-select" aria-label="切换轮次">${state.rounds.map(item => `<option value="${safe(item.id)}" ${item.id === round.id ? 'selected' : ''}>第 ${item.event} 轮</option>`).join('')}</select>` : ''}</section>
  <div class="toolbar"><nav aria-label="轮次操作">${!round.cutoffPassed ? `<button class="nav-button ${state.tab === 'picks' ? 'active' : ''}" type="button" data-action="picks" ${state.tab === 'picks' ? 'aria-current="page"' : ''}>选人</button>` : ''}<button class="nav-button ${state.tab === 'results' ? 'active' : ''}" type="button" data-action="results" ${state.tab === 'results' ? 'aria-current="page"' : ''}>赛果</button></nav>
  ${!round.cutoffPassed ? `<span class="select-count"><b>${selected}</b> / ${round.snapshot.fixtures.length} 已选</span>` : round.results ? `<span class="muted">${round.final ? '正式积分' : '暂计积分'}</span>` : ''}</div>
  ${state.tab === 'picks' ? renderPicks() : renderResults()}
  <footer class="source"><a href="https://fantasy.premierleague.com/" target="_blank" rel="noreferrer">FPL 官方数据</a><span>${safe(formatDate.format(new Date(round.resultUpdatedAt ?? round.updatedAt)))} 更新</span></footer>` : '<section class="panel empty"><p>赛程正在同步</p><button class="plain" type="button" data-action="refresh">刷新</button></section>'}</main>`;
}

function updateSelection() {
  for (const button of root.querySelectorAll('.player')) {
    const selected = Number(button.dataset.id) === state.pending;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  document.querySelector('#save-selection').textContent = playerFor(state.pending)?.name ?? '';
  document.querySelector('#save-message').textContent = '';
  document.querySelector('#save').disabled = state.busy || !state.round.groupReady || state.pending === (state.picks[state.editor] ?? null) || Boolean(state.round.receipt && !state.draftKnown);
}

async function save() {
  if (state.busy || state.round.cutoffPassed) return;
  state.busy = true;
  const next = { ...state.picks };
  if (state.pending === null) delete next[state.editor];
  else next[state.editor] = state.pending;
  state.message = '';
  render();
  try {
    const sealed = await sealPicks(next, state.round, state.user.id);
    const receipt = await api(`rounds/${state.round.id}/submission`, 'PUT', {
      ciphertext: sealed, previousReceipt: state.round.receipt?.receipt ?? null,
    });
    state.picks = next;
    state.round.receipt = receipt;
    state.draftKnown = true;
    try { localStorage.setItem(keyFor(), JSON.stringify({ receipt: receipt.receipt, picks: next })); } catch { /* Submitted independently of browser storage. */ }
    state.message = '已封存';
  } catch (error) {
    state.message = error.message;
  } finally {
    state.busy = false;
    render();
  }
}

root.addEventListener('error', event => {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
}, true);

root.addEventListener('load', event => {
  if (event.target instanceof HTMLImageElement) event.target.classList.add('loaded');
}, true);

root.addEventListener('submit', async event => {
  if (event.target.id !== 'auth-form') return;
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const signed = await api(state.signup ? 'signup' : 'login', 'POST', Object.fromEntries(new FormData(form)));
    state.token = signed.token;
    sessionStorage.setItem(localKey, state.token);
    await enter();
  } catch (error) {
    submit.disabled = false;
    const message = document.querySelector('#auth-message');
    if (message) message.textContent = error.message;
  }
});

root.addEventListener('input', event => {
  if (event.target.id !== 'player-search') return;
  state.query = event.target.value;
  const fixture = state.round.snapshot.fixtures.find(item => item.id === state.editor);
  document.querySelector('#player-list').innerHTML = playerButtons(fixture);
});

root.addEventListener('change', async event => {
  if (event.target.id === 'round-select') await openRound(event.target.value).catch(showError);
});

function showError(error) {
  if (error.status === 401) clearSession();
  state.message = error.message;
  render();
  const alert = document.createElement('p');
  alert.className = 'error-notice';
  alert.setAttribute('role', 'alert');
  alert.textContent = error.message;
  if (state.user) root.querySelector('main').prepend(alert);
}

root.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button || state.busy) return;
  const { action, id } = button.dataset;
  if (action === 'signup') {
    state.signup = !state.signup;
    state.message = '';
    render();
    document.querySelector('input')?.focus();
  } else if (action === 'logout') {
    await api('logout', 'POST').catch(() => {});
    clearSession();
    render();
  } else if (action === 'fixture') {
    state.editor = mobile.matches && state.editor === Number(id) ? null : Number(id);
    state.query = '';
    state.pending = state.picks[state.editor] ?? null;
    state.message = '';
    render();
    root.querySelector(`[data-action="fixture"][data-id="${id}"]`)?.focus({ preventScroll: true });
  } else if (action === 'player') {
    state.pending = Number(id);
    updateSelection();
  } else if (action === 'remove') {
    state.pending = null;
    updateSelection();
  } else if (action === 'save') {
    await save();
  } else if (action === 'replace') {
    if (confirm('下次保存将覆盖另一设备提交的选择。')) {
      state.draftKnown = true;
      render();
    }
  } else if (action === 'refresh') {
    await (state.round ? openRound(state.round.id) : enter()).catch(showError);
  } else if (action === 'picks' || action === 'results') {
    state.tab = action;
    render();
  }
});

mobile.addEventListener('change', () => {
  if (!mobile.matches && state.round && state.editor === null) state.editor = state.round.snapshot.fixtures[0]?.id;
  render();
});

setInterval(async () => {
  if (!state.round || state.busy) return;
  if ((!state.round.cutoffPassed && clock() >= state.round.deadline) || (state.round.cutoffPassed && !state.round.final) || !state.round.groupReady) {
    const round = await api(`rounds/${state.round.id}`).catch(() => null);
    if (!round || round.id !== state.round?.id) return;
    if (round.cutoffPassed && !state.round.cutoffPassed) state.tab = 'results';
    const changed = round.cutoffPassed !== state.round.cutoffPassed || round.resultUpdatedAt !== state.round.resultUpdatedAt || round.groupReady !== state.round.groupReady;
    state.round = round;
    if (changed) render();
  }
}, 15_000);

render();
if (state.token) enter().catch(showError);
