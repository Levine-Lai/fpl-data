import { DurableObject } from 'cloudflare:workers';
import { picksRevealAt, releaseAfter } from '../seal.js';
import { account, session, sha } from './auth.js';
import { confirmedRound, loadSchedule, pointsForRound, roundSnapshot } from './fpl.js';
import { scoreRound, validPicks } from './game.js';
import { addScore, compareScore, deserializeScore, serializeScore } from './score-math.js';
import { openSubmissions, validCiphertext } from './timelock.js';
import { defaultRules, rulesTextLimit } from '../rules-content.js';

const dbNow = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const minute = 60_000;
const day = minute * 1440;

export class FplScheduler extends DurableObject {
  async ensure(publish = false) {
    const now = Date.now();
    const alarm = await this.ctx.storage.getAlarm();
    const expedite = publish && !this.running && now - (this.lastRun ?? 0) >= 10_000 && alarm > now + 100;
    if (alarm === null || expedite) await this.ctx.storage.setAlarm(now + 100);
  }

  async alarm() {
    const next = (Math.floor((Date.now() + 4_000) / minute) + 1) * minute - 4_000;
    await this.ctx.storage.setAlarm(next);
    if (this.running) return;
    this.running = true;
    this.lastRun = Date.now();
    try {
      await sync(this.env);
    } catch (error) {
      console.error('FPL sync', error.message);
    } finally {
      this.running = false;
    }
  }
}

async function sync(env) {
  const db = env.DB;
  await publishDuePicks(db, Date.now());
  const schedule = await loadSchedule();
  const now = schedule.fetchedAt;
  const events = new Map(schedule.events.map(event => [event.id, event]));
  const season = `${schedule.season}-%`;
  const upcoming = schedule.events.find(event => Date.parse(event.deadline_time) > now);
  const [advanceSeason, advanceThrough] = (env.EARLY_OPEN_THROUGH ?? '').split('-').map(Number);
  const opening = [];
  for (const event of schedule.events) {
    const deadline = Date.parse(event.deadline_time);
    const early = schedule.season === advanceSeason && event.id <= advanceThrough;
    if (!(deadline > now && (early || (event === upcoming && deadline - now < 8 * day)))) continue;
    const id = `${schedule.season}-${event.id}`;
    const snapshot = roundSnapshot(schedule, event);
    if (snapshot.fixtures.length && snapshot.players.length) {
      opening.push(db.prepare(`INSERT INTO rounds (id, event, deadline, release_round, snapshot, snapshot_at)
        SELECT ?, ?, ?, ?, ?, ? WHERE ${dbNow} < ?
        ON CONFLICT(id) DO UPDATE SET
          deadline = CASE WHEN EXISTS (SELECT 1 FROM submissions WHERE round_id = excluded.id)
            THEN MIN(rounds.deadline, excluded.deadline) ELSE excluded.deadline END,
          release_round = CASE WHEN EXISTS (SELECT 1 FROM submissions WHERE round_id = excluded.id)
            THEN rounds.release_round ELSE excluded.release_round END,
          snapshot = excluded.snapshot, snapshot_at = excluded.snapshot_at
        WHERE ${dbNow} < rounds.deadline AND excluded.snapshot_at >= rounds.snapshot_at`)
        .bind(id, event.id, deadline, releaseAfter(deadline), JSON.stringify(snapshot), schedule.sourceAt, deadline));
    }
  }
  if (opening.length) await db.batch(opening);

  // An official deadline can move earlier even if our next read comes after the new cutoff.
  const { results: open } = await db.prepare('SELECT id, event, deadline FROM rounds WHERE id LIKE ? AND final = 0 AND deadline > ?')
    .bind(season, now).all();
  for (const round of open) {
    const cutoff = Date.parse(events.get(round.event)?.deadline_time);
    if (!(cutoff < round.deadline)) continue;
    await db.prepare(`UPDATE rounds SET deadline = ?, release_round = CASE
      WHEN EXISTS (SELECT 1 FROM submissions WHERE round_id = rounds.id) THEN release_round ELSE ? END
      WHERE id = ? AND deadline = ? AND final = 0`)
      .bind(cutoff, releaseAfter(cutoff), round.id, round.deadline).run();
  }

  const { results: pending } = await db.prepare(`SELECT * FROM rounds WHERE id LIKE ? AND deadline <= ? AND final = 0
    ORDER BY deadline DESC LIMIT 4`).bind(season, now).all();

  for (const round of pending) {
    const event = events.get(round.event);
    if (!event || now < picksRevealAt(round.deadline, round.release_round)) continue;
    try {
      await settleRound(db, schedule, event, round, now);
    } catch (error) {
      console.error('FPL round update', round.id, error.message);
    }
  }
  if (new Date(now).getUTCMinutes() === 0) {
    await db.batch([
      db.prepare('DELETE FROM sessions WHERE expires <= ?').bind(now),
      db.prepare('DELETE FROM login_limits WHERE window < ?').bind(Math.floor(now / 600_000) - 1),
    ]);
  }
}

async function deleteAccount(db, id) {
  const [removed] = await db.batch([
    db.prepare(`UPDATE users SET deleted_at = ${dbNow}, username = char(31) || id,
      password_hash = '', salt = '', invitation_hash = id WHERE id = ? AND deleted_at IS NULL`).bind(id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
    db.prepare(`UPDATE rounds SET members = NULL WHERE final = 0 AND deadline > ${dbNow}
      AND EXISTS (SELECT 1 FROM json_each(rounds.members) AS member WHERE json_extract(member.value, '$.id') = ?)
      AND NOT EXISTS (SELECT 1 FROM submissions WHERE round_id = rounds.id)`).bind(id),
    db.prepare(`DELETE FROM users WHERE id = ? AND deleted_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM submissions WHERE user_id = users.id)
      AND NOT EXISTS (SELECT 1 FROM rounds, json_each(rounds.members) AS member
        WHERE json_extract(member.value, '$.id') = users.id)`).bind(id),
  ]);
  return removed.meta.changes > 0;
}

async function readRoundPicks(db, round, snapshot) {
  const { results: rows } = await db.prepare(`SELECT user_id, ciphertext, player_name, users.username
    FROM submissions JOIN users ON users.id = submissions.user_id
    WHERE round_id = ? AND submitted_at < ? ORDER BY submitted_at, user_id`).bind(round.id, round.deadline).all();
  const opened = await openSubmissions(rows, round);
  const sealed = Object.fromEntries(rows.map(row => [row.user_id, validPicks(opened[row.user_id], snapshot)]).filter(([, picks]) => Object.keys(picks).length));
  const oldNames = new Map(JSON.parse(round.members ?? '[]').map(member => [member.id, member.name]));
  const members = rows.filter(row => sealed[row.user_id]).map(row => ({
    id: row.user_id, name: row.player_name ?? oldNames.get(row.user_id) ?? row.username,
  }));
  return { sealed, members };
}

async function publishDuePicks(db, now) {
  const { results: due } = await db.prepare(`SELECT id, deadline, release_round, snapshot, members FROM rounds
    WHERE deadline <= ? AND final = 0 AND results IS NULL ORDER BY deadline DESC LIMIT 4`).bind(now).all();
  for (const round of due) {
    if (now < picksRevealAt(round.deadline, round.release_round)) continue;
    try {
      const snapshot = JSON.parse(round.snapshot);
      const { sealed, members } = await readRoundPicks(db, round, snapshot);
      const scoreboard = { ...scoreRound(snapshot, members, sealed, {}), fplUpdatedAt: null };
      const stored = JSON.stringify({ picks: sealed, scoreboard });
      await db.prepare(`UPDATE rounds SET members = ?, results = ?, result_at = ?
        WHERE id = ? AND deadline = ? AND release_round = ? AND final = 0 AND results IS NULL`)
        .bind(JSON.stringify(members), stored, now, round.id, round.deadline, round.release_round).run();
    } catch (error) {
      console.error('Picks publish', round.id, error.message);
    }
  }
}

async function settleRound(db, schedule, event, round, now) {
  const snapshot = JSON.parse(round.snapshot);
  const previous = round.results ? JSON.parse(round.results) : null;
  const { sealed, members } = previous?.scoreboard?.ruleset === 'open'
    ? { sealed: previous.picks, members: JSON.parse(round.members ?? '[]') }
    : await readRoundPicks(db, round, snapshot);
  const ids = new Set(Object.values(sealed).flatMap(picks => Object.values(picks)));
  const { matches, sourceAt } = members.length ? await pointsForRound(schedule, event, snapshot, ids) : { matches: {}, sourceAt: null };
  if (schedule.fixturesAt < previous?.fixturesAt || (sourceAt !== null && sourceAt < previous?.scoreboard?.fplUpdatedAt)) return;
  if (previous?.scoreboard?.matches?.some(match => match.scored && !match.void && !matches[match.fixture]?.points && !matches[match.fixture]?.void)) return;
  const final = members.length ? confirmedRound(event, snapshot, matches) : Boolean(event.finished && event.data_checked);
  const scoreboard = { ...scoreRound(snapshot, members, sealed, matches), fplUpdatedAt: sourceAt };
  const stored = JSON.stringify({ picks: sealed, scoreboard, fixturesAt: schedule.fixturesAt });
  if (!final && stored === round.results) return;
  await db.prepare('UPDATE rounds SET members = ?, results = ?, result_at = ?, final = ? WHERE id = ? AND final = 0 AND (result_at IS NULL OR result_at <= ?)')
    .bind(JSON.stringify(members), stored, now, Number(final), round.id, now).run();
}

const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const failure = (error, status) => json({ error }, status);

async function payload(request, byteLimit = 4200) {
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let length = 0;
  let content = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > byteLimit) {
      await reader.cancel();
      return null;
    }
    content += decoder.decode(value, { stream: true });
  }
  try {
    const parsed = JSON.parse(content + decoder.decode());
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function route(request, env, context) {
  const { pathname, searchParams } = new URL(request.url);
  const method = request.method;
  const db = env.DB;
  if (method === 'GET' && pathname === '/api/health') {
    await db.prepare('SELECT id FROM users LIMIT 1').first();
    return json({ ready: true });
  }
  if (method === 'GET' && pathname === '/api/rules') {
    const stored = await db.prepare('SELECT text, version FROM game_rules WHERE id = 1').first();
    return json(stored ?? { text: defaultRules, version: 0 });
  }
  if (method === 'POST' && ['/api/signup', '/api/login'].includes(pathname)) {
    const input = await payload(request);
    if (!input) return failure('提交内容有误，请重新填写。', 400);
    const signup = pathname === '/api/signup';
    const { status, ...value } = await account(request, env, input, signup);
    return json(value, status);
  }
  const user = await session(request, db, pathname !== '/api/logout');
  if (!user) return failure('Sign in first', 401);
  const admin = user.id === env.ADMIN_USER_ID;
  if (method === 'POST' && pathname === '/api/logout') {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.hash).run();
    return json({ ok: true });
  }
  if (method === 'GET' && pathname === '/api/rounds') {
    const { results } = await db.prepare('SELECT id, event, deadline, final FROM rounds ORDER BY deadline DESC LIMIT 18').all();
    return json({ user: { id: user.id, name: user.name, admin }, rounds: results, now: Date.now() });
  }
  if (method === 'PUT' && pathname === '/api/admin/rules') {
    if (!admin) return failure('当前账号没有后台权限。', 403);
    const input = await payload(request, rulesTextLimit * 6 + 100);
    const text = typeof input?.text === 'string' ? input.text.replace(/\r\n?/g, '\n') : '';
    const version = input?.version;
    if (!text.trim() || text.length > rulesTextLimit) return failure(`规则正文需为 1–${rulesTextLimit} 字符。`, 400);
    if (!Number.isSafeInteger(version) || version < 0) return failure('规则版本无效，请重新载入。', 400);
    const saved = await db.prepare(`INSERT INTO game_rules (id, text, version)
      SELECT 1, ?2, ?1 + 1 WHERE ?1 = 0 OR EXISTS (SELECT 1 FROM game_rules WHERE id = 1 AND version = ?1)
      ON CONFLICT(id) DO UPDATE SET text = excluded.text, version = excluded.version
      WHERE game_rules.version = ?1 RETURNING text, version`).bind(version, text).first();
    return saved ? json(saved) : failure('规则已在其他页面更新。请复制当前改动，再重新载入。', 409);
  }
  const adminUser = /^\/api\/admin\/users(?:\/([a-f0-9-]{36}))?$/.exec(pathname);
  if (adminUser) {
    if (!admin) return failure('当前账号没有后台权限。', 403);
    if (method === 'GET' && !adminUser[1]) {
      const roundId = searchParams.get('round');
      if (roundId !== null) {
        if (!/^\d{4}-\d{1,3}$/.test(roundId)) return failure('无效轮次。', 400);
        const { results } = await db.prepare(`SELECT u.id, u.username AS name, CASE
          WHEN s.user_id IS NULL OR s.submitted_at >= r.deadline THEN 0
          WHEN r.deadline <= ? AND json_extract(r.results, '$.scoreboard.ruleset') = 'open'
            THEN (SELECT COUNT(*) FROM json_each(r.results, '$.picks."' || u.id || '"'))
          ELSE s.pick_count END AS pickCount
          FROM users u LEFT JOIN submissions s ON s.user_id = u.id AND s.round_id = ?
          LEFT JOIN rounds r ON r.id = s.round_id WHERE u.deleted_at IS NULL ORDER BY u.rowid`)
          .bind(Date.now(), roundId).all();
        return json({ users: results });
      }
      const { results } = await db.prepare('SELECT id, username AS name FROM users WHERE deleted_at IS NULL ORDER BY rowid').all();
      return json({ users: results });
    }
    if (method === 'DELETE' && adminUser[1]) {
      const target = adminUser[1];
      if (target === user.id) return failure('无法删除当前管理员账号。', 403);
      if (!await deleteAccount(db, target)) return failure('这个账号已不存在。', 404);
      return json({ ok: true });
    }
  }
  const table = /^\/api\/standings\/(\d{4})$/.exec(pathname);
  if (method === 'GET' && table) {
    const { results } = await db.prepare(`SELECT members, json_extract(results, '$.scoreboard.totals') AS totals
      FROM rounds WHERE id LIKE ? AND deadline <= ? AND final = 1 AND results IS NOT NULL AND (
        json_extract(results, '$.scoreboard.ruleset') = 'open' OR EXISTS (
          SELECT 1 FROM json_each(rounds.members) AS member WHERE json_extract(member.value, '$.id') = ?
        )
      )`).bind(`${table[1]}-%`, Date.now(), user.id).all();
    const standings = new Map();
    for (const round of results) {
      const memberIds = new Map(JSON.parse(round.members).map(member => [member.name, member.id]));
      for (const entry of JSON.parse(round.totals)) {
        const key = entry.id ?? memberIds.get(entry.name) ?? entry.name;
        const row = standings.get(key) ?? { name: entry.name, played: 0, sum: [0n, 1n] };
        row.played += 1;
        row.sum = addScore(row.sum, deserializeScore(entry));
        standings.set(key, row);
      }
    }
    return json({ standings: [...standings.values()]
      .sort((a, b) => compareScore(b.sum, a.sum) || a.name.localeCompare(b.name))
      .map(({ name, played, sum }) => ({ name, played, ...serializeScore(sum) })) });
  }
  const match = /^\/api\/rounds\/(\d{4}-\d{1,3})(\/submission)?$/.exec(pathname);
  if (!match) return failure('Not found', 404);
  const id = match[1];
  const watching = method === 'GET' && !match[2] && searchParams.has('after');
  const cursor = searchParams.get('after');
  const after = /^\d{1,16}$/.test(cursor ?? '') ? Number(cursor) : 0;
  let round;
  if (match[2]) {
    round = await db.prepare("SELECT deadline, release_round, json_array_length(snapshot, '$.fixtures') AS fixture_count FROM rounds WHERE id = ?").bind(id).first();
  } else if (watching) {
    round = await db.prepare(`SELECT id, event, deadline, release_round, final, result_at,
      CASE WHEN result_at <> ? THEN results END AS results, members FROM rounds WHERE id = ?`).bind(after, id).first();
  } else {
    round = await db.prepare('SELECT * FROM rounds WHERE id = ?').bind(id).first();
  }
  if (!round) return failure('Gameweek not found', 404);
  if (method === 'GET' && match[2]) {
    const saved = await db.prepare('SELECT receipt, submitted_at, pick_count FROM submissions WHERE round_id = ? AND user_id = ?').bind(id, user.id).first();
    return json(saved ?? { receipt: null, submitted_at: null });
  }
  if (method === 'PATCH' && match[2]) {
    const input = await payload(request);
    const count = input?.pickCount;
    if (!/^[a-f0-9]{64}$/.test(input?.receipt ?? '') || !Number.isInteger(count) || count < 0 || count > round.fixture_count) {
      return failure('Invalid pick count', 400);
    }
    await db.prepare('UPDATE submissions SET pick_count = ? WHERE round_id = ? AND user_id = ? AND receipt = ? AND pick_count IS NULL')
      .bind(count, id, user.id, input.receipt).run();
    return json({ ok: true });
  }
  if (method === 'GET' && !match[2]) {
    const now = Date.now();
    const cutoffPassed = now >= round.deadline;
    const revealAt = picksRevealAt(round.deadline, round.release_round);
    const visible = now >= revealAt;
    const resultUpdatedAt = visible ? round.result_at : null;
    const status = { id, event: round.event, deadline: round.deadline, revealAt, releaseRound: round.release_round, now,
      cutoffPassed, resultUpdatedAt, final: visible && Boolean(round.final) };
    if (visible && resultUpdatedAt === null && !round.final) {
      context.waitUntil(env.SCHEDULER.getByName('official-fpl').ensure(true).catch(error => console.error('Picks scheduler', error.message)));
    }
    if (watching && (resultUpdatedAt ?? 0) === after) return json(status);
    const scoreboard = visible && round.results ? JSON.parse(round.results).scoreboard : null;
    const members = JSON.parse(round.members ?? '[]');
    const mayView = scoreboard?.ruleset === 'open' || members.some(member => member.id === user.id);
    const positions = new Map(members.map((member, index) => [member.id, index]));
    const result = { privateResult: Boolean(scoreboard && !mayView),
      results: scoreboard && mayView ? { ...scoreboard, totals: scoreboard.totals.map(({ id, ...entry }) => ({ ...entry, slot: positions.get(id) })) } : null };
    if (watching) return json({ ...status, ...result });
    const receipt = await db.prepare('SELECT receipt, submitted_at, private_draft, pick_count FROM submissions WHERE round_id = ? AND user_id = ?').bind(id, user.id).first();
    return json({
      ...status, ...result,
      snapshot: JSON.parse(round.snapshot), updatedAt: round.snapshot_at,
      receipt,
    });
  }
  if (method === 'PUT' && match[2]) {
    if (Date.now() >= round.deadline) return failure('Deadline passed', 409);
    const input = await payload(request);
    if (!validCiphertext(input?.ciphertext, round.release_round)) return failure('Invalid sealed picks. Refresh and retry.', 400);
    const previous = input.previousReceipt ?? null;
    const draft = input.privateDraft ?? null;
    const count = input.pickCount ?? null;
    if (count !== null && (!Number.isInteger(count) || count < 0 || count > round.fixture_count)) return failure('Invalid pick count', 400);
    if (draft !== null && (typeof draft !== 'string' || !/^[A-Za-z0-9+/]{1403}=$/.test(draft))) return failure('Invalid encrypted draft', 400);
    if (previous !== null && (typeof previous !== 'string' || !/^[a-f0-9]{64}$/.test(previous))) {
      return failure('Invalid receipt. Refresh and retry.', 400);
    }
    const receipt = await sha(input.ciphertext);
    const result = await db.prepare(`INSERT INTO submissions (round_id, user_id, ciphertext, receipt, submitted_at, private_draft, player_name, pick_count)
      SELECT id, ?, ?, ?, ${dbNow}, ?, ?, ? FROM rounds WHERE id = ? AND release_round = ? AND ${dbNow} < deadline
        AND (SELECT receipt FROM submissions WHERE round_id = rounds.id AND user_id = ?) IS ?
        AND EXISTS (SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL)
      ON CONFLICT(round_id, user_id) DO UPDATE SET ciphertext = excluded.ciphertext, receipt = excluded.receipt,
        submitted_at = excluded.submitted_at, private_draft = excluded.private_draft, player_name = excluded.player_name, pick_count = excluded.pick_count
      RETURNING receipt, submitted_at, pick_count`)
      .bind(user.id, input.ciphertext, receipt, draft, user.name, count, id, round.release_round, user.id, previous, user.id).first();
    return result ? json(result) : failure('Deadline or picks changed. Refresh and retry.', 409);
  }
  return failure('Not found', 404);
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowed = !origin || origin === url.origin || origin === env.ALLOWED_ORIGIN;
    if (!allowed) return failure('Origin not allowed', 403);
    let response;
    try {
      response = request.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await route(request, env, context);
      if (request.method === 'GET' && response.ok && ['/api/health', '/api/rounds'].includes(url.pathname)) {
        context.waitUntil(env.SCHEDULER.getByName('official-fpl').ensure().catch(error => console.error('FPL scheduler', error.message)));
      }
    } catch (error) {
      console.error('FPL request', request.method, url.pathname, error.constructor.name);
      response = failure('Service unavailable. Try again.', 503);
    }
    if (origin) {
      response.headers.set('Access-Control-Allow-Origin', origin);
      response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (request.method === 'OPTIONS') response.headers.set('Access-Control-Max-Age', '600');
      response.headers.set('Vary', 'Origin');
    }
    return response;
  },
  async scheduled(_controller, env, context) {
    context.waitUntil(sync(env));
  },
};
