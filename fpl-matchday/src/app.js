import { sealPicks } from '../seal.js';
import { credentials, newCredentialContext, protectDraft, restoreDraft, unwrapDraftKey, wrapDraftKey } from './private-picks.js';
import { browserSessionKey, forgetSession, rememberSession, restoreSession } from './browser-session.js';
import { normalizeUsername, validUsername } from '../auth-input.js';
import portraitIndex from './portrait-index.json';
import portraitHdIndex from './portrait-hd-index.json';
import foilPortraitIndex from './portrait-foil-index.json';
import crestIndex from './media/club-crests.json';
import brandLogo from './media/chosen-1-header-logo.png';
import authLion from './media/chosen-1-auth-lion.svg?raw';
import albumRoster from './album-roster.json';
import { ruleFraction, ruleSections } from './rules.js';
import { exampleMatch, examplePlayers, exampleTeams } from './rules-example.js';
import { defaultRules, rulesTextLimit } from '../rules-content.js';
import { roundOrder } from '../round-id.js';
import { collisionBonusLimit, fixturePointLimit, proportionalScoringStart } from '../server/game.js';
import './style.css';

const root = document.querySelector('#app');
const apiBase = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '');
const localKey = 'matchday-v1';
const matchDate = new Intl.DateTimeFormat('en-GB', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const formatDate = value => {
  const { month, day, hour, minute } = Object.fromEntries(matchDate.formatToParts(new Date(value)).map(({ type, value }) => [type, value]));
  return `${month}/${day} ${hour}:${minute}`;
};
const formatScore = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const formatOwnership = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const foilDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
const positions = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
const savedSession = restoreSession();
const state = { token: savedSession?.token ?? null, user: null, rounds: [], round: null, editor: null, pickEdits: {}, picks: {}, draftKnown: false, tab: 'picks', query: '', busy: false, message: '', signup: false, timeOffset: 0, position: 0, demo: false, privateKey: savedSession?.privateKey ?? null };

const safe = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const score = quarters => formatScore.format(Math.abs(quarters) < .2 ? 0 : quarters / 4);
const teamFor = id => state.round.snapshot.teams.find(team => team.id === id);
const playerFor = id => state.round.snapshot.players.find(player => player.id === id);
const draftKey = (userId, round, legacy = false) =>
  `${localKey}:${userId}:${round.id}${round.leagueId && !legacy ? `:${round.leagueId}` : ''}`;
const keyFor = () => draftKey(state.user.id, state.round);
const clock = () => Date.now() + state.timeOffset;
const mobile = matchMedia('(max-width: 760px)');
const photoDirectory = `${import.meta.env.BASE_URL}portraits/${portraitIndex.season}/`;
const anonymousPhoto = `${photoDirectory}${portraitIndex.placeholder}`;
const unavailablePhotos = new Set(portraitIndex.missing);
const crestPositions = new Map(crestIndex.codes.map((code, index) => {
  const x = index % crestIndex.columns * 100 / (crestIndex.columns - 1);
  const y = Math.floor(index / crestIndex.columns) * 100 / Math.max(crestIndex.rows - 1, 1);
  return [code, `${x}% ${y}%`];
}));
const crestSheet = new Image();
crestSheet.onload = () => document.documentElement.classList.add('crests-ready');
crestSheet.src = document.querySelector('#crest-preload').href;
const params = new URLSearchParams(location.search);
state.signup = params.get('register') === '1';
const isAdminPage = () => new URLSearchParams(location.search).get('admin') === '1';
let adminView = isAdminPage();
let adminUsers = null;
let adminError = '';
let adminRequest = 0;
let adminRoundId = null;
let adminLeagueMessage = '';
const adminLeagueDirectory = { open: false, expanded: new Set(), data: null, error: '', request: null };
let leagues = [];
let leaguesEnabled = false;
let leagueId = null;
let canPick = true;
let leagueJoinedAt = null;
const savedPickView = 'matchday-v1:pick-view';
let leagueListingRequest = 0;
const leaguePreference = 'matchday-v1:league';
try {
  const saved = localStorage.getItem(leaguePreference);
  if (saved !== null && /^[1-9]\d{0,8}$/.test(saved)) leagueId = Number(saved);
} catch { /* Selecting a league still works for this visit. */ }
let leagueInvite = null;
let roundRequest = 0;
let pendingRound = null;
const warmRounds = new Map();
const warmLeagueLists = new Map();
const warmRoundLifetime = 45_000;
let followGameweek = true;
if (['standing', 'table'].includes(params.get('view'))) state.tab = 'standing';
if (params.get('view') === 'result') state.tab = 'results';
const expandedStanding = new Set();
const expandedResults = new Set();
let resultMode = params.get('resultView') === 'league' ? 'league' : 'personal';
let openScoreDetail = null;
let prepareTimer;
let preparedSubmission;
const rulesEditor = { open: false, draft: null, loading: false, saving: false, conflict: false, error: '', notice: '' };
let publishedRules = { text: defaultRules, version: 0 };
let rulesRequest = null;
const rulesView = () => location.hash === '#rules';
const profileMember = (hash = location.hash) => hash.match(/^#profile\/player\/([a-f0-9-]{36})(?:\/album(?:\/\d+)?)?$/)?.[1];
const profileAlbum = (hash = location.hash) => hash.match(/^#profile(?:\/player\/[a-f0-9-]{36})?\/album(?:\/(\d+))?$/);
const profileView = () => Boolean(profileMember()) || /^#profile(?:\/(?:settings|album(?:\/\d+)?))?$/.test(location.hash);
const albumArtNames = new Map(albumRoster.flatMap(club => club.players.filter(player => player.art).map(player => [player.code, player.name])));
const demoTeams = [3, 91].map(code => albumRoster.find(club => club.code === code));
const demoFoils = [
  { id: 'saka', player: { code: 223340, name: 'Saka', fullName: 'Bukayo Saka' } },
  { id: 'rice', player: { code: 204480, name: 'Rice', fullName: 'Declan Rice' } },
].map(card => ({ ...card, club: demoTeams[0], teams: demoTeams, event: 15, kickoff: '2026-12-13', dateLabel: '13 Dec 2026' }));
let collectionData = null;
let collectionRequest = null;
let collectionError = false;
let memberCollection = null;
const viewedCollection = () => memberCollection?.id === profileMember() && memberCollection?.token === state.token ? memberCollection : null;
function profileFoils() {
  const member = profileMember();
  const data = member ? viewedCollection()?.data : collectionData;
  const demoIds = member ? data?.foilCards : state.user?.foilCards;
  const rosterPlayers = new Map(data?.roster?.players?.map(player => [player.code, player]));
  return [...(data?.cards ?? []), ...demoFoils.filter(card => demoIds?.includes(card.id))]
    .map(card => {
      const listed = rosterPlayers.get(card.player.code);
      const player = listed ? { ...card.player, name: listed.name, fullName: listed.fullName } : card.player;
      return { ...card, player, name: player.fullName || player.name };
    });
}

async function readMemberCollection(load) {
  const path = `players/${load.id}/collection`;
  try {
    return await api(path, 'GET', undefined, 8_000);
  } catch (error) {
    if (viewedCollection() !== load || (!error.retryable && !(error.status >= 500))) throw error;
    return api(path, 'GET', undefined, 12_000);
  }
}

function refreshCollection() {
  if (!profileView() || location.hash === '#profile/settings' || !state.user || state.demo) return;
  const id = profileMember();
  if (id) {
    const previous = viewedCollection();
    if (previous?.pending) return;
    const load = { id, token: state.token, pending: true, data: previous?.data };
    memberCollection = load;
    readMemberCollection(load)
      .then(data => { load.data = data; })
      .catch(error => {
        load.missing = error.status === 404;
        if (load.missing) load.data = null;
        load.error = true;
      })
      .finally(() => {
        load.pending = false;
        if (viewedCollection() !== load || root.querySelector('.foil-dialog[open]')) return;
        const focused = document.activeElement?.id === 'profile-heading';
        render();
        if (focused) root.querySelector('#profile-heading')?.focus({ preventScroll: true });
      });
    return;
  }
  if (collectionRequest) return;
  const token = state.token;
  collectionError = false;
  const request = api('account/collection', 'GET', undefined, 10_000)
    .then(data => { if (token === state.token) collectionData = data; })
    .catch(() => { if (token === state.token) collectionError = true; })
    .finally(() => {
      if (collectionRequest !== request) return;
      collectionRequest = null;
      if (token === state.token && profileView() && !profileMember() && location.hash !== '#profile/settings' && !root.querySelector('.foil-dialog[open]')) {
        const focus = document.activeElement?.getAttribute('href');
        render();
        if (focus) [...root.querySelectorAll('main a')].find(link => link.getAttribute('href') === focus)?.focus({ preventScroll: true });
      }
    });
  collectionRequest = request;
}

function rememberGameweekView() {
  if (state.demo) return;
  const url = new URL(location.href);
  if (state.round?.id && state.round.id !== 'demo') {
    if (state.tab === 'picks') url.searchParams.delete('view');
    else url.searchParams.set('view', state.tab === 'results' ? 'result' : 'standing');
    url.searchParams.delete('scope');
    if (state.tab === 'results' && resultMode === 'league') url.searchParams.set('resultView', 'league');
    else url.searchParams.delete('resultView');
    url.searchParams.set('gw', state.round.id);
  } else if (['standing', 'table', 'result'].includes(url.searchParams.get('view'))) {
    url.searchParams.delete('view');
    url.searchParams.delete('scope');
    url.searchParams.delete('gw');
    url.searchParams.delete('resultView');
  }
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}
const leaguePath = (path, scope = leagueId) =>
  scope === null ? path : `${path}${path.includes('?') ? '&' : '?'}league=${scope}`;

async function api(path, method = 'GET', body, timeoutMs) {
  const auth = path === 'signup' || path === 'login';
  const token = auth || path === 'rules' ? null : state.token;
  const headers = {};
  if (body) headers['Content-Type'] = auth ? 'text/plain;charset=UTF-8' : 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const limit = timeoutMs ?? (auth ? 15_000 : 0);
  const controller = limit ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), limit) : null;
  let response;
  let value;
  try {
    response = await fetch(`${apiBase}/api/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: method === 'GET' ? 'no-store' : 'default', signal: controller?.signal });
    value = await response.json().catch(error => {
      if (controller?.signal.aborted) throw error;
      return null;
    });
  } catch {
    if (auth) throw new Error(controller.signal.aborted ? '请求超时，请重试。若账号已创建，可直接登录。' : '暂时连不上账号服务，请检查网络后重试。');
    throw Object.assign(new Error('Could not reach the server. Check your connection and retry.'), { retryable: true });
  } finally {
    if (timeout !== null) clearTimeout(timeout);
  }
  if (response.status === 401 && token && path !== 'logout') {
    const error = '登录状态已失效，请重新登录。';
    if (state.token === token) {
      clearSession();
      state.message = error;
      render();
    }
    throw Object.assign(new Error(error), { status: 401 });
  }
  if (!value) throw Object.assign(new Error(auth ? '账号服务暂时不可用，请稍后重试。' : 'Service unavailable. Try again.'), { retryable: response.ok || response.status >= 500 });
  if (!response.ok) throw Object.assign(new Error(value.error ?? 'Request failed'), {
    status: response.status, credentialContext: value.credentialContext, legacy: value.legacy,
  });
  return value;
}

async function stabilizeCredentialContext(user, token, password, credential, privateKey) {
  const credentialContext = newCredentialContext();
  const next = await credentials(credentialContext, password);
  const wrappedDraftKey = await wrapDraftKey(privateKey, next.privateKey, user.id);
  if (state.token === token) {
    await api('account/credential-context', 'PUT', { credential, newCredential: next.credential, credentialContext, wrappedDraftKey }, 8_000);
  }
}

function mark() {
  return `<img class="brand-mark" src="${brandLogo}" alt="" width="40" height="40">`;
}

function crest(team) {
  if (!team) return '';
  const position = crestPositions.get(team.code);
  const size = `${crestIndex.columns * 100}% ${crestIndex.rows * 100}%`;
  const art = position ? `<span class="crest-art" style="background-position:${position};background-size:${size}"></span>` : '';
  return `<span class="crest ${position ? 'crest-packed' : ''}" aria-hidden="true"><span class="crest-short">${safe(team.short)}</span>${art}</span>`;
}

function portraitSources(player, size) {
  const code = Number(player?.code);
  const local = portraitIndex.assets[code];
  const src = local ? `${photoDirectory}${local}` : code > 0 && !unavailablePhotos.has(code)
    ? `https://resources.premierleague.com/premierleague25/photos/players/110x140/${code}.png`
    : anonymousPhoto;
  const hd = size !== 'standard' && portraitHdIndex.assets[code];
  const hdSrc = hd ? `${import.meta.env.BASE_URL}portraits-hd/${portraitHdIndex.season}/${hd}` : src;
  const localFoil = size === 'foil' && foilPortraitIndex.assets[code];
  const image = localFoil ? `${import.meta.env.BASE_URL}portraits-foil/${localFoil}` : hdSrc;
  const fallback = localFoil ? hdSrc : src;
  return { image, fallback, foil: Boolean(localFoil) };
}

function portrait(player, eager = false, size = 'standard') {
  const { image, fallback, foil } = portraitSources(player, size);
  return `<span class="player-photo">${player ? `<img src="${safe(image)}" ${image !== fallback ? `data-standard-src="${safe(fallback)}"` : ''} data-portrait alt="" loading="${eager ? 'eager' : 'lazy'}" fetchpriority="${eager ? (foil ? 'high' : 'auto') : 'low'}" decoding="async" width="${foil ? 500 : 33}" height="${foil ? 500 : 39}">` : ''}</span>`;
}

function defaultRound(rounds = state.rounds, now = clock()) {
  const latestStarted = rounds.find(round => !round.demo && round.deadline <= now);
  return latestStarted && !latestStarted.final ? latestStarted
    : rounds.findLast(round => !round.demo && round.deadline > now) ?? latestStarted ?? rounds[0];
}

function clearSession() {
  collectionData = collectionRequest = null;
  collectionError = false;
  memberCollection = null;
  forgetSession(state.token);
  clearTimeout(prepareTimer);
  preparedSubmission = null;
  warmRounds.clear();
  warmLeagueLists.clear();
  pendingRound = null;
  Object.assign(rulesEditor, { open: false, draft: null, loading: false, saving: false, conflict: false, error: '', notice: '' });
  state.privateKey = null;
  adminUsers = null;
  adminError = '';
  adminRoundId = null;
  adminLeagueMessage = '';
  Object.assign(adminLeagueDirectory, { open: false, data: null, error: '', request: null });
  adminLeagueDirectory.expanded.clear();
  leagues = [];
  leaguesEnabled = false;
  leagueId = null;
  canPick = true;
  leagueJoinedAt = null;
  leagueInvite = null;
  try { localStorage.removeItem(leaguePreference); } catch { /* Site preferences are optional. */ }
  try { sessionStorage.removeItem(savedPickView); } catch { /* The sealed submission remains available. */ }
  followGameweek = true;
  expandedStanding.clear();
  expandedResults.clear();
  Object.assign(state, { token: null, user: null, rounds: [], round: null, message: '', picks: {}, editor: null, pickEdits: {}, signup: false });
}

function fetchRoundList(scope, reuse = false) {
  const entry = warmLeagueLists.get(scope);
  if (reuse && entry?.data && Date.now() - entry.data.receivedAt < warmRoundLifetime) return Promise.resolve(entry.data);
  if (entry?.request) return entry.request;
  const token = state.token;
  const cached = { data: entry?.data };
  cached.request = api(leaguePath('rounds', scope), 'GET', undefined, 10_000).then(listing => {
    cached.data = { listing, receivedAt: Date.now() };
    if (token === state.token && !scope && listing.leagueId && !warmLeagueLists.has(listing.leagueId)) {
      warmLeagueLists.set(listing.leagueId, cached);
    }
    return cached.data;
  }).finally(() => { cached.request = null; });
  warmLeagueLists.set(scope, cached);
  return cached.request;
}

async function loadRoundList(scope = leagueId, reuse = false) {
  const token = state.token;
  const request = ++leagueListingRequest;
  let data;
  try {
    data = await fetchRoundList(scope, reuse);
  } catch (error) {
    if (![403, 404].includes(error.status) || state.user || scope === null) throw error;
    data = await fetchRoundList(null);
  }
  if (token !== state.token || request !== leagueListingRequest) return false;
  const { listing, receivedAt } = data;
  state.user = listing.user;
  // A cached listing can predate joining a league in this tab.
  const joined = new Set(reuse ? leagues.filter(league => league.joined).map(league => league.id) : []);
  leagues = (listing.leagues ?? []).map(league => joined.has(league.id) ? { ...league, joined: 1 } : league);
  leaguesEnabled = listing.leaguesEnabled ?? false;
  leagueId = listing.leagueId ?? null;
  canPick = listing.canPick !== false;
  leagueJoinedAt = listing.leagues?.find(league => league.id === leagueId)?.joinedAt ?? null;
  if (!canPick && state.tab === 'picks') state.tab = 'results';
  try {
    if (leagueId && leaguesEnabled) localStorage.setItem(leaguePreference, String(leagueId));
    else localStorage.removeItem(leaguePreference);
  } catch { /* Site preferences are optional. */ }
  state.rounds = [...listing.rounds];
  if (state.user.canViewScoringDemo) state.rounds.push({ id: 'demo', event: 12, deadline: 0, demo: true });
  state.timeOffset = listing.now - receivedAt;
  return true;
}

async function enter() {
  const requestedPicks = state.tab === 'picks';
  if (!await loadRoundList()) return;
  if (state.user.canViewScoringDemo && params.get('demo') === 'result' && !rulesView() && !profileView() && !adminView) {
    await openRound('demo');
    return;
  }
  if (profileView()) {
    render();
    refreshCollection();
    return;
  }
  if (adminView) {
    render();
    if (state.user.admin) await refreshAdmin();
    return;
  }
  const requested = new URLSearchParams(location.search).get('gw');
  const retiredFrom = leagues.find(league => league.id === leagueId)?.retiredFrom;
  const archivedRound = retiredFrom && requested && state.rounds.some(round => round.id === requested);
  if ((retiredFrom && !archivedRound) || (requestedPicks && !canPick && !archivedRound && leagues.some(league => league.joined))) {
    if (!await loadRoundList(null)) return;
    if (canPick && requestedPicks) state.tab = 'picks';
  }
  const upcoming = defaultRound();
  const previous = state.rounds.find(round => !round.demo && round.id === requested);
  const round = previous || upcoming;
  followGameweek = state.tab !== 'results' && (!previous || previous.id === upcoming?.id);
  if (round) await openRound(round.id, true);
  else render();
}

async function switchLeague(id, joined = false) {
  if (state.busy || (!joined && id === leagueId)) return;
  if (joined) {
    warmLeagueLists.delete(id);
    for (const key of warmRounds.keys()) if (key.startsWith(`${id}/`)) warmRounds.delete(key);
    state.tab = 'picks';
  }
  state.busy = true;
  roundRequest++;
  pendingRound = null;
  for (const control of root.querySelectorAll('.league-actions :is(select, button)')) control.disabled = true;
  root.insertAdjacentHTML('beforeend', `<div class="league-loading" role="status">${loadingIndicator('Loading league…')}</div>`);
  const selectedRound = !joined ? state.round?.id : null;
  const likelyRounds = warmLeagueLists.get(id)?.data?.listing.rounds ?? [];
  const likelyRound = likelyRounds.find(round => round.id === selectedRound) ?? defaultRound(likelyRounds);
  if (likelyRound && !cachedResultRound(likelyRound.id, id)) fetchRound(likelyRound.id, true, id).catch(() => {});
  try {
    if (!await loadRoundList(id, !joined)) return;
    expandedStanding.clear();
    followGameweek = state.tab !== 'results';
    state.round = null;
    const round = state.rounds.find(item => item.id === selectedRound && !item.demo) ?? defaultRound();
    if (round) await openRound(round.id, true);
  } catch (error) {
    state.busy = false;
    showError(error);
    return;
  } finally {
    if (state.busy) {
      state.busy = false;
      render();
    }
  }
  if (state.tab === 'results') refreshLiveScores(true);
  return true;
}

async function refreshCachedPick(preview, scope) {
  const { round } = preview;
  const stillViewing = () => state.round === round && leagueId === scope && !pendingRound && !adminView && !rulesView() && !profileView()
    && canPick && state.tab === 'picks' && !pendingPick(state.editor);
  const receipt = await api(leaguePath(`rounds/${round.id}/submission`, scope), 'GET', undefined, 5_000);
  if (!stillViewing() || receipt.receipt === (round.receipt?.receipt ?? null)) return;
  const fresh = await fetchRound(round.id, false, scope);
  if (stillViewing() && !state.busy) await openRound(round.id, true, fresh);
}

async function loadAdminUsers() {
  const token = state.token;
  const request = ++adminRequest;
  try {
    const { users, roundId } = await api('admin/users');
    if (token !== state.token || request !== adminRequest) return;
    adminUsers = users;
    adminRoundId = roundId ?? defaultRound()?.id;
    adminError = '';
  } catch (error) {
    if (token !== state.token || request !== adminRequest) return;
    adminError = error.message;
  }
  if (adminView && !rulesView() && !profileView()) render();
}

async function loadAdminLeagues() {
  if (!adminView || !state.user?.admin) return;
  const token = state.token;
  const request = api('admin/leagues', 'GET', undefined, 8_000);
  const directory = adminLeagueDirectory;
  directory.request = request;
  directory.error = '';
  updateAdminLeagues();
  try {
    const { leagues } = await request;
    if (state.token === token && directory.request === request) directory.data = leagues;
  } catch (error) {
    if (state.token === token && directory.request === request) directory.error = error.message;
  } finally {
    if (state.token === token && directory.request === request) {
      directory.request = null;
      updateAdminLeagues();
    }
  }
}

function refreshAdmin() {
  return Promise.all([loadAdminUsers(), adminLeagueDirectory.open && loadAdminLeagues()]);
}

function accountMenu() {
  if (state.demo) return '<a href="./">Back</a>';
  const name = safe(state.user.name);
  return `<details class="account-menu">
    <summary class="account-name" title="${name}"><bdi>${name}</bdi></summary>
    <div class="account-options">
      <a href="${adminView ? './#profile' : '#profile'}"${adminView ? ' data-admin-route' : profileView() && !profileMember() ? ' aria-current="page"' : ''}>个人资料</a>
      <button type="button" data-action="logout">退出登录</button>
    </div>
  </details>`;
}

function siteHeader() {
  const brand = `${mark()}<span>Chosen 1</span>`;
  return `<header class="site-head"><div class="site-bar">
    <a class="brand" href="./" aria-label="Chosen 1 首页">${brand}</a>
    <nav class="site-navigation" aria-label="站点导航"><a class="rules-link" href="#rules" aria-label="游戏规则" title="游戏规则"${rulesView() ? ' aria-current="page"' : ''}><span aria-hidden="true">?</span></a>
      ${state.user ? accountMenu() : ''}
    </nav>
  </div></header>`;
}

function leagueControls(round) {
  if (state.demo) return '';
  const availableLeagues = leagues.filter(league => !league.retiredFrom
    || (round && !round.demo && roundOrder(round.id) < roundOrder(league.retiredFrom)));
  return `
    <div class="league-actions">
      ${availableLeagues.length ? `<span class="round-picker"><select id="league-select" aria-label="当前联赛" ${state.busy ? 'disabled' : ''}>
        ${availableLeagues.map(league => `<option value="${league.id}" ${leagueId === league.id ? 'selected' : ''}>${safe(league.name)}</option>`).join('')}
      </select></span>` : '<span class="league-label">还未加入联赛</span>'}
      <button class="league-join" type="button" data-action="league-join-open" ${state.busy ? 'disabled' : ''}>加入联赛</button>
    </div>
    <dialog class="panel admin-dialog league-dialog" id="league-dialog" aria-labelledby="league-dialog-title">
    <h2 id="league-dialog-title">加入联赛</h2>
    <form id="league-join-form">
      <label class="sr-only" for="league-code">联赛码</label>
      <input id="league-code" name="code" placeholder="6 位英文字母" pattern="[A-Za-z]{6}" maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false" required>
      <p id="league-preview"></p>
      <p class="form-message" id="league-error" role="alert"></p>
      <div class="admin-dialog-actions"><button class="plain" type="button" data-action="league-join-cancel">取消</button><button class="primary" type="submit">继续</button></div>
    </form>
  </dialog>`;
}

function foilName(displayName, fullName) {
  const initial = displayName.match(/^(\p{L})\.\s*(\S.*)$/u);
  const surname = initial?.[2] ?? displayName;
  if (fullName?.endsWith(` ${surname}`)) {
    const firstName = fullName.slice(0, -surname.length).trimEnd();
    if (!initial || firstName[0]?.localeCompare(initial[1], undefined, { sensitivity: 'base' }) === 0) {
      return { name: surname, firstName };
    }
  }
  return { name: displayName, firstName: '' };
}

function foilDetails(card, portraitSize = 'foil') {
  const { player, club, teams, event, kickoff, dateLabel, season } = card;
  const code = Number(player.code);
  const displayName = (player.name || player.fullName || '').trim();
  const { name, firstName } = foilName(displayName, player.fullName?.trim());
  const match = teams?.every(Boolean) && teams.length ? teams : [club];
  const framing = portraitSize === 'foil' ? foilPortraitIndex.framing[code] : null;
  const albumName = albumArtNames.get(code);
  const albumImage = portraitSize === 'foil' && season === 2026 && albumName
    && !foilPortraitIndex.assets[code] && !portraitHdIndex.assets[code]
    ? `${import.meta.env.BASE_URL}album/2026/${code}.webp` : '';
  const date = kickoff ? dateLabel ?? foilDate.format(new Date(kickoff)) : '';
  const redrawAlbumName = Boolean(albumImage && name !== displayName && albumName === displayName);
  return { name, firstName, match, event, date, framing, albumImage, redrawAlbumName };
}

function foilFace(card, portraitSize = 'foil') {
  const { player, kickoff, scoreLabel } = card;
  const { name, firstName, match, event, date, framing, albumImage, redrawAlbumName } = foilDetails(card, portraitSize);
  return `<span class="foil-face${albumImage ? ' foil-face-album' : ''}${redrawAlbumName ? ' foil-face-album-name' : ''}" style="--foil-name-length:${[...name].length || 1}${framing ? `;--foil-photo-x:${framing.x ?? 0}cqw;--foil-photo-y:${framing.y ?? 0}cqw` : ''}">
    ${albumImage ? `<img class="foil-album-image" src="${safe(albumImage)}" alt="" width="360" height="504" loading="lazy" decoding="async">` : portrait(player, false, portraitSize)}
    <span class="foil-face-top">
      ${albumImage ? '' : `<img src="${brandLogo}" alt="" width="40" height="40"><span>Chosen 1</span>`}
      ${event ? `<b>GW${safe(event)}</b>` : ''}
    </span>
    <span class="foil-face-bottom">
      ${!albumImage || redrawAlbumName ? `<span class="foil-face-name">${firstName ? `<bdi class="foil-face-first">${safe(firstName)}</bdi>` : ''}<bdi>${safe(name)}</bdi>${scoreLabel ? `<b class="rules-foil-total">${safe(scoreLabel)}</b>` : ''}</span>` : ''}
      ${!albumImage || event ? `<span class="foil-face-meta">
        <span class="foil-face-teams">${match.map(team => `<span class="foil-face-team">${crest(team)}${safe(team?.short)}</span>`).join('<span class="foil-face-versus">vs</span>')}</span>
        ${date ? `<time datetime="${safe(kickoff)}">${safe(date)}</time>` : ''}
      </span>` : redrawAlbumName ? '<span class="foil-face-meta foil-face-meta-spacer" aria-hidden="true"></span>' : ''}
    </span>
  </span>`;
}

function foilTile(card) {
  return `<li><button type="button" class="foil-card" data-action="foil-open" data-id="${safe(card.id)}" aria-haspopup="dialog" aria-label="查看 ${safe(card.name)} 闪卡">
        ${foilFace(card)}
      </button></li>`;
}

function renderAlbum(cards, roster, albumPath, clubCode) {
  if (!roster) return '<section class="panel empty"><p>暂无球队名单</p></section>';
  const playersByTeam = new Map();
  for (const player of roster.players) {
    const players = playersByTeam.get(player.team) ?? [];
    players.push(player);
    playersByTeam.set(player.team, players);
  }
  const activeTeams = new Map(roster.teams.map(team => [team.code, team]));
  const teams = new Map(activeTeams);
  for (const card of cards) if (!teams.has(card.club.code)) teams.set(card.club.code, card.club);
  const clubs = [...teams.values()].map(club => {
    const prizes = cards.filter(card => card.club.code === club.code);
    const owned = new Set(prizes.map(card => card.player.code));
    const players = (activeTeams.has(club.code) ? playersByTeam.get(club.id) ?? [] : [])
      .toSorted((a, b) => (b.ownership ?? 0) - (a.ownership ?? 0) || a.name.localeCompare(b.name));
    return { ...club, prizes, count: owned.size, total: new Set([...owned, ...players.map(player => player.code)]).size,
      remaining: players.filter(player => !owned.has(player.code)) };
  }).sort((a, b) => Number(b.count > 0) - Number(a.count > 0) || a.name.localeCompare(b.name));
  if (!clubs.length) return '<section class="panel empty"><p>暂无球队名单</p></section>';
  const selected = clubs.find(club => club.code === Number(clubCode)) ?? clubs[0];
  const collectedClubs = clubs.filter(club => club.count > 0).length;
  return `<div class="album-overview">
      <div>已点亮球队<span><b>${collectedClubs}</b> / ${clubs.length} 支球队</span></div>
      <div>已收集球星卡<span><b>${cards.length}</b></span></div>
      <progress class="album-progress" aria-label="球队点亮进度" value="${collectedClubs}" max="${clubs.length}"></progress>
    </div>
    <nav class="album-clubs" aria-label="球队">${clubs.map(club => `
      <a class="panel album-club${club.count ? '' : ' album-locked'}" href="${albumPath}/${club.code}" aria-label="${safe(club.name)} ${club.count}/${club.total}" title="${safe(club.name)}"${selected === club ? ' aria-current="page"' : ''}>
        ${crest(club)}<span class="album-club-name">${safe(club.name)}</span>
        <small>${club.count}/${club.total}</small>
      </a>`).join('')}</nav>
    <section class="album-team" aria-label="${safe(selected.name)}">
      <div class="album-team-heading"><h2>${safe(selected.name)}</h2><span>${selected.count}/${selected.total}</span></div>
      <ul class="album-cards">
        ${selected.prizes.map(foilTile).join('')}
        ${selected.remaining.map(player => `<li class="album-blank" aria-label="${safe(player.name)}，未收集">
          ${foilFace({ player, club: selected, season: roster.season })}
        </li>`).join('')}
      </ul>
    </section>`;
}

function collectionStatus(error = collectionError) {
  const message = error ? '<p>暂时无法加载收藏</p><button type="button" class="plain" data-action="collection-retry">重试</button>'
    : `<p role="status">${loadingIndicator('正在载入收藏…')}</p>`;
  return `<section class="panel empty">${message}</section>`;
}

function renderProfileSettings() {
  return `<div class="panel profile-settings">
      <div class="profile-setting"><span>用户名</span><bdi>${safe(state.user.name)}</bdi>
        <button class="plain" type="button" data-action="rename-open">更改用户名</button></div>
      <div class="profile-setting"><span>密码</span>
        <button class="plain" type="button" data-action="password-open">更改密码</button></div>
      <p id="password-notice" class="form-message" role="status"></p>
    </div>
    <dialog class="panel admin-dialog rename-dialog" id="rename-dialog" aria-labelledby="rename-title" aria-describedby="rename-confirmation">
      <h2 id="rename-title">更改用户名</h2>
      <form id="rename-form" novalidate>
        <label class="sr-only" for="rename-username">新用户名</label>
        <input id="rename-username" name="username" placeholder="新用户名" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus>
        <p id="rename-confirmation">更改后，下次登录请使用新用户名。</p>
        <p id="rename-error" class="form-message" role="alert"></p>
        <div class="admin-dialog-actions"><button class="plain" type="button" data-action="rename-cancel">取消</button><button class="primary" type="submit">确认更改</button></div>
      </form>
    </dialog>
    <dialog class="panel admin-dialog password-dialog" id="password-dialog" aria-labelledby="password-title">
      <h2 id="password-title">更改密码</h2>
      <form id="password-form">
        <label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required autofocus></label>
        <label>新密码<input name="newPassword" type="password" autocomplete="new-password" required></label>
        <label>确认新密码<input name="confirmPassword" type="password" autocomplete="new-password" required></label>
        <p id="password-error" class="form-message" role="alert"></p>
        <div class="admin-dialog-actions"><button class="plain" type="button" data-action="password-cancel">取消</button><button class="primary" type="submit">确认更改</button></div>
      </form>
    </dialog>`;
}

function profileTabs(active) {
  const prefix = adminView ? './' : '';
  const back = adminView ? ' data-admin-route' : '';
  const selected = tab => tab === active ? ' aria-current="page"' : '';
  return `<nav class="profile-tabs" aria-label="个人主页">
    <a href="${prefix}#profile"${back}${selected('collection')}>收集</a>
    <a href="${prefix}#profile/settings"${back}${selected('settings')}>设置</a>
    ${state.user.admin ? `<a href="?admin=1" data-admin-route${selected('admin')}>后台</a>` : ''}
  </nav>`;
}

function foilDialog() {
  return `<dialog class="foil-dialog" id="foil-dialog" aria-label="闪卡">
    <div class="foil-preview"></div>
    <form method="dialog"><button type="submit" class="plain foil-close" aria-label="关闭" autofocus>×</button></form>
  </dialog>`;
}

function renderProfile() {
  const member = profileMember();
  const view = member ? viewedCollection() : null;
  const data = member ? view?.data : collectionData;
  const profilePath = member ? `#profile/player/${member}` : '#profile';
  const settings = location.hash === '#profile/settings';
  const album = profileAlbum();
  const cards = profileFoils();
  let collection;
  if (view?.missing) collection = '<section class="panel empty"><p>找不到该玩家</p></section>';
  else if (album && data) collection = renderAlbum(cards, data.roster, `${profilePath}/album`, album[1]);
  else if (!album && cards.length) collection = `<ul class="foil-collection">${cards.map(foilTile).join('')}</ul>`;
  else if (data) collection = '<section class="panel empty"><p>暂无收藏</p></section>';
  else collection = collectionStatus(member ? view?.error ?? false : collectionError);

  root.innerHTML = `${siteHeader()}<main class="site-main profile-main" lang="zh-CN">
    ${member ? `<header class="member-profile-head">
      <a class="plain" href="${state.tab === 'standing' && !adminView ? '#' : '?view=standing'}">返回积分榜</a>
      <h1 id="profile-heading" tabindex="-1"><bdi>${safe(data?.name ?? '闪卡收藏')}</bdi></h1>
    </header>` : `<h1 class="sr-only" id="profile-heading" tabindex="-1">个人主页</h1>${profileTabs(settings ? 'settings' : 'collection')}`}
    ${settings ? renderProfileSettings() : `
      <nav class="profile-subtabs" aria-label="收集">
        <a href="${profilePath}"${!album ? ' aria-current="page"' : ''}>${member ? 'Ta的收藏' : '我的收藏'}</a>
        <a href="${profilePath}/album"${album ? ' aria-current="page"' : ''}>球星卡册</a>
      </nav>
      ${collection}
      ${cards.length ? foilDialog() : ''}`}
  </main>`;
}

let foilExport = null;
function foilImageSource(blob) {
  // A plain image URL lets the browser offer its native image actions.
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function renderFoilExport(card, visibleSource) {
  const sources = portraitSources(card.player, 'foil');
  const { makeFoilImage } = await import('./foil-image.js');
  const blob = await makeFoilImage(foilDetails(card),
    [visibleSource || sources.image, sources.fallback, anonymousPhoto], brandLogo, crestSheet);
  const image = new Image(1080, 1512);
  image.className = 'foil-save-image';
  image.alt = '';
  image.src = await foilImageSource(blob);
  await image.decode();
  return image;
}

async function openFoil(button) {
  const card = profileFoils().find(card => card.id === button.dataset.id);
  const dialog = root.querySelector('#foil-dialog');
  if (!card || !dialog || dialog.open) return;
  const preview = dialog.querySelector('.foil-preview');
  const face = button.querySelector('.foil-face').cloneNode(true);
  const photo = face.querySelector('.player-photo img, .foil-album-image');
  photo.loading = 'eager';
  photo.fetchPriority = 'high';
  const glint = document.createElement('span');
  glint.className = 'foil-glint';
  glint.setAttribute('aria-hidden', 'true');
  preview.replaceChildren(face, glint);
  dialog.setAttribute('aria-label', `${card.name} 闪卡`);
  dialog.showModal();

  const active = () => dialog.isConnected && dialog.open && preview.contains(face);
  const cached = foilExport?.id === card.id ? foilExport : null;
  if (cached?.image) preview.prepend(cached.image);
  if (!photo.complete || !photo.naturalWidth) await photo.decode().catch(() => {});
  if (!active()) return;
  glint.classList.add('foil-glint-active');
  // Let the browser paint the card and finish the sweep before composing the PNG.
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await Promise.allSettled(glint.getAnimations().map(animation => animation.finished));
  if (!active() || cached?.image?.parentNode === preview) return;

  const entry = cached ?? { id: card.id, promise: renderFoilExport(card, photo.currentSrc) };
  foilExport = entry;
  try {
    entry.image = await entry.promise;
    if (active()) preview.prepend(entry.image);
  } catch {
    if (foilExport === entry) foilExport = null;
  }
}

async function submitPasswordChange(form) {
  const dialog = form.closest('dialog');
  if (!dialog.open || state.busy) return;
  const { currentPassword, newPassword, confirmPassword } = form.elements;
  const current = currentPassword.value, next = newPassword.value;
  const message = form.querySelector('#password-error');
  if (next !== confirmPassword.value || next === current) {
    message.textContent = next === current ? '新密码须与当前密码不同。' : '两次输入的新密码不一致。';
    (next === current ? newPassword : confirmPassword).focus();
    return;
  }
  const token = state.token;
  const userId = state.user.id;
  const submit = form.querySelector('[type="submit"]');
  message.textContent = '';
  state.busy = submit.disabled = true;
  try {
    const { credentialContext: previousContext } = await api('account/password', 'GET', undefined, 8_000);
    const credentialContext = newCredentialContext();
    const [oldKeys, newKeys] = await Promise.all([credentials(previousContext, current), credentials(credentialContext, next)]);
    if (token !== state.token) return;
    const wrappedDraftKey = await wrapDraftKey(state.privateKey, newKeys.privateKey, userId);
    await api('account/password', 'PUT', {
      credential: oldKeys.credential, previousContext, newCredential: newKeys.credential, credentialContext, wrappedDraftKey,
    }, 8_000);
    if (token !== state.token) return;
    form.reset();
    dialog.close();
    const notice = root.querySelector('#password-notice');
    if (notice) notice.textContent = '密码已更改，其他设备需要重新登录。';
    root.querySelector('[data-action="password-open"]')?.focus({ preventScroll: true });
  } catch (error) {
    message.textContent = error.message;
    if (error.status === 403) {
      currentPassword.value = '';
      currentPassword.focus();
    }
  } finally {
    submit.disabled = false;
    state.busy = false;
  }
}

function displayPublishedRules(rules) {
  if (rules.version < publishedRules.version) return;
  publishedRules = rules;
  const panel = root.querySelector('.rules-panel');
  if (panel) panel.innerHTML = ruleSections(rules.text, safe);
}

function loadPublishedRules() {
  rulesRequest ??= api('rules', 'GET', undefined, 10_000)
    .then(rules => {
      displayPublishedRules(rules);
      return publishedRules;
    })
    .finally(() => { rulesRequest = null; });
  return rulesRequest;
}

function renderRulesEditor() {
  const { open, draft, loading, saving, conflict, error, notice } = rulesEditor;
  return `<details class="panel admin-rules" id="admin-rules" ${open ? 'open' : ''}>
    <summary>编辑规则</summary>
    ${loading ? '<p class="muted" role="status">正在载入规则…</p>' : draft ? `
      <form id="rules-form">
        <label class="sr-only" for="rules-text">规则正文</label>
        <textarea id="rules-text" name="text" rows="13" maxlength="${rulesTextLimit}" required ${saving ? 'readonly' : ''}>${safe(draft.text)}</textarea>
        <details class="rules-format"><summary>排版</summary><p><code>##</code> 标题 · <code>-</code> 列表 · <code>&gt;</code> 示例 · <code>==文字==</code> 高亮</p></details>
        <div class="rules-editor-actions">
          <p class="form-message" role="alert">${safe(error)}</p>
          <p class="muted" role="status">${safe(notice)}</p>
          ${conflict ? '<button class="plain" type="button" data-action="rules-reload">重新载入</button>' : ''}
          <button class="primary" type="submit" ${saving ? 'disabled' : ''}>${saving ? '正在保存…' : '保存规则'}</button>
        </div>
      </form>` : error ? `<p class="form-message" role="alert">${safe(error)}</p><button class="plain" type="button" data-action="rules-reload">重试</button>` : ''}
  </details>`;
}

async function loadRulesEditor() {
  if (!adminView || !state.user?.admin || rulesEditor.loading || rulesEditor.saving) return;
  const token = state.token;
  Object.assign(rulesEditor, { loading: true, conflict: false, error: '', notice: '' });
  render();
  try {
    const rules = await loadPublishedRules();
    if (token === state.token) rulesEditor.draft = { ...rules };
  } catch (error) {
    if (token === state.token) rulesEditor.error = error.message;
  } finally {
    if (token === state.token) {
      rulesEditor.loading = false;
      if (adminView && !rulesView() && !profileView()) render();
    }
  }
}

async function saveRulesEditor() {
  if (!adminView || !state.user?.admin || !rulesEditor.draft || rulesEditor.saving) return;
  const token = state.token;
  Object.assign(rulesEditor, { saving: true, conflict: false, error: '', notice: '' });
  render();
  try {
    const saved = await api('admin/rules', 'PUT', rulesEditor.draft, 10_000);
    displayPublishedRules(saved);
    if (token === state.token) Object.assign(rulesEditor, { draft: { ...saved }, notice: '已发布' });
  } catch (error) {
    if (token === state.token) Object.assign(rulesEditor, { conflict: error.status === 409, error: error.message });
  } finally {
    if (token === state.token) {
      rulesEditor.saving = false;
      if (adminView && !rulesView() && !profileView()) render();
    }
  }
}

function renderAdminLeagues() {
  const { data, error, expanded } = adminLeagueDirectory;
  if (error) return `<p class="form-message" role="alert">${safe(error)}</p><button class="plain" type="button" data-action="admin-leagues-retry">重试</button>`;
  if (!data) return '<p class="muted" role="status">正在载入联赛…</p>';
  if (!data.length) return '<p class="muted">暂无联赛</p>';
  return data.map(({ id, name, code, capacity, event, members }) => `
    <details class="admin-league panel" data-admin-league="${id}" ${expanded.has(id) ? 'open' : ''}>
      <summary><span class="admin-league-label"><bdi>${safe(name)}</bdi>
        <code aria-label="联赛码 ${safe(code)}">${safe(code)}</code>
        <span class="muted">${members.length}${capacity === null ? '' : ` / ${capacity}`} 人</span>
      </span></summary>
      <div class="admin-league-controls">
        <form data-league-form="edit">
          <label>联赛名称<input name="name" value="${safe(name)}" maxlength="24" required></label>
          <label>联赛码<input name="code" value="${safe(code)}" maxlength="6" pattern="[A-Za-z]{6}" autocapitalize="characters" required></label>
          <label>人数上限<input name="capacity" value="${capacity ?? ''}" placeholder="不限" type="number" min="1" step="1"></label>
          <button class="primary" type="submit">保存联赛</button>
        </form>
        <form data-league-form="add">
          <label>用户名<input name="username" list="registered-league-users" required autocomplete="off"></label>
          <button class="plain" type="submit">加入玩家</button>
        </form>
        <p class="form-message" role="alert" data-league-error></p>
      </div>
      ${members.length ? `<table class="admin-table" aria-label="${safe(name)} 成员">
        <thead><tr><th scope="col">成员</th><th scope="col">${event === null ? '' : `GW${event} `}已保存球员</th><th scope="col">操作</th></tr></thead>
        <tbody>${members.map(member => `<tr><th scope="row"><bdi>${safe(member.name)}</bdi></th><td>${member.pickCount ?? (event === null ? '—' : '待同步')}</td><td><button type="button" class="plain admin-danger" data-action="league-remove" data-id="${safe(member.id)}" aria-label="移出 ${safe(member.name)}">移出</button></td></tr>`).join('')}</tbody>
      </table>` : '<p class="muted">暂无成员</p>'}
    </details>`).join('');
}

function updateAdminLeagues() {
  const view = root.querySelector('#admin-league-list');
  if (view) view.innerHTML = renderAdminLeagues();
}

function renderAdmin() {
  const users = state.user.admin && adminUsers;
  root.innerHTML = `${siteHeader()}
  <main class="site-main profile-main admin-main" lang="zh-CN">
    ${profileTabs('admin')}
    <h1>账号管理</h1>
    ${!state.user.admin ? '<p class="panel empty">当前账号没有后台权限。</p>' : `
      ${renderRulesEditor()}
      <details class="panel admin-rules" id="admin-leagues" ${adminLeagueDirectory.open ? 'open' : ''}>
        <summary>联赛管理</summary>
        <datalist id="registered-league-users">${(users || []).map(user => `<option value="${safe(user.name)}"></option>`).join('')}</datalist>
        <div id="admin-league-list">${renderAdminLeagues()}</div>
      </details>
      <details class="panel admin-rules" ${adminLeagueMessage ? 'open' : ''}><summary>创建联赛</summary>
        <form id="league-create-form">
          <input name="name" aria-label="联赛名称" placeholder="联赛名称" maxlength="24" required>
          <input name="capacity" aria-label="人数上限" placeholder="人数上限（留空不限）" type="number" min="1" step="1">
          <div class="rules-editor-actions"><p id="admin-league-message" role="status">${safe(adminLeagueMessage)}</p><button class="primary" type="submit">创建联赛</button></div>
        </form>
      </details>
      <p class="admin-error" role="alert">${safe(adminError)}</p>
      <p class="admin-notice" id="admin-password-notice" role="status"></p>
      ${users ? `<div class="panel table-wrap"><table class="admin-table" aria-label="注册账号">
        <thead><tr><th class="admin-index" scope="col">序号</th><th scope="col">注册账号</th>${adminRoundId ? '<th scope="col">已保存球员</th>' : ''}<th scope="col">操作</th></tr></thead>
        <tbody>${users.map((user, index) => `<tr><td class="admin-index">${index + 1}</td><th scope="row"><bdi>${safe(user.name)}</bdi></th>${adminRoundId ? `<td>${user.pickCount ?? '待同步'}</td>` : ''}<td><div class="admin-account-actions">
          <button class="plain" type="button" data-action="admin-reset-open" data-id="${safe(user.id)}">重置密码</button>
          ${user.id === state.user.id ? '<span class="muted">当前账号</span>' : `<button class="plain admin-danger" type="button" data-action="admin-delete" data-id="${safe(user.id)}">删除</button>`}
        </div></td></tr>`).join('')}</tbody>
      </table></div>` : adminError ? '<button class="plain" type="button" data-action="admin-reload">重试</button>' : '<p class="panel empty">正在加载账号…</p>'}
      <dialog class="panel admin-dialog" id="admin-password-dialog" aria-labelledby="admin-password-title" aria-describedby="admin-password-impact">
        <h2 id="admin-password-title"></h2>
        <p id="admin-password-impact">重置后需重新登录。已提交的阵容和成绩保留，未截止的旧阵容无法用新密码解锁。</p>
        <form id="admin-password-form">
          <label>新密码<input name="password" type="password" autocomplete="new-password" required autofocus></label>
          <label>确认新密码<input name="confirmPassword" type="password" autocomplete="new-password" required></label>
          <p class="form-message" id="admin-password-error" role="alert"></p>
          <div class="admin-dialog-actions"><button class="plain" type="button" data-action="admin-cancel">取消</button><button class="primary" type="submit">确认重置</button></div>
        </form>
      </dialog>
      <dialog class="panel admin-dialog" id="admin-delete-dialog" aria-labelledby="admin-delete-title">
        <h2 id="admin-delete-title"></h2>
        <p>账号将无法再登录，已有比赛记录保留。</p>
        <div class="admin-dialog-actions"><button class="plain" type="button" data-action="admin-cancel" autofocus>取消</button><button class="primary admin-delete" type="button" data-action="admin-confirm">删除账号</button></div>
      </dialog>`}
  </main>`;
}

const roundCacheKey = (id, scope = leagueId) => `${scope ?? 0}/${id}`;

function cachedRound(id, scope = leagueId) {
  const cached = warmRounds.get(roundCacheKey(id, scope))?.value;
  if (!cached || cached.round.final) return cached;
  const { round, receivedAt } = cached;
  const age = Date.now() - receivedAt;
  return round.cutoffPassed ? (age < 15_000 ? cached : null)
    : (age < warmRoundLifetime && round.deadline - clock() > 30_000 ? cached : null);
}

function cachedResultRound(id, scope = leagueId) {
  const data = warmRounds.get(roundCacheKey(id, scope))?.value;
  return state.tab === 'results' && data?.round.results ? data : null;
}

function rememberPickSnapshot({ round, receivedAt }) {
  if (!canPick || state.tab !== 'picks' || round.cutoffPassed || !round.receipt?.private_draft) return;
  try {
    sessionStorage.setItem(savedPickView, JSON.stringify({
      userId: state.user.id, joinedAt: leagueJoinedAt, receivedAt,
      round: { ...round, results: null },
    }));
  } catch { /* Saved picks remain available from the server. */ }
}

function restorePickSnapshot(id) {
  if (!canPick || state.tab !== 'picks') return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(savedPickView) ?? 'null');
    const round = state.rounds.find(item => item.id === id);
    if (saved?.userId === state.user?.id && saved.joinedAt === leagueJoinedAt && saved.round?.id === id && saved.round.leagueId === leagueId
      && round && round.deadline === saved.round.deadline && clock() < round.deadline && saved.round.receipt?.private_draft) return saved;
  } catch { /* A failed cache read falls back to the server. */ }
  return null;
}

function fetchRound(id, reuse = false, scope = leagueId) {
  const key = roundCacheKey(id, scope);
  const entry = warmRounds.get(key);
  if (entry?.request) return entry.request;
  const value = reuse && cachedRound(id, scope);
  if (value) return Promise.resolve(value);
  const cached = { value: entry?.value };
  cached.request = api(leaguePath(`rounds/${id}`, scope), 'GET', undefined, 12_000)
    .then(round => {
      cached.value = { round, receivedAt: Date.now() };
      return cached.value;
    })
    .finally(() => { cached.request = null; });
  warmRounds.set(key, cached);
  return cached.request;
}

async function prefetchOtherLeague() {
  if (!state.token || adminView || rulesView() || navigator.connection?.saveData) return;
  const other = leagues.find(league => league.id !== leagueId);
  if (!other) return;
  const token = state.token;
  const { listing } = await fetchRoundList(other.id, true);
  if (state.token !== token || other.id === leagueId) return;
  const round = defaultRound(listing.rounds);
  if (round) await fetchRound(round.id, true, other.id);
}

function prefetchRoundNeighbors(id) {
  if (!state.token || adminView || rulesView() || navigator.connection?.saveData) return;
  const index = state.rounds.findIndex(round => round.id === id);
  if (index < 0) return;
  for (const candidate of [state.rounds[index - 1], state.rounds[index + 1]]) {
    if (candidate && !candidate.demo) fetchRound(candidate.id, true).catch(() => {});
  }
}

async function openRound(id, reuse = false, fresh = null) {
  const request = ++roundRequest;
  const token = state.token;
  const cached = fresh || (reuse && (cachedRound(id) || cachedResultRound(id) || restorePickSnapshot(id)));
  if (!cached && id !== state.round?.id) {
    pendingRound = state.rounds.find(round => round.id === id) ?? null;
    if (pendingRound) render();
  }
  let data;
  try {
    data = id === 'demo' ? { round: await api('scoring-demo'), receivedAt: Date.now() }
      : cached || await fetchRound(id);
  } catch (error) {
    if (request !== roundRequest || token !== state.token) return;
    pendingRound = null;
    throw error;
  }
  if (request !== roundRequest || token !== state.token) return;
  const { round, receivedAt } = data;
  if ((!cached || fresh) && typeof round.canPick === 'boolean') canPick = round.canPick;
  const draftRound = round.receipt?.origin_league_id ? { ...round, leagueId: round.receipt.origin_league_id } : round;
  const localDraftKey = draftKey(state.user?.id ?? 'demo', draftRound, round.receipt?.legacy);
  let picks = {};
  let draftKnown = !round.receipt;
  let message = '';
  try {
    const saved = JSON.parse(localStorage.getItem(localDraftKey) ?? 'null');
    if (saved && saved.receipt === round.receipt?.receipt) {
      picks = saved.picks ?? {};
      draftKnown = true;
    }
  } catch { /* A cleared browser cache does not affect the sealed submission. */ }
  if (round.receipt?.private_draft && state.privateKey) {
    try {
      picks = await restoreDraft(round.receipt.private_draft, state.privateKey, localDraftKey);
      draftKnown = true;
    } catch { message = '原阵容已保留并照常计分，当前登录无法解锁。'; }
  }
  if (request !== roundRequest || token !== state.token) return;
  pendingRound = null;
  if (id === 'demo' && state.round?.id !== 'demo') resultMode = 'league';
  state.round = round;
  state.timeOffset = round.now - receivedAt;
  const pickEdits = !state.demo && canPick ? restorePickEdits(round, picks, draftKnown) : {};
  Object.assign(state, { picks, pickEdits, draftKnown, message });
  state.position = 0;
  state.editor = mobile.matches ? null : round.snapshot.fixtures[0]?.id;
  state.query = '';
  if (state.tab === 'picks' && (round.cutoffPassed || !canPick)) state.tab = 'results';
  rememberGameweekView();
  rememberPickSnapshot(data);
  if (!profileView() || state.demo) render();
  if (cached && !fresh && canPick && state.tab === 'picks') refreshCachedPick(data, leagueId).catch(() => {});
  if (cached && state.tab === 'results') refreshLiveScores(true);
  if (round.receipt?.pick_count === null && draftKnown && !round.results) {
    const pickCount = round.snapshot.fixtures.filter(fixture => picks[fixture.id] != null).length;
    api(leaguePath(`rounds/${id}/submission`), 'PATCH', { receipt: round.receipt.receipt, pickCount }, 5_000).catch(() => {});
  }
  if (id !== 'demo') {
    prefetchRoundNeighbors(id);
    prefetchOtherLeague().catch(() => {});
  }
}

function authPassword(id, name, label, autocomplete) {
  return `<label for="${id}">${label}</label>
    <div class="auth-password"><input id="${id}" name="${name}" type="password" required autocomplete="${autocomplete}">
      <button class="plain password-eye" type="button" data-action="password-visibility" aria-controls="${id}" aria-label="显示${label}" data-label="${label}">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/><path class="eye-slash" d="m4 4 16 16"/>
        </svg>
      </button>
    </div>`;
}

function renderAuth() {
  const signup = state.signup;
  root.innerHTML = `<main class="auth-shell" lang="zh-CN"><section class="auth-card ${signup ? 'auth-register' : ''}">
    <a class="auth-side" href="./" aria-label="Chosen 1 首页">${authLion}</a>
    <form class="auth-form" id="auth-form" novalidate>
      <nav class="auth-tabs" aria-label="账号操作">
        <button type="button" class="nav-button ${signup ? '' : 'active'}" aria-pressed="${!signup}" data-action="auth-login">登录</button>
        <button type="button" class="nav-button ${signup ? 'active' : ''}" aria-pressed="${signup}" data-action="auth-signup">注册</button>
      </nav>
      <h1>${signup ? '创建账号' : '登录账号'}</h1>
      <label>用户名<input name="username" required autocomplete="username" autocapitalize="none" spellcheck="false"></label>
      ${authPassword('auth-password', 'password', '密码', signup ? 'new-password' : 'current-password')}
      ${signup ? authPassword('auth-confirm-password', 'confirmPassword', '再次输入密码', 'new-password') : ''}
      <div class="form-message" id="auth-message" role="alert">${safe(state.message)}</div>
      <button class="primary" type="submit">${signup ? '立即注册' : '立即登录'}</button>
    </form></section></main>`;
}

function loadingIndicator(label) {
  return `<span class="loading-spinner" aria-hidden="true"></span><span class="sr-only">${safe(label)}</span>`;
}

function renderRestoringSession() {
  const message = state.message;
  root.innerHTML = `${siteHeader()}<main class="site-main" lang="zh-CN"><section class="panel empty">
    <p role="status">${message ? '暂时无法连接，请重试。' : loadingIndicator('加载中…')}</p>
    ${message ? '<button class="plain" type="button" data-action="refresh">重试</button><button class="plain" type="button" data-action="logout">退出登录</button>' : ''}
  </section></main>`;
}

function fixtureLabel(fixture) {
  const selected = playerFor(state.picks[fixture.id]);
  const [home, away] = fixture.teams.map(teamFor);
  return `${home.name} vs ${away.name}${selected ? `, picked ${selected.name}` : ''}`;
}

function fixtureButton(fixture) {
  const [home, away] = fixture.teams.map(teamFor);
  const opened = state.editor === fixture.id;
  return `<button class="fixture ${opened ? 'current' : ''} ${state.picks[fixture.id] ? 'picked' : ''} ${previewedPick(fixture.id) ? 'pending-pick' : ''}" type="button" data-action="fixture" data-id="${fixture.id}" aria-expanded="${opened}" aria-label="${safe(fixtureLabel(fixture))}" aria-controls="${mobile.matches ? 'drawer' : 'editor'}-${fixture.id}">
    ${crest(home)}
    <span class="fixture-body"><strong>${safe(formatDate(fixture.kickoff))}</strong></span>
    ${crest(away)}
  </button>`;
}

function playerButtons(fixture) {
  const query = state.query.trim().toLocaleLowerCase();
  const selected = selectionFor(fixture.id);
  return fixture.teams.map(teamId => {
    const team = teamFor(teamId);
    const players = state.round.snapshot.players.filter(player => player.team === teamId && (!state.position || player.position === state.position) && `${player.name} ${player.fullName}`.toLocaleLowerCase().includes(query))
      .toSorted((a, b) => b.ownership - a.ownership || a.id - b.id);
    return `<section class="player-team"><h3>${safe(team.name)}</h3><div class="player-stack">${players.length ? players.map((player, index) => `<button type="button" class="player pos-${player.position} ${selected === player.id ? 'selected' : ''} ${state.picks[fixture.id] === player.id ? 'saved' : ''}" aria-pressed="${selected === player.id}" data-action="player" data-id="${player.id}">
      ${portrait(player, index < 4)}<span class="player-pos">${safe(positions[player.position] ?? '')}</span><strong title="${safe(player.fullName)}">${safe(player.name)}</strong><span class="player-meta"><span class="ownership">${formatOwnership.format(player.ownership)}%</span><span class="pick-state" aria-hidden="true"></span><span class="sr-only player-saved-label">已保存</span></span>
    </button>`).join('') : '<p class="muted empty-small">No players found</p>'}</div></section>`;
  }).join('');
}

function saveButtonState(fixture) {
  const stored = playerFor(state.picks[fixture.id]);
  const isDirty = selectionFor(fixture.id) !== (stored?.id ?? null);
  const savedElsewhere = state.round.receipt && !state.draftKnown;
  return { stored, disabled: !isDirty || state.busy || savedElsewhere,
    label: state.busy ? 'Saving…' : stored ? (isDirty ? 'Change' : 'Confirm') : 'Save' };
}

function editorFooter(fixture) {
  const { stored, disabled, label } = saveButtonState(fixture);
  return `<footer class="editor-footer">
      <div class="save-status" role="status"><span id="save-selection"${stored ? ` title="${safe(stored.fullName || stored.name)}"` : ''}>${stored ? `<span class="save-selection-label">Your pick：</span><bdi>${safe(stored.name)}</bdi>` : ''}</span><span id="save-message">${safe(state.message)}</span></div>
      ${stored ? '<button class="plain" type="button" data-action="remove">Clear</button>' : ''}
      <button id="save" type="button" class="primary" data-action="save" ${disabled ? 'disabled' : ''}>${label}</button>
    </footer>`;
}

function editor(fixture) {
  return `<section class="editor panel" id="editor-${fixture.id}" aria-label="Players">
    <div class="editor-tools"><input type="search" id="player-search" aria-label="Search players" placeholder="Search" value="${safe(state.query)}"><div class="position-filters" aria-label="Filter by position">${Object.entries(positions).map(([id,label]) => `<button type="button" class="player-pos pos-${id}" data-action="position" data-id="${id}" aria-pressed="${state.position === Number(id)}">${label}</button>`).join('')}</div></div>
    <div class="player-grid" id="player-list">${playerButtons(fixture)}</div>
    ${editorFooter(fixture)}
    ${state.round.receipt && !state.draftKnown ? '<div class="editor-alert"><button class="plain" type="button" data-action="replace">重新选整套阵容</button></div>' : ''}
  </section>`;
}

function renderPicks() {
  const fixtures = state.round.snapshot.fixtures;
  const active = fixtures.find(fixture => fixture.id === state.editor);
  const inline = mobile.matches;
  return `<div class="workspace">
    <aside class="fixture-list" aria-label="Fixtures">${fixtures.map(fixture => {
      if (!inline) return fixtureButton(fixture);
      const open = active?.id === fixture.id;
      return `<div class="fixture-row">${fixtureButton(fixture)}<div id="drawer-${fixture.id}" class="fixture-drawer ${open ? 'is-open' : ''}" aria-hidden="${!open}" ${open ? '' : 'inert'}><div class="drawer-body">${open ? editor(fixture) : ''}</div></div></div>`;
    }).join('')}</aside>
    ${!inline && active ? editor(active) : ''}
  </div>`;
}

function updateMobileDrawers() {
  for (const button of root.querySelectorAll('.fixture-row > .fixture')) {
    const fixtureId = Number(button.dataset.id);
    const drawer = button.nextElementSibling;
    const open = fixtureId === state.editor;
    if (open === drawer.classList.contains('is-open')) continue;
    if (open) {
      const fixture = state.round.snapshot.fixtures.find(item => item.id === fixtureId);
      drawer.firstElementChild.innerHTML = editor(fixture);
    } else {
      // Keep closing content visible for the transition without duplicate control IDs.
      for (const element of drawer.querySelectorAll('[id]')) element.removeAttribute('id');
    }
    drawer.classList.toggle('is-open', open);
    drawer.inert = !open;
    drawer.setAttribute('aria-hidden', String(!open));
    button.classList.toggle('current', open);
    button.setAttribute('aria-expanded', String(open));
  }
}

function updateDesktopEditor() {
  for (const button of root.querySelectorAll('.fixture-list > .fixture')) {
    const open = Number(button.dataset.id) === state.editor;
    button.classList.toggle('current', open);
    button.setAttribute('aria-expanded', String(open));
  }
  const fixture = state.round.snapshot.fixtures.find(item => item.id === state.editor);
  const previous = root.querySelector('.workspace > .editor');
  if (previous) previous.outerHTML = editor(fixture);
  else root.querySelector('.workspace').insertAdjacentHTML('beforeend', editor(fixture));
}

function renderTable() {
  const round = state.round;
  const showMedals = round.results?.matches.some(match => match.scored && !match.void);
  const members = warmLeagueLists.get(leagueId)?.data?.listing.members;
  if (!round.cutoffPassed && leagueId && round.id !== 'demo' && members?.length) {
    const scored = new Map((round.results?.totals ?? []).map(row => [row.memberId, row]));
    const rows = members.map(member => ({
      points: 0, exact: ['0', '1'], ...scored.get(member.id), memberId: member.id, name: member.name, isSelf: member.id === state.user?.id,
    })).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
    return `${round.results ? scoreStatus(round) : ''}${rankTable(rows, `GW${round.event} standings`, showMedals)}`;
  }
  if (!round.results?.totals.length) return resultWaiting(round);
  return `${scoreStatus(round)}${rankTable(round.results.totals, `GW${round.event} standings`, showMedals)}`;
}

const standingPlayerKey = row => `${state.round.id}:${row.slot ?? row.name}`;

function rankTable(rows, label, showMedals) {
  let rank = 0;
  let previous;
  return `<div class="panel table-wrap"><table class="league-table" aria-label="${label}">
    <thead><tr><th scope="col">Pos</th><th class="league-player" scope="col">Player</th><th scope="col">Pts</th></tr></thead>
    <tbody>${rows.map((row, index) => {
      const scoreKey = row.exact?.join('/') ?? String(row.points);
      if (scoreKey !== previous) rank = index + 1;
      previous = scoreKey;
      const name = `<bdi class="participant-name" title="${safe(row.name)}">${safe(row.name)}</bdi>`;
      const medal = showMedals && ['gold', 'silver', 'bronze'][rank - 1];
      const position = medal ? `<span class="standing-medal standing-medal-${medal}">${rank}</span>` : rank;
      const id = `standing-player-${index}`;
      const key = standingPlayerKey(row);
      const open = expandedStanding.has(key);
      const hasDetails = state.round.results && (!leagueId || state.round.id === 'demo' || row.slot !== undefined);
      const profile = row.memberId && !state.demo && state.round.id !== 'demo'
        ? `<a class="standing-profile participant-name" href="${row.isSelf ? '#profile' : `#profile/player/${safe(row.memberId)}`}">${name}</a>` : name;
      const toggle = hasDetails ? `<button type="button" class="standing-player" data-action="standing-player" data-key="${safe(key)}" aria-label="查看 ${safe(row.name)} 本轮得分" aria-expanded="${open}" aria-controls="${id}"></button>` : '';
      return `<tr class="${row.isSelf ? 'standing-self ' : ''}${hasDetails ? 'standing-expandable' : ''}"><td>${position}</td><th class="league-player" scope="row"><div class="standing-player-cell">${profile}${toggle}</div></th><td>${score(row.points)}</td></tr>${hasDetails ? standingDetails(row, id, open) : ''}`;
    }).join('')}</tbody></table></div>`;
}

function standingDetails(row, id, open) {
  return `<tr class="standing-detail${open ? ' is-open' : ''}" aria-hidden="${!open}"><td colspan="3">
    <div class="standing-drawer" id="${id}" ${open ? '' : 'inert'}><div><div class="standing-cards">${open ? renderPlayerCards(state.round.results, row) : ''}</div></div></div>
  </td></tr>`;
}

function fixturePoints(match, entry) {
  return match.void ? 0 : match.scored ? entry.points ?? (entry.earned + entry.bonus) : null;
}

function fixturePickClass(match, entry, count) {
  if (!match.void && match.scored && entry.choice?.barrierBroken) return 'broken-collision-pick';
  return match.void || (entry.choice?.count ?? count) > 1 ? 'collision-pick' : 'valid-pick';
}

function leagueFixtureScore(match, entry, count) {
  const status = fixturePickClass(match, entry, count);
  const points = status === 'collision-pick' ? 0 : fixturePoints(match, entry);
  return { status, points };
}

function resultSelf(result) {
  return result?.totals.find(row => row.isSelf) ?? (state.round.id === 'demo' ? result?.totals[0] : undefined);
}

function ownMatchEntry(match, self) {
  return self?.slot === undefined ? match.entries.find(entry => entry.name === self?.name) : match.entries[self.slot];
}

function renderPlayerCards(result, self) {
  const picks = result.matches.flatMap(match => {
    const entry = ownMatchEntry(match, self);
    if (entry?.player == null) return [];
    const player = playerFor(entry.player);
    const count = match.entries.filter(other => other.player === entry.player).length;
    const fixture = state.round.snapshot.fixtures.find(item => item.id === match.fixture);
    const teams = fixture ? fixture.teams.map(teamFor) : [];
    const slot = match.entries.indexOf(entry);
    return [{ player, teams, fixture: match.fixture, slot, ...leagueFixtureScore(match, entry, count) }];
  });
  if (!picks.length) return '<section class="panel empty"><p>No picks this gameweek</p></section>';
  return `<div class="personal-results">${picks.map((pick, index) => personalPickCard(pick, index < 5)).join('')}</div>`;
}

function personalPickCard({ player, teams: [home, away], fixture, slot, status, points, owner, foil }, eager) {
  const name = `<bdi class="personal-player-name">${safe(player?.name ?? '—')}</bdi>`;
  const total = `<span class="match-total"><strong><span class="sr-only">总分 </span>${points === null ? '—' : score(points)}</strong></span>`;
  const header = owner ? `<bdi class="personal-matchup">${safe(owner)}</bdi>`
    : `<span class="personal-matchup">${home && away ? `<span class="sr-only">${safe(home.name)} vs ${safe(away.name)}</span>${crest(home)}<span aria-hidden="true">vs</span>${crest(away)}` : ''}</span>`;
  const art = foil ? foilFace({ player, teams: [home, away], scoreLabel: score(points) }, 'hd') : portrait(player, eager, 'hd');
  return `<button type="button" class="personal-pick ${status}${foil ? ' rules-foil-pick' : ''}" data-action="result-score"
    data-result-fixture="${fixture}" data-slot="${slot}" ${owner ? 'data-rule-example' : ''} aria-haspopup="dialog"
    ${owner ? `aria-label="查看${safe(owner)} 的 ${safe(player.name)} 得分${foil ? '，闪卡' : ''}"` : ''}
    title="${safe(player?.fullName ?? player?.name)}">
    ${foil ? art : header + art + name + total}
  </button>`;
}

function renderRulesExample() {
  const cards = exampleMatch.entries.map((entry, slot) => personalPickCard({
    player: examplePlayers.find(player => player.id === entry.player), teams: exampleTeams,
    fixture: exampleMatch.fixture, slot, owner: entry.name, foil: entry.foilQualified,
    ...leagueFixtureScore(exampleMatch, entry, entry.choice.count),
  }, false));
  const haaland = exampleMatch.shares.find(share => share.player === examplePlayers[0].id);
  return `<section class="panel rules-practice">
    <h2>示例</h2>
    <div class="personal-results">${cards.join('')}</div>
    <div class="rules-example">
      <p class="rule-equation-title">哈兰德撞选分计算：</p>
      <div class="rule-equation">${ruleFraction('选择哈兰德的人数：'+haaland.count, '本场独选玩家人数：'+haaland.divisor)}
        <span>× 哈兰德实际分数：${haaland.points / 4} = ${score(haaland.awarded)}</span>
      </div>
    </div>
  </section>`;
}

function renderLeagueRanking(match, result) {
  if (match.void) return '<p class="muted league-empty">Postponed</p>';
  const self = resultSelf(result);
  const submissionRanks = new Map(result.totals.map(row => [row.slot, row.submissionRank]));
  const hasBarrierBreak = match.entries.some(entry => entry.choice?.barrierBroken);
  const counts = new Map();
  for (const entry of match.entries) {
    if (entry.player != null) counts.set(entry.player, (counts.get(entry.player) ?? 0) + 1);
  }
  const rows = match.entries.flatMap((entry, slot) => entry.player == null ? [] : [{
    entry, slot, player: playerFor(entry.player), ...leagueFixtureScore(match, entry, counts.get(entry.player)),
  }]).sort((a, b) => {
    if (hasBarrierBreak) {
      const difference = b.points - a.points;
      if (difference) return difference;
    }
    const aUnique = a.status === 'valid-pick';
    const bUnique = b.status === 'valid-pick';
    if (aUnique !== bUnique) return aUnique ? -1 : 1;
    const order = !aUnique
      ? (a.player?.name ?? '').localeCompare(b.player?.name ?? '') || a.entry.player - b.entry.player
      : score(a.points) === score(b.points) ? 0 : b.points - a.points;
    return order || (submissionRanks.get(a.slot) ?? Number.MAX_SAFE_INTEGER) - (submissionRanks.get(b.slot) ?? Number.MAX_SAFE_INTEGER)
      || a.entry.name.localeCompare(b.entry.name);
  });
  if (!rows.length) return '<p class="muted league-empty">No picks</p>';
  return `<table class="result-ranking">
    <thead><tr><th scope="col">Pos</th><th scope="col">Player</th><th scope="col">Pick</th><th scope="col">Pts</th></tr></thead>
    <tbody>${rows.map(({ entry, slot, player, points, status }, index) => {
      const mine = self?.slot === undefined ? entry.name === self?.name : slot === self.slot;
      return `<tr class="${status}" data-score-row><td>${index + 1}</td>
        <th scope="row"><span class="result-participant"><bdi title="${safe(entry.name)}">${safe(entry.name)}</bdi>${mine ? '<span class="result-me">我</span>' : ''}</span></th>
        <td><button type="button" class="result-footballer" data-action="result-score" data-slot="${slot}"
          aria-haspopup="dialog" aria-label="查看 ${safe(entry.name)} 的 ${safe(player?.name ?? '球员')} 得分">
          ${portrait(player)}<span title="${safe(player?.fullName ?? player?.name)}">${safe(player?.name ?? '—')}</span>
        </button></td>
        <td class="league-result-score">${points === null ? '—' : score(points)}</td></tr>`;
    }).join('')}</tbody>
  </table>`;
}

const resultFixtureKey = fixture => roundCacheKey(`${state.round.id}/${fixture}`);

function resultScoreTrigger(fixture, slot) {
  const match = `[data-result-fixture="${fixture}"]`;
  const trigger = `button[data-action="result-score"][data-slot="${slot}"]`;
  return root.querySelector(`${trigger}${match}, ${match} ${trigger}`);
}

function updateScoreDetail() {
  if (!openScoreDetail) return;
  const { dialog, scope, fixture, slot, tab, mode, example } = openScoreDetail;
  const sameRound = state.round && roundCacheKey(state.round.id) === scope;
  const match = example ? (rulesView() ? exampleMatch : null)
    : sameRound && state.round.results?.matches.find(item => item.fixture === fixture);
  const entry = match?.entries[slot];
  if ((!example && (state.tab !== tab || (tab === 'results' && resultMode !== mode))) || !entry || entry.player == null) {
    dialog.close();
    return;
  }
  const findPlayer = example ? id => examplePlayers.find(player => player.id === id) : playerFor;
  const player = findPlayer(entry.player);
  const samePick = match.entries.filter(item => item.player === entry.player);
  const count = samePick.length;
  const { status, points } = leagueFixtureScore(match, entry, count);
  const valid = status === 'valid-pick';
  const collided = !match.void && !valid;
  const barrierBroken = status === 'broken-collision-pick';
  const credited = match.scored && (valid || barrierBroken);
  const otherSelectors = collided ? samePick.filter(item => item !== entry)
    .map(item => `<bdi>${safe(item.name)}</bdi>`).join('、') : '';
  const playerPoints = match.scored && !match.void ? score(entry.choice?.points ?? entry.earned ?? 0) : '—';
  const demoFoilStatus = (example || state.round.demoCases) && entry.foilQualified ? ' <small>达到闪卡门槛</small>' : '';
  const legacyMaximum = !example && roundOrder(state.round.id) < roundOrder(proportionalScoringStart) && points === fixturePointLimit * 4;
  const ownBoost = match.scored && entry.choice?.boosted;
  const appearance = ownBoost ? '<small class="score-detail-sub">替补登场</small>'
    : example && player?.didNotPlay ? '<small class="score-detail-sub">未登场</small>' : '';
  const shares = valid && match.scored ? match.shares ?? [] : [];
  const fullShares = shares.some(share => share.awarded !== undefined);
  const shareTotal = fullShares && (shares.length > 1 || entry.bonusCapped)
    ? `<li><bdi>撞选分合计${entry.bonusCapped ? `（封顶${collisionBonusLimit}分）` : ''}</bdi><span>${entry.bonusCapped
      ? `${score(shares.reduce((sum, share) => sum + share.awarded, 0))} → ` : ''}<b class="score-detail-value score-credited">${score(entry.bonus)}</b></span></li>`
    : '';
  const sharedPoints = shares.length
    ? `<div class="score-detail-shares"><dt>撞选得分</dt><dd><ul>${shares.map(share =>
        `<li><bdi>${safe(findPlayer(share.player)?.name ?? '—')}</bdi><span>${share.awarded === undefined
          ? `${share.boosted ? `(${formatScore.format(share.base)} × 1.5)` : score(share.points)} ÷ ${share.divisor} = `
          : share.divisor ? `${share.count} ÷ ${share.divisor} × ${share.boosted ? `(${formatScore.format(share.base)} × 1.5)` : score(share.points)} = `
            : share.boosted ? `${formatScore.format(share.base)} × 1.5 = ` : ''
        }<b class="score-detail-value${shareTotal ? '' : ' score-credited'}">${score(share.awarded ?? share.points / share.divisor)}</b></span></li>`
      ).join('')}${shareTotal}</ul></dd></div>`
    : `<div><dt>撞选得分</dt><dd class="score-detail-value${credited ? ' score-credited' : ''}">${points === null ? '—' : score(entry.bonus ?? 0)}</dd></div>`;
  const collisionDetail = barrierBroken
    ? `<div class="score-collision-detail"><dt>打破撞选分结界</dt><dd><span class="score-detail-formula">${score(entry.choice.points)} ÷ ${entry.choice.count} = </span><b class="score-detail-value score-credited">${score(entry.earned)}</b></dd>
      ${otherSelectors ? `<dd class="muted">同选玩家 ${otherSelectors}</dd>` : ''}</div>`
    : `<div class="score-collision-detail"><dt>${match.scored ? '撞选球员，无得分' : '撞选球员，待结算'}</dt>
      ${otherSelectors ? `<dd class="muted">同选玩家 ${otherSelectors}</dd>` : ''}</div>`;
  const title = player?.fullName?.trim() || player?.name || '球员得分';
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('.score-detail-owner').textContent = entry.name;
  dialog.dataset.pickStatus = status;
  dialog.querySelector('dl').innerHTML = `
    <div><dt>球员得分${appearance}</dt><dd>${ownBoost ? `<span class="score-detail-formula">${formatScore.format(entry.choice.base)} × 1.5 = </span>` : ''}<b class="score-detail-value${valid && credited ? ' score-credited' : ''}">${playerPoints}</b></dd></div>
    ${collided ? collisionDetail : match.void ? '<p class="score-detail-notice muted">比赛延期</p>' : sharedPoints}
    <div class="score-detail-total"><dt>总分${entry.capped ? ' <small>上限 20</small>' : ''}${demoFoilStatus}</dt><dd class="score-detail-value${entry.foilQualified || legacyMaximum ? ' score-maximum' : credited ? ' score-credited' : ''}">${points === null ? '—' : score(points)}</dd></div>`;
}

function showScoreDetail(button) {
  if (openScoreDetail) return;
  const fixture = Number(button.closest('[data-result-fixture]')?.dataset.resultFixture);
  const slot = Number(button.dataset.slot);
  const example = button.hasAttribute('data-rule-example');
  const dialog = document.createElement('dialog');
  dialog.className = 'panel admin-dialog score-detail';
  dialog.setAttribute('aria-labelledby', 'score-detail-name');
  dialog.innerHTML = `<header class="score-detail-head"><div><h2 id="score-detail-name"></h2><p class="score-detail-owner muted"></p></div>
    <form method="dialog"><button type="submit" class="plain" aria-label="关闭" autofocus>×</button></form></header><dl></dl>`;
  const scope = example ? null : roundCacheKey(state.round.id);
  openScoreDetail = { dialog, scope, fixture, slot, tab: state.tab, mode: resultMode, example };
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    openScoreDetail = null;
    dialog.remove();
    if (example && rulesView()) {
      root.querySelector(`[data-rule-example][data-slot="${slot}"]`)?.focus({ preventScroll: true });
    } else if (state.round && roundCacheKey(state.round.id) === scope) {
      resultScoreTrigger(fixture, slot)?.focus({ preventScroll: true });
    }
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  updateScoreDetail();
}

function renderLeagueResult(result) {
  return `<div class="match-results">${result.matches.map(match => {
    const fixture = state.round.snapshot.fixtures.find(item => item.id === match.fixture);
    if (!fixture) return '';
    const [home, away] = fixture.teams.map(teamFor);
    const open = expandedResults.has(resultFixtureKey(match.fixture));
    const example = state.round.id === 'demo' ? state.round.demoCases?.[match.fixture] : null;
    return `<details class="panel result-fixture" data-result-fixture="${match.fixture}" ${open ? 'open' : ''}>
      <summary class="result-summary">
        <span class="result-team">${crest(home)}<span>${safe(home.name)}</span></span>
        <span class="muted">vs</span>
        <span class="result-team">${crest(away)}<span>${safe(away.name)}</span></span>
        ${example ? `<span class="demo-case-title">${safe(example.title)}</span>` : ''}
      </summary>
      ${example ? `<p class="demo-case-note muted">${safe(example.note)}</p>` : ''}
      <div class="result-rankings">${open ? renderLeagueRanking(match, result) : ''}</div>
    </details>`;
  }).join('')}</div>`;
}

function scoreStatus(round) {
  const result = round.results;
  if (!result || state.demo) return '';
  const status = round.final ? 'Final' : result.matches.some(match => match.status === 'live') ? 'Live'
    : result.matches.some(match => match.scored && !match.void) ? 'Provisional' : 'Awaiting scores';
  const time = result.fplUpdatedAt ? ` · FPL ${safe(formatDate(result.fplUpdatedAt))}` : '';
  return `<p class="standing-status muted">${status}${time}</p>`;
}

function resultWaiting(round, allowRefresh = false) {
  const reveal = round.revealAt ?? round.deadline;
  const waiting = clock() < reveal;
  const empty = round.final || round.results?.totals.length === 0;
  const message = round.privateResult ? 'This gameweek was limited to its test group'
    : empty ? 'No submissions' : waiting ? `Picks reveal ${formatDate(reveal)}` : 'Revealing picks';
  const revealing = allowRefresh && !waiting && !empty && !round.privateResult;
  return `<section class="panel empty">${revealing ? `<div class="result-loading" role="status">${loadingIndicator(message)}</div>` : `<p>${safe(message)}</p>`}
    ${revealing ? '<button class="plain" type="button" data-action="refresh">Refresh</button>' : ''}</section>`;
}

function renderMatchday() {
  const result = state.round.results;
  const self = resultSelf(result);
  const personalAvailable = canPick || Boolean(self);
  const personal = personalAvailable && resultMode === 'personal';
  const toggle = personalAvailable ? `<div class="result-modes" role="group" aria-label="Result view">
    <button type="button" class="nav-button${personal ? ' active' : ''}" data-action="result-personal" aria-pressed="${personal}">Personal</button>
    <button type="button" class="nav-button${personal ? '' : ' active'}" data-action="result-league" aria-pressed="${!personal}">League</button>
  </div>` : '';
  const body = !result?.totals.length ? resultWaiting(state.round, true)
    : personal ? renderPlayerCards(result, self) : renderLeagueResult(result);
  return `<div class="result-toolbar">${toggle}${state.round.demoCases ? '<p class="muted">GW17 计分测试</p>' : scoreStatus(state.round)}</div>${body}`;
}

function roundPicker(round) {
  const weekly = state.rounds.filter(round => !round.demo).toSorted((a, b) => a.deadline - b.deadline);
  const rounds = [...weekly, ...state.rounds.filter(round => round.demo)];
  const index = rounds.findIndex(item => item.id === round.id);
  const arrow = (id, direction, label) => `<button class="round-arrow round-arrow-${direction}" type="button" data-action="round-step" data-id="${safe(id || '')}" aria-label="${label}" ${!id || state.busy ? 'disabled' : ''}></button>`;
  return `<div class="round-navigation" role="group" aria-label="Gameweek">
    ${arrow(rounds[index - 1]?.id, 'previous', 'Previous gameweek')}
    <strong class="round-label" tabindex="-1">Gameweek ${round.event}${round.id === 'demo' ? ' Demo' : ''}</strong>
    ${arrow(index >= 0 && rounds[index + 1]?.id, 'next', 'Next gameweek')}</div>`;
}

function gameTab(tab, label, unavailable = false) {
  const active = state.tab === tab;
  return `<button class="nav-button${active ? ' active' : ''}" type="button" data-action="${tab}" aria-pressed="${active}" ${pendingRound || unavailable ? 'disabled' : ''}>${label}</button>`;
}

function renderPickProgress(round) {
  const fixtures = round.snapshot.fixtures;
  const savedCount = round.receipt?.pick_count;
  const selected = !state.draftKnown && Number.isInteger(savedCount)
    ? savedCount
    : fixtures.filter(fixture => state.picks[fixture.id] != null).length;
  return `<div class="pick-progress">
    <span class="deadline">Deadline ${safe(formatDate(round.deadline))}</span>
    <strong class="select-count">${selected}/${fixtures.length}</strong>
    <progress aria-label="已保存的选人进度" value="${selected}" max="${fixtures.length || 1}"></progress>
  </div>`;
}

function render() {
  foilExport = null;
  if (rulesView()) {
    root.innerHTML = `${siteHeader()}<main class="site-main rules-main" lang="zh-CN">
      <h1 id="rules-heading" tabindex="-1">游戏规则</h1>
      <div class="panel rules-panel">${ruleSections(publishedRules.text, safe)}</div>
      ${renderRulesExample()}
    </main>`;
    return;
  }
  if (!state.user) return state.token ? renderRestoringSession() : renderAuth();
  if (profileView() && !state.demo) return renderProfile();
  if (adminView && !state.demo) return renderAdmin();
  const round = pendingRound ?? state.round;
  const cutoffPassed = pendingRound ? round.deadline <= clock() : round?.cutoffPassed;
  root.innerHTML = `${siteHeader()}
  <main class="site-main game-main">${round ? `<h1 class="sr-only">GW${round.event}</h1>
  <div class="gameweek-layout">
    ${leagueControls(round)}
    <nav class="game-tabs" aria-label="Game views">${gameTab('picks', 'Pick', !canPick || cutoffPassed)}${gameTab('results', 'Result')}${gameTab('standing', 'Standing')}</nav>
    ${roundPicker(round)}
    ${!pendingRound && state.tab === 'picks' ? renderPickProgress(round) : ''}
    <div class="gameweek-content">${pendingRound ? `<section class="panel empty" role="status">${loadingIndicator(`Loading GW${round.event}…`)}</section>` : state.tab === 'picks' ? renderPicks() : state.tab === 'standing' ? `<div id="standing-content">${renderTable()}</div>` : `<div id="result-content">${renderMatchday()}</div>`}</div>
  </div>` : `${leagueControls(round)}${leaguesEnabled && !leagueId ? '' : '<section class="panel empty"><p>Fixtures pending</p><button class="plain" type="button" data-action="refresh">Refresh</button></section>'}`}</main>`;
}

const pickEditKey = (round, fixture) => `${draftKey(state.user.id, round)}:pending:${fixture}`;

function storePickEdit(round, fixture, player) {
  const key = pickEditKey(round, fixture);
  try {
    if (player === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(player));
  } catch { /* Edits are still available while this page stays open. */ }
}

function clearPickEdits(round) {
  for (const fixture of round.snapshot.fixtures) storePickEdit(round, fixture.id);
}

function restorePickEdits(round, picks, draftKnown) {
  if (round.cutoffPassed) {
    clearPickEdits(round);
    return {};
  }
  const teams = new Map(round.snapshot.players.map(player => [player.id, player.team]));
  const edits = {};
  try {
    for (const fixture of round.snapshot.fixtures) {
      const stored = localStorage.getItem(pickEditKey(round, fixture.id));
      if (stored === null) continue;
      let edit;
      try { edit = JSON.parse(stored); } catch { continue; }
      const player = edit?.player ?? edit;
      const saved = picks[fixture.id];
      const canRestore = edit?.player === undefined ? saved == null : draftKnown && edit.previous === saved;
      if (canRestore && fixture.teams.includes(teams.get(player))) {
        edits[fixture.id] = edit;
      } else {
        storePickEdit(round, fixture.id);
      }
    }
  } catch { /* Use the edits already read if browser storage becomes unavailable. */ }
  return edits;
}

const pendingPick = fixture => Object.hasOwn(state.pickEdits, fixture);
const pendingNewPick = fixture => state.picks[fixture] == null && pendingPick(fixture);
const selectionFor = fixture => {
  const edit = state.pickEdits[fixture];
  return pendingPick(fixture) ? edit?.player ?? edit : state.picks[fixture] ?? null;
};
const previewedPick = fixture => pendingNewPick(fixture) || state.pickEdits[fixture]?.player !== undefined;

function discardPickChange() {
  if (!pendingPick(state.editor) || previewedPick(state.editor)) return false;
  delete state.pickEdits[state.editor];
  clearTimeout(prepareTimer);
  state.message = '';
  return true;
}

function editSelection(player) {
  const fixture = state.editor;
  if (player === (state.picks[fixture] ?? null)) delete state.pickEdits[fixture];
  else state.pickEdits[fixture] = player;
  storePickEdit(state.round, fixture, pendingNewPick(fixture) ? player : undefined);
  updateSelection();
}

function syncPickHighlights() {
  for (const button of root.querySelectorAll('.player')) {
    const player = Number(button.dataset.id);
    const selected = player === selectionFor(state.editor);
    button.classList.toggle('selected', selected);
    button.classList.toggle('saved', player === state.picks[state.editor]);
    button.setAttribute('aria-pressed', String(selected));
  }
  for (const button of root.querySelectorAll('.fixture')) {
    button.classList.toggle('pending-pick', previewedPick(Number(button.dataset.id)));
  }
}

function updateSelection() {
  syncPickHighlights();
  document.querySelector('#save-message').textContent = '';
  const button = document.querySelector('#save');
  const fixture = state.round.snapshot.fixtures.find(item => item.id === state.editor);
  const { disabled, label } = saveButtonState(fixture);
  button.disabled = disabled;
  button.textContent = label;
  clearTimeout(prepareTimer);
  if (!button.disabled) {
    prepareTimer = setTimeout(() => {
      if (button.isConnected && !button.disabled) prepareSubmission(editedPicks()).catch(() => {});
    }, 100);
  }
}

function editedPicks() {
  const next = { ...state.picks };
  const player = selectionFor(state.editor);
  if (player === null) delete next[state.editor];
  else next[state.editor] = player;
  return next;
}

function prepareSubmission(picks) {
  const { round, user, privateKey } = state;
  const key = JSON.stringify([round.id, round.leagueId, round.deadline, round.releaseRound, user.id, picks]);
  if (preparedSubmission?.key === key) return preparedSubmission.promise;
  const promise = Promise.all([sealPicks(picks, round, user.id), protectDraft(picks, privateKey, keyFor())])
    .then(([ciphertext, privateDraft]) => ({ ciphertext, privateDraft }))
    .catch(error => {
      if (preparedSubmission?.promise === promise) preparedSubmission = null;
      throw error;
    });
  preparedSubmission = { key, promise };
  return promise;
}

async function submitWithReceipt(path, submission) {
  try {
    return await api(path, 'PUT', submission, 8_000);
  } catch (error) {
    if (!error.retryable && !(error.status >= 500) && error.status !== 409) throw error;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(submission.ciphertext));
    const expected = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const saved = await api(path, 'GET', undefined, 3_000).catch(() => null);
    if (saved?.receipt === expected) return saved;
    if (error.status === 409) throw error;
    throw new Error('Save not confirmed. Try again.');
  }
}

async function save(next, fixtureId) {
  if (state.busy || pendingRound || !canPick || state.round.cutoffPassed) return;
  const round = state.round;
  const token = state.token;
  if (round.deadline <= clock()) {
    const status = root.querySelector('#save-message');
    if (status) status.textContent = '本轮选人已截止。';
    return;
  }
  const fixture = round.snapshot.fixtures.find(item => item.id === fixtureId);
  if (!fixture) return;
  state.busy = true;
  clearTimeout(prepareTimer);
  state.message = '';
  const pickCount = round.snapshot.fixtures.filter(item => next[item.id] != null).length;
  const previousReceipt = round.receipt?.receipt ?? null;
  const path = leaguePath(`rounds/${round.id}/submission`);
  const draftKey = keyFor();
  const cacheKey = roundCacheKey(round.id);
  warmRounds.delete(cacheKey);
  const roundControls = root.querySelectorAll(':is(.round-navigation, .league-actions) :is(select, button):enabled');
  for (const control of roundControls) control.disabled = true;
  const updateFooter = () => {
    const fixture = round.snapshot.fixtures.find(item => item.id === state.editor);
    const footer = root.querySelector('#save')?.closest('.editor-footer');
    if (fixture && footer) footer.outerHTML = editorFooter(fixture);
  };
  updateFooter();
  try {
    const sealed = await prepareSubmission(next);
    const receipt = await submitWithReceipt(path, { ...sealed, pickCount, previousReceipt });
    try { localStorage.removeItem(draftKey); } catch { /* The encrypted copy is already saved. */ }
    if (state.token !== token || state.round?.id !== round.id) return;
    state.picks = next;
    delete state.pickEdits[fixtureId];
    storePickEdit(round, fixtureId);
    state.round.receipt = { ...receipt, private_draft: sealed.privateDraft };
    const receivedAt = Date.now();
    state.round.now = receivedAt + state.timeOffset;
    warmRounds.set(cacheKey, { value: { round: state.round, receivedAt } });
    rememberPickSnapshot({ round: state.round, receivedAt });
    state.draftKnown = true;
    state.message = '';
  } catch (error) {
    if (state.token === token && state.round?.id === round.id) {
      state.message = error.message;
    }
  } finally {
    state.busy = false;
    for (const control of roundControls) control.disabled = false;
    if (state.token === token && state.round?.id === round.id) {
      updateFooter();
      const progress = root.querySelector('.pick-progress');
      if (progress) progress.outerHTML = renderPickProgress(round);
      const button = root.querySelector(`.fixture[data-id="${fixtureId}"]`);
      if (button) {
        button.classList.toggle('picked', Boolean(state.picks[fixtureId]));
        button.setAttribute('aria-label', fixtureLabel(fixture));
      }
      syncPickHighlights();
      prefetchRoundNeighbors(round.id);
      prefetchOtherLeague().catch(() => {});
    } else {
      render();
    }
  }
}

root.addEventListener('error', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement)) return;
  if (image.dataset.standardSrc) {
    image.src = image.dataset.standardSrc;
    delete image.dataset.standardSrc;
  } else if (image.hasAttribute('data-portrait') && !image.dataset.fallback && image.getAttribute('src') !== anonymousPhoto) {
    image.dataset.fallback = 'true';
    image.src = anonymousPhoto;
  } else {
    image.hidden = true;
  }
}, true);

root.addEventListener('transitionend', event => {
  const drawer = event.target;
  if (event.propertyName === 'grid-template-rows' && drawer.matches('.fixture-drawer:not(.is-open)')) {
    drawer.firstElementChild.replaceChildren();
  }
});

async function changeLeague(control, method, suffix = '', body) {
  const section = control.closest('[data-admin-league]');
  const message = section.querySelector('[data-league-error]');
  control.disabled = true;
  message.textContent = '';
  try {
    await api(`admin/leagues/${section.dataset.adminLeague}${suffix}`, method, body, 8_000);
    warmLeagueLists.clear();
    warmRounds.clear();
    state.round = null;
    await refreshAdmin();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    control.disabled = false;
  }
}

root.addEventListener('submit', async event => {
  if (event.target.id === 'admin-password-form') {
    event.preventDefault();
    const form = event.target;
    const dialog = form.closest('dialog');
    const message = form.querySelector('#admin-password-error');
    const { password, confirmPassword } = form.elements;
    if (!dialog.open || !state.user?.admin || state.busy || !form.reportValidity()) return;
    if (password.value !== confirmPassword.value) {
      message.textContent = '两次输入的密码不一致。';
      confirmPassword.focus();
      return;
    }
    const target = adminUsers?.find(user => user.id === dialog.dataset.id);
    if (!target) return;
    const submit = form.querySelector('[type="submit"]');
    state.busy = true;
    submit.disabled = true;
    password.readOnly = confirmPassword.readOnly = true;
    message.textContent = '';
    try {
      const credentialContext = newCredentialContext();
      const { credential } = await credentials(credentialContext, password.value);
      await api(`admin/users/${target.id}/password`, 'PUT', { credential, credentialContext }, 10_000);
      form.reset();
      dialog.close();
      if (target.id === state.user?.id) {
        clearSession();
        state.message = '密码已重置。请用新密码登录。';
        render();
      } else {
        root.querySelector('#admin-password-notice').textContent = `已重置「${target.name}」的密码。`;
      }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      state.busy = false;
      submit.disabled = false;
      password.readOnly = confirmPassword.readOnly = false;
    }
    return;
  }
  if (event.target.dataset.leagueForm) {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    const { name, code, capacity, username } = Object.fromEntries(new FormData(form));
    if (form.dataset.leagueForm === 'edit') {
      await changeLeague(submit, 'PUT', '', { name, code, capacity: capacity ? Number(capacity) : null });
    } else {
      await changeLeague(submit, 'POST', '/members', { username });
    }
    return;
  }
  if (event.target.id === 'password-form') {
    event.preventDefault();
    await submitPasswordChange(event.target);
    return;
  }
  if (event.target.id === 'rename-form') {
    event.preventDefault();
    const form = event.target;
    const dialog = form.closest('dialog');
    const field = form.elements.username;
    const message = form.querySelector('#rename-error');
    const name = normalizeUsername(field.value);
    if (!dialog.open || state.busy) return;
    message.textContent = '';
    if (!validUsername(name)) {
      message.textContent = '请填写 1–24 个可见字符作为用户名。';
      field.focus();
      return;
    }
    const token = state.token;
    const submit = form.querySelector('[type="submit"]');
    state.busy = true;
    submit.disabled = true;
    field.readOnly = true;
    try {
      const changed = await api('account/username', 'PUT', {
        username: name, previousName: form.dataset.previousName,
      }, 8_000);
      if (token !== state.token) return;
      state.user.name = changed.name;
      leagueListingRequest++;
      warmLeagueLists.clear();
      dialog.close();
      state.busy = false;
      render();
      root.querySelector('.rename-account')?.focus({ preventScroll: true });
    } catch (error) {
      message.textContent = error.message;
    } finally {
      state.busy = false;
      submit.disabled = false;
      field.readOnly = false;
    }
    return;
  }
  if (event.target.id === 'league-join-form') {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector('[type="submit"]');
    const message = form.querySelector('#league-error');
    if (submit.disabled) return;
    const field = form.elements.code;
    const code = field.value;
    submit.disabled = true;
    message.textContent = '';
    try {
      if (!leagueInvite) {
        leagueInvite = await api('leagues/preview', 'POST', { code }, 8_000);
        if (!form.isConnected) return;
        field.readOnly = true;
        form.querySelector('#league-preview').textContent = leagueInvite.joined
          ? `打开 ${leagueInvite.name}？` : `确认加入 ${leagueInvite.name}？加入后需要在这个联赛中选一套新的球员，每一个联赛之间的选择相互独立保存`;
        submit.textContent = leagueInvite.joined ? '打开联赛' : '确认加入';
      } else {
        const alreadyJoined = leagueInvite.joined;
        const joined = leagueInvite.joined ? leagueInvite
          : await api('leagues/join', 'POST', { code, leagueId: leagueInvite.id }, 8_000);
        if (!form.isConnected) return;
        form.closest('dialog').close();
        const newlyAvailable = !alreadyJoined || !leagues.find(league => league.id === joined.id)?.joined;
        if (await switchLeague(joined.id, newlyAvailable) && !alreadyJoined) {
          const notice = document.createElement('p');
          notice.className = 'league-notice';
          notice.setAttribute('role', 'status');
          notice.textContent = `已加入 ${joined.name}`;
          root.querySelector('main')?.prepend(notice);
          setTimeout(() => notice.remove(), 4_000);
        }
      }
    } catch (error) {
      message.textContent = error.message;
      leagueInvite = null;
      field.readOnly = false;
      form.querySelector('#league-preview').textContent = '';
      submit.textContent = '继续';
    } finally {
      submit.disabled = false;
    }
    return;
  }
  if (event.target.id === 'league-create-form') {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    const { name, capacity } = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    try {
      const league = await api('admin/leagues', 'POST', { name, capacity: capacity ? Number(capacity) : null }, 8_000);
      adminLeagueMessage = `${league.name} · ${league.code}`;
      form.reset();
      if (adminLeagueDirectory.open) loadAdminLeagues();
    } catch (error) {
      adminLeagueMessage = error.message;
    } finally {
      form.querySelector('#admin-league-message').textContent = adminLeagueMessage;
      submit.disabled = false;
    }
    return;
  }
  if (event.target.id === 'rules-form') {
    event.preventDefault();
    await saveRulesEditor();
    return;
  }
  if (event.target.id !== 'auth-form') return;
  event.preventDefault();
  const form = event.target;
  const submit = form.querySelector('[type="submit"]');
  const message = form.querySelector('#auth-message');
  const { username, password, confirmPassword } = Object.fromEntries(new FormData(form));
  const name = normalizeUsername(username);
  message.textContent = '';
  let invalidField;
  if (!validUsername(name)) {
    message.textContent = '请填写 1–24 个可见字符作为账号。';
    invalidField = form.elements.username;
  } else if (!password) {
    message.textContent = '请输入密码。';
    invalidField = form.elements.password;
  } else if (state.signup && password !== confirmPassword) {
    message.textContent = confirmPassword ? '两次输入的密码不一致。' : '请再次输入密码。';
    invalidField = form.elements.confirmPassword;
  }
  if (invalidField) {
    invalidField.focus();
    return;
  }
  if (!globalThis.crypto?.subtle) {
    message.textContent = '请用 Safari、Chrome 或 Edge 打开网页后重试。';
    return;
  }
  submit.disabled = true;
  const actionLabel = submit.textContent;
  submit.textContent = state.signup ? '正在创建账号…' : '正在登录…';
  try {
    const credentialContext = state.signup ? newCredentialContext() : undefined;
    let keys = await credentials(credentialContext ?? name, password);
    const fields = { username: name, credential: keys.credential, credentialContext, supportsWrappedKey: true, supportsCredentialContext: true };
    let signed;
    try { signed = await api(state.signup ? 'signup' : 'login', 'POST', fields); }
    catch (error) {
      if (state.signup) throw error;
      if (error.status === 412 && typeof error.credentialContext === 'string') {
        keys = await credentials(error.credentialContext, password);
        signed = await api('login', 'POST', { ...fields, credential: keys.credential, credentialContext: error.credentialContext,
          ...(error.legacy === true ? { legacyPassword: password } : {}) });
      } else if (error.status === 428) {
        signed = await api('login', 'POST', { ...fields, legacyPassword: password });
      } else throw error;
    }
    const session = { token: signed.token, privateKey: signed.wrappedDraftKey
      ? await unwrapDraftKey(signed.wrappedDraftKey, keys.privateKey, signed.user.id) : keys.privateKey };
    rememberSession(session);
    Object.assign(state, session);
    state.signup = false;
    state.user = signed.user;
    if (signed.upgradeCredentialContext) {
      stabilizeCredentialContext(signed.user, session.token, password, keys.credential, session.privateKey).catch(() => {});
    }
    await enter().catch(error => showError(error.status === 401 ? error : new Error('已登录，暂时无法加载赛程。请刷新重试。')));
  } catch (error) {
    submit.disabled = false;
    submit.textContent = actionLabel;
    if (message) message.textContent = error.message;
  }
});

root.addEventListener('input', event => {
  if (event.target.id === 'rules-text' && rulesEditor.draft && !rulesEditor.saving) {
    rulesEditor.draft.text = event.target.value;
    rulesEditor.notice = '';
    root.querySelector('.rules-editor-actions [role="status"]').textContent = '';
    return;
  }
  if (event.target.id !== 'player-search') return;
  state.query = event.target.value;
  const fixture = state.round.snapshot.fixtures.find(item => item.id === state.editor);
  document.querySelector('#player-list').innerHTML = playerButtons(fixture);
});

root.addEventListener('toggle', event => {
  const details = event.target;
  if (!details.isConnected) return;
  if (details.dataset.resultFixture) {
    const fixture = Number(details.dataset.resultFixture);
    const key = resultFixtureKey(fixture);
    if (expandedResults.has(key) === details.open) return;
    const content = details.querySelector('.result-rankings');
    if (details.open) {
      const result = state.round.results;
      expandedResults.add(key);
      content.innerHTML = renderLeagueRanking(result.matches.find(match => match.fixture === fixture), result);
    } else {
      expandedResults.delete(key);
      content.replaceChildren();
    }
    return;
  }
  if (details.id === 'admin-leagues') {
    if (details.open === adminLeagueDirectory.open) return;
    adminLeagueDirectory.open = details.open;
    if (details.open) loadAdminLeagues();
    return;
  }
  if (details.dataset.adminLeague) {
    const id = Number(details.dataset.adminLeague);
    if (details.open) adminLeagueDirectory.expanded.add(id);
    else adminLeagueDirectory.expanded.delete(id);
    return;
  }
  if (details.id !== 'admin-rules' || details.open === rulesEditor.open) return;
  rulesEditor.open = details.open;
  if (details.open && !rulesEditor.draft && !rulesEditor.error) loadRulesEditor();
}, true);

async function chooseRound(id) {
  followGameweek = state.tab !== 'results' && id === defaultRound()?.id;
  if (pendingRound && id === state.round?.id) {
    roundRequest++;
    pendingRound = null;
  }
  if (id === state.round?.id) {
    render();
  } else {
    await openRound(id, true).catch(showError);
  }
}

root.addEventListener('change', async event => {
  const select = event.target;
  if (select.id === 'league-select' && !state.busy) {
    await switchLeague(Number(select.value));
    root.querySelector('#league-select')?.focus({ preventScroll: true });
  }
});

document.addEventListener('click', event => {
  const menu = root.querySelector('.account-menu[open]');
  if (menu && !menu.contains(event.target)) menu.open = false;
});

root.addEventListener('keydown', event => {
  const menu = event.target.closest('.account-menu[open]');
  if (event.key !== 'Escape' || !menu) return;
  menu.open = false;
  menu.querySelector('summary').focus();
});

root.addEventListener('pointerover', event => {
  const arrow = event.target.closest('.round-arrow:enabled');
  if (!arrow || adminView || state.demo || !state.token || navigator.connection?.saveData) return;
  fetchRound(arrow.dataset.id, true).catch(() => {});
});

function showError(error) {
  state.message = error.message;
  render();
  const alert = document.createElement('p');
  alert.className = 'error-notice';
  alert.setAttribute('role', 'alert');
  alert.textContent = error.message;
  if (state.user) root.querySelector('main').prepend(alert);
}

function syncAdminRoute() {
  const next = isAdminPage();
  if (adminView === next) return;
  discardPickChange();
  adminView = next;
  render();
  window.scrollTo(0, 0);
  if (!state.user || rulesView()) return;
  if (profileView()) {
    refreshCollection();
    return;
  }
  if (adminView) {
    if (state.user.admin) refreshAdmin();
  } else if (!state.round) {
    const round = defaultRound();
    (round ? openRound(round.id) : enter()).catch(showError);
  }
}

root.addEventListener('click', async event => {
  if (event.target.id === 'foil-dialog') {
    event.target.close();
    return;
  }
  const adminLink = event.target.closest('a[data-admin-route]');
  if (adminLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    if (!state.busy) {
      history.pushState(null, '', adminLink.href);
      syncAdminRoute();
    }
    return;
  }
  const button = event.target.closest('button[data-action]')
    ?? event.target.closest('[data-score-row]')?.querySelector('[data-action="result-score"]')
    ?? (event.target.closest('a') ? null : event.target.closest('.standing-expandable')?.querySelector('.standing-player'));
  if (!button || state.busy) return;
  const { action, id } = button.dataset;
  if (action === 'auth-signup' || action === 'auth-login') {
    const form = root.querySelector('#auth-form');
    const signup = action === 'auth-signup';
    if (form.querySelector('button[type="submit"]').disabled || signup === state.signup) return;
    const username = form.elements.username.value;
    state.signup = signup;
    state.message = '';
    render();
    root.querySelector('#auth-form').elements.username.value = username;
    root.querySelector(`button[data-action="${action}"]`).focus();
  } else if (action === 'password-visibility') {
    const input = document.getElementById(button.getAttribute('aria-controls'));
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    button.setAttribute('aria-label', `${reveal ? '隐藏' : '显示'}${button.dataset.label}`);
    button.classList.toggle('is-revealed', reveal);
  } else if (action === 'logout') {
    const signOut = api('logout', 'POST').catch(() => {});
    clearSession();
    render();
    await signOut;
  } else if (action === 'round-step') {
    const focusLabel = document.activeElement === button && button.getAttribute('aria-label');
    await chooseRound(id);
    if (focusLabel) (root.querySelector(`.round-arrow[aria-label="${focusLabel}"]:enabled`) ?? root.querySelector('.round-label'))?.focus({ preventScroll: true });
  } else if (action === 'admin-reload') {
    await loadAdminUsers();
  } else if (action === 'admin-leagues-retry') {
    await loadAdminLeagues();
  } else if (action === 'league-remove') {
    const section = button.closest('[data-admin-league]');
    const league = adminLeagueDirectory.data?.find(item => item.id === Number(section.dataset.adminLeague));
    const member = league?.members.find(item => item.id === id);
    if (member && confirm(`从「${league.name}」移出「${member.name}」？尚未截止的阵容将不参与计分。`)) {
      await changeLeague(button, 'DELETE', `/members/${encodeURIComponent(id)}`);
    }
  } else if (action === 'league-join-open') {
    leagueInvite = null;
    const dialog = root.querySelector('#league-dialog');
    const form = dialog.querySelector('form');
    form.reset();
    form.elements.code.readOnly = false;
    form.querySelector('#league-preview').textContent = '';
    form.querySelector('#league-error').textContent = '';
    form.querySelector('[type="submit"]').textContent = '继续';
    dialog.showModal();
  } else if (action === 'league-join-cancel') {
    button.closest('dialog').close();
  } else if (action === 'rename-open') {
    const dialog = root.querySelector('#rename-dialog');
    const form = dialog.querySelector('form');
    form.dataset.previousName = state.user.name;
    form.elements.username.value = state.user.name;
    form.querySelector('#rename-error').textContent = '';
    dialog.showModal();
    form.elements.username.select();
  } else if (action === 'rename-cancel') {
    button.closest('dialog').close();
  } else if (action === 'password-open') {
    const dialog = root.querySelector('#password-dialog');
    dialog.querySelector('form').reset();
    dialog.querySelector('#password-error').textContent = '';
    dialog.showModal();
  } else if (action === 'password-cancel') {
    button.closest('dialog').close();
  } else if (action === 'foil-open') {
    openFoil(button);
  } else if (action === 'collection-retry') {
    refreshCollection();
    if (profileMember()) render();
  } else if (action === 'rules-reload') {
    if (!rulesEditor.draft || confirm('载入最新规则并放弃本次改动？')) await loadRulesEditor();
  } else if (action === 'admin-reset-open') {
    const user = adminUsers?.find(item => item.id === id);
    if (!user) return;
    const dialog = root.querySelector('#admin-password-dialog');
    dialog.dataset.id = user.id;
    dialog.querySelector('form').reset();
    dialog.querySelector('#admin-password-error').textContent = '';
    root.querySelector('#admin-password-notice').textContent = '';
    dialog.querySelector('h2').textContent = `重置「${user.name}」的密码`;
    dialog.showModal();
  } else if (action === 'admin-delete') {
    const user = adminUsers?.find(item => item.id === id);
    if (!user) return;
    const dialog = root.querySelector('#admin-delete-dialog');
    dialog.dataset.id = user.id;
    dialog.querySelector('h2').textContent = `删除「${user.name}」？`;
    dialog.showModal();
  } else if (action === 'admin-cancel') {
    button.closest('dialog').close();
  } else if (action === 'admin-confirm') {
    const dialog = button.closest('dialog');
    state.busy = true;
    button.disabled = true;
    try {
      await api(`admin/users/${encodeURIComponent(dialog.dataset.id)}`, 'DELETE');
      await refreshAdmin();
    } catch (error) {
      if (error.status !== 401) adminError = error.message;
    } finally {
      state.busy = false;
      render();
    }
  } else if (action === 'fixture') {
    const next = mobile.matches && state.editor === Number(id) ? null : Number(id);
    if (next !== state.editor) discardPickChange();
    state.editor = next;
    state.query = '';
    state.message = '';
    if (mobile.matches) {
      updateMobileDrawers();
    } else {
      updateDesktopEditor();
    }
    syncPickHighlights();
  } else if (action === 'position') {
    state.position = state.position === Number(id) ? 0 : Number(id);
    for (const filter of root.querySelectorAll('[data-action="position"]')) filter.setAttribute('aria-pressed', String(Number(filter.dataset.id) === state.position));
    const fixture = state.round.snapshot.fixtures.find(item => item.id === state.editor);
    document.querySelector('#player-list').innerHTML = playerButtons(fixture);
  } else if (action === 'player') {
    editSelection(Number(id));
  } else if (action === 'remove') {
    editSelection(null);
  } else if (action === 'save') {
    await save(editedPicks(), state.editor);
  } else if (action === 'replace') {
    if (confirm('重新选整套阵容？下次保存时将替换这轮原有的全部选人。')) {
      state.draftKnown = true;
      render();
    }
  } else if (action === 'refresh') {
    if (state.token && !state.user) {
      state.message = '';
      render();
    }
    if (state.tab === 'results' && state.round) await refreshLiveScores(true);
    else await (state.round ? openRound(state.round.id) : enter()).catch(showError);
  } else if (action === 'standing-player') {
    const key = button.dataset.key;
    const open = !expandedStanding.delete(key);
    if (open) expandedStanding.add(key);
    const drawer = document.getElementById(button.getAttribute('aria-controls'));
    if (open) {
      const result = state.round.results;
      const row = result.totals.find(total => standingPlayerKey(total) === key);
      drawer.querySelector('.standing-cards').innerHTML = renderPlayerCards(result, row);
    }
    drawer.inert = !open;
    const detail = drawer.closest('tr');
    detail.classList.toggle('is-open', open);
    detail.setAttribute('aria-hidden', String(!open));
    button.setAttribute('aria-expanded', String(open));
  } else if (action === 'result-score') {
    showScoreDetail(button);
  } else if (action === 'result-personal' || action === 'result-league') {
    resultMode = action === 'result-personal' ? 'personal' : 'league';
    rememberGameweekView();
    updateScoreView();
  } else if (action === 'picks' || action === 'results' || action === 'standing') {
    if (action !== state.tab) discardPickChange();
    state.tab = action;
    followGameweek = action !== 'results' && state.round.id === defaultRound()?.id;
    rememberGameweekView();
    const latest = !leagueId && action === 'standing' && !state.round.cutoffPassed && state.rounds.find(round => !round.demo && round.deadline <= clock());
    if (latest) {
      followGameweek = latest.id === defaultRound()?.id;
      await openRound(latest.id, true).catch(showError);
      return;
    }
    render();
    if (action === 'results') refreshLiveScores(true);
  }
});

mobile.addEventListener('change', () => {
  if (adminView || profileView()) return;
  if (!mobile.matches && state.round && state.editor === null) state.editor = state.round.snapshot.fixtures[0]?.id;
  render();
});

window.addEventListener('hashchange', async event => {
  if (openScoreDetail?.example && !rulesView()) openScoreDetail.dialog.close();
  if (rulesView() || profileView()) discardPickChange();
  const oldHash = new URL(event.oldURL).hash;
  const exitingProfile = oldHash.startsWith('#profile') && !profileView();
  const member = profileMember();
  const previousMember = profileMember(oldHash);
  const switchingClubs = member === previousMember && profileAlbum(oldHash) && profileAlbum()?.[1];
  if (exitingProfile && !rulesView() && state.user && !adminView && !state.round && !state.demo) {
    await enter().catch(showError);
  } else {
    render();
  }
  if (rulesView()) loadPublishedRules().catch(() => {});
  if (member !== previousMember || !oldHash.startsWith('#profile') || (!member && !collectionData)) refreshCollection();
  if (!switchingClubs) window.scrollTo(0, 0);
  const focus = switchingClubs ? '.album-club[aria-current]' : profileView() ? '#profile-heading'
    : rulesView() ? '#rules-heading' : exitingProfile ? '.account-name' : '.rules-link';
  root.querySelector(focus)?.focus({ preventScroll: true });
});

root.addEventListener('cancel', event => {
  if (event.target.id === 'password-dialog' && state.busy) event.preventDefault();
}, true);

window.addEventListener('popstate', syncAdminRoute);
window.addEventListener('pageshow', event => {
  if (event.persisted && !state.busy && discardPickChange()) render();
});

window.addEventListener('storage', event => {
  if (!state.demo && event.storageArea === localStorage && (event.key === browserSessionKey || event.key === null)) location.reload();
});

function updateScoreView() {
  if (adminView || rulesView()) return;
  const standing = root.querySelector('#standing-content');
  if (standing) {
    const { key, resultFixture, slot } = document.activeElement?.dataset ?? {};
    standing.innerHTML = renderTable();
    if (key) [...standing.querySelectorAll('.standing-player')].find(button => button.dataset.key === key)?.focus({ preventScroll: true });
    else if (resultFixture) resultScoreTrigger(resultFixture, slot)?.focus({ preventScroll: true });
  }
  updateScoreDetail();
  const result = root.querySelector('#result-content');
  if (!result) return;
  const focused = result.contains(document.activeElement) ? document.activeElement : null;
  const action = focused?.dataset.action;
  const fixture = focused?.closest('[data-result-fixture]')?.dataset.resultFixture;
  const slot = focused?.dataset.slot;
  result.innerHTML = renderMatchday();
  if (slot !== undefined) resultScoreTrigger(fixture, slot)?.focus({ preventScroll: true });
  else if (fixture) result.querySelector(`[data-result-fixture="${fixture}"] summary`)?.focus({ preventScroll: true });
  else if (action) result.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll: true });
}

let roundPolling = false;
let lastRoundCheck = 0;
async function refreshLiveScores(force = false) {
  const previous = state.round;
  if (roundPolling || document.hidden || adminView || rulesView() || profileView() || state.busy || pendingRound || !previous || state.demo) return;
  if (previous.id === 'demo' || (previous.final && (!followGameweek || Date.now() - lastRoundCheck < 60_000))) return;
  if (!force && !previous.cutoffPassed && clock() < previous.deadline && Date.now() - lastRoundCheck < 60_000) return;
  roundPolling = true;
  lastRoundCheck = Date.now();
  try {
    const request = roundRequest;
    if (previous.final) {
      await advanceGameweek(previous, request);
      return;
    }
    const fresh = await api(leaguePath(`rounds/${previous.id}?after=${previous.resultUpdatedAt ?? 0}`), 'GET', undefined, 8_000);
    if (state.round !== previous || request !== roundRequest || profileView()) return;
    const round = { ...previous, ...fresh };
    state.round = round;
    state.timeOffset = round.now - Date.now();
    if (typeof fresh.canPick === 'boolean' && fresh.canPick !== canPick) {
      canPick = fresh.canPick;
      if (!canPick) {
        state.picks = {};
        state.pickEdits = {};
        round.receipt = null;
        if (state.tab === 'picks') state.tab = 'results';
      }
      rememberGameweekView();
      render();
    }
    const cached = warmRounds.get(roundCacheKey(round.id));
    if (!cached?.request) warmRounds.set(roundCacheKey(round.id), { value: { round, receivedAt: Date.now() } });
    const item = state.rounds.find(candidate => candidate.id === round.id);
    if (item) Object.assign(item, { deadline: round.deadline, final: round.final });
    if (round.cutoffPassed !== previous.cutoffPassed) {
      if (round.cutoffPassed) {
        state.pickEdits = {};
        clearPickEdits(round);
      }
      state.tab = state.tab === 'picks' ? 'results' : state.tab;
      rememberGameweekView();
      render();
      return;
    } else if (round.deadline !== previous.deadline) {
      const deadline = root.querySelector('.deadline');
      if (deadline) deadline.textContent = `Deadline ${formatDate(round.deadline)}`;
    }
    if (round.final !== previous.final || round.resultUpdatedAt !== previous.resultUpdatedAt ||
      (previous.now < round.revealAt && round.now >= round.revealAt)) updateScoreView();
    if (round.final && followGameweek) await advanceGameweek(round, request);
  } catch { /* Keep the most recent scores through a temporary outage. */ }
  finally { roundPolling = false; }
}

async function advanceGameweek(round, request) {
  if (!await loadRoundList()) return;
  if (state.round !== round || request !== roundRequest || !followGameweek || adminView || rulesView() || profileView()) return;
  const next = defaultRound();
  if (next && next.id !== round.id && next.deadline > round.deadline) await openRound(next.id, true);
}

setInterval(refreshLiveScores, 15_000);
document.addEventListener('visibilitychange', () => refreshLiveScores(true));
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshCollection(); });

render();
if (rulesView()) loadPublishedRules().catch(() => {});
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}image-cache.js`).catch(() => {});
}
if (state.token) enter().catch(showError);
