import { DurableObject } from 'cloudflare:workers';
import { picksRevealAt, releaseAfter } from '../seal.js';
import { account, changeAccountPassword, passwordChangeContext, renameAccount, resetAccountPassword, session, sha, updateCredentialContext } from './auth.js';
import { normalizeUsername } from '../auth-input.js';
import { confirmedRound, loadSchedule, pointsForRound, roundSnapshot } from './fpl.js';
import { scoreRound, validPicks } from './game.js';
import { accountCollection, readCollectionRoster, saveCollectionRoster } from './collection.js';
import { addScore, compareScore, deserializeScore, serializeScore } from './score-math.js';
import { openSubmissions, validCiphertext } from './timelock.js';
import { defaultRules, rulesTextLimit } from '../rules-content.js';
import { roundOrder } from '../round-id.js';
import scoringDemo from '../src/result-demo.js';
import { inviteLeague, joinLeague, leagueById, leagueDirectory, leagueFor, leagueRetirementRound, leagueRoster, leagueSubmissions, newLeagueCode, retiredLeagueId } from './leagues.js';

const dbNow = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const minute = 60_000;
const day = minute * 1440;
const scoringDemoOwner = '8ea007a9-f815-4d20-bb87-b636b864d781';
const hasSubmissions = id => `(EXISTS (SELECT 1 FROM submissions WHERE round_id = ${id})
  OR EXISTS (SELECT 1 FROM league_submissions WHERE round_id = ${id} AND excluded = 0))`;
const leaguePickCount = `CASE WHEN ls.user_id IS NULL OR ls.excluded = 1 OR ls.submitted_at >= r.deadline THEN 0
  WHEN lr.results IS NOT NULL AND r.deadline <= ${dbNow}
    THEN (SELECT COUNT(*) FROM json_each(lr.results, '$.picks."' || u.id || '"'))
  ELSE ls.pick_count END`;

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
  if (schedule.teams.length && schedule.players.length) await saveCollectionRoster(db, schedule);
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
          deadline = CASE WHEN ${hasSubmissions('excluded.id')}
            THEN MIN(rounds.deadline, excluded.deadline) ELSE excluded.deadline END,
          release_round = CASE WHEN ${hasSubmissions('excluded.id')}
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
      WHEN ${hasSubmissions('rounds.id')} THEN release_round ELSE ? END
      WHERE id = ? AND deadline = ? AND final = 0`)
      .bind(cutoff, releaseAfter(cutoff), round.id, round.deadline).run();
  }

  const { results: pending } = await db.prepare(`SELECT * FROM rounds r WHERE id LIKE ? AND deadline <= ?
    AND (final = 0 OR EXISTS (SELECT 1 FROM league_rounds WHERE round_id = r.id AND final = 0))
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
      password_hash = '', salt = '', invitation_hash = id, wrapped_draft_key = NULL, credential_context = NULL WHERE id = ? AND deleted_at IS NULL`).bind(id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
    db.prepare(`UPDATE rounds SET members = NULL WHERE final = 0 AND deadline > ${dbNow}
      AND EXISTS (SELECT 1 FROM json_each(rounds.members) AS member WHERE json_extract(member.value, '$.id') = ?)
      AND NOT EXISTS (SELECT 1 FROM submissions WHERE round_id = rounds.id)`).bind(id),
    db.prepare(`DELETE FROM users WHERE id = ? AND deleted_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM submissions WHERE user_id = users.id)
      AND NOT EXISTS (SELECT 1 FROM league_members WHERE user_id = users.id)
      AND NOT EXISTS (SELECT 1 FROM rounds, json_each(rounds.members) AS member
        WHERE json_extract(member.value, '$.id') = users.id)`).bind(id),
  ]);
  return removed.meta.changes > 0;
}

async function adminLeagueDirectory(db, now) {
  const { results } = await db.prepare(`SELECT l.id, l.name, l.code, l.capacity, r.event,
    u.id AS memberId, u.username AS memberName, CASE WHEN r.id IS NOT NULL THEN ${leaguePickCount} END AS pickCount
    FROM leagues l
    LEFT JOIN rounds r ON r.id = (
      SELECT candidate.id FROM rounds candidate
      LEFT JOIN league_rounds completed ON completed.league_id = l.id AND completed.round_id = candidate.id
      WHERE candidate.deadline > l.created_at
      ORDER BY CASE WHEN COALESCE(completed.final, 0) = 0 AND candidate.deadline <= ?1 THEN 0
        WHEN candidate.deadline > ?1 THEN 1 ELSE 2 END,
        CASE WHEN candidate.deadline > ?1 THEN candidate.deadline ELSE -candidate.deadline END, candidate.id
      LIMIT 1
    )
    LEFT JOIN (league_members m JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL) ON m.league_id = l.id
    LEFT JOIN league_submissions ls ON ls.league_id = l.id AND ls.round_id = r.id AND ls.user_id = u.id
    LEFT JOIN league_rounds lr ON lr.league_id = l.id AND lr.round_id = r.id
    WHERE l.id <> ?2
    ORDER BY l.id, u.username COLLATE NOCASE`).bind(now, retiredLeagueId).all();
  const leagues = new Map();
  for (const { id, name, code, capacity, event, memberId, memberName, pickCount } of results) {
    if (!leagues.has(id)) leagues.set(id, { id, name, code, capacity, event, members: [] });
    if (memberName !== null) leagues.get(id).members.push({ id: memberId, name: memberName, pickCount });
  }
  return [...leagues.values()];
}

async function readRoundPicks(db, round, snapshot) {
  const { table, scope, args } = leagueSubmissions(round.league_id);
  const migrated = round.league_id ? '' : `AND NOT EXISTS (
    SELECT 1 FROM league_members m JOIN leagues l ON l.id = m.league_id
    WHERE m.user_id = s.user_id AND l.migration_round = s.round_id)`;
  const { results: rows } = await db.prepare(`SELECT s.user_id, s.ciphertext, s.player_name, u.username, u.deleted_at ${round.league_id ? ', s.legacy, s.origin_league_id' : ''}
    FROM ${table} s JOIN users u ON u.id = s.user_id
    WHERE s.round_id = ? AND s.submitted_at < ? ${scope} ${migrated} ORDER BY s.submitted_at, s.user_id`)
    .bind(round.id, round.deadline, ...args).all();
  const opened = await openSubmissions(rows, round);
  const sealed = Object.fromEntries(rows.map(row => [row.user_id, validPicks(opened[row.user_id], snapshot)]).filter(([, picks]) => Object.keys(picks).length));
  const oldNames = new Map(JSON.parse(round.members ?? '[]').map(member => [member.id, member.name]));
  const members = rows.filter(row => sealed[row.user_id]).map(row => ({
    id: row.user_id, name: row.deleted_at === null ? row.username : row.player_name ?? oldNames.get(row.user_id) ?? row.username,
  }));
  return { sealed, members };
}

async function roundScopes(db, round) {
  const { results } = await db.prepare(`SELECT league_id, members, results, result_at, final
    FROM league_rounds WHERE round_id = ? AND final = 0`).bind(round.id).all();
  return [...(round.final ? [] : [round]), ...results.map(scope => ({ ...round, ...scope }))];
}

function writeScoreboard(db, round, members, stored, now, final, publishOnly = false) {
  const table = round.league_id ? 'league_rounds' : 'rounds';
  const key = round.league_id ? 'round_id = ? AND league_id = ?' : 'id = ?';
  const scope = round.league_id ? [round.league_id] : [];
  const check = publishOnly ? 'results IS NULL' : '(result_at IS NULL OR result_at <= ?)';
  return db.prepare(`UPDATE ${table} SET members = ?, results = ?, result_at = ?, final = ?
    WHERE ${key} AND final = 0 AND ${check}`)
    .bind(JSON.stringify(members), stored, now, Number(final), round.id, ...scope, ...(publishOnly ? [] : [now])).run();
}

async function publishDuePicks(db, now) {
  await db.prepare(`INSERT OR IGNORE INTO league_rounds (league_id, round_id)
    SELECT l.id, r.id FROM leagues l JOIN rounds r ON l.created_at < r.deadline
    WHERE r.deadline <= ? AND r.final = 0 AND (l.id <> ? OR r.deadline < (SELECT deadline FROM rounds WHERE id = ?))`)
    .bind(now, retiredLeagueId, leagueRetirementRound).run();
  const { results: due } = await db.prepare(`SELECT * FROM rounds r WHERE deadline <= ? AND
    ((final = 0 AND results IS NULL) OR EXISTS (SELECT 1 FROM league_rounds WHERE round_id = r.id AND final = 0 AND results IS NULL))
    ORDER BY deadline DESC LIMIT 4`).bind(now).all();
  for (const round of due) {
    if (now < picksRevealAt(round.deadline, round.release_round)) continue;
    const snapshot = JSON.parse(round.snapshot);
    for (const scope of await roundScopes(db, round)) {
      if (scope.results) continue;
      try {
        const { sealed, members } = await readRoundPicks(db, scope, snapshot);
        const scoreboard = { ...scoreRound(snapshot, members, sealed, {}), fplUpdatedAt: null };
        await writeScoreboard(db, scope, members, JSON.stringify({ picks: sealed, scoreboard }), now, false, true);
      } catch (error) {
        console.error('Picks publish', round.id, scope.league_id, error.message);
      }
    }
  }
}

async function settleRound(db, schedule, event, round, now) {
  const snapshot = JSON.parse(round.snapshot);
  const scopes = [];
  const ids = new Set();
  for (const scope of await roundScopes(db, round)) {
    // A scope with unopened submissions will be retried by publishDuePicks.
    if (!scope.results) continue;
    const previous = JSON.parse(scope.results);
    const { sealed, members } = previous.scoreboard?.ruleset === 'open'
      ? { sealed: previous.picks, members: JSON.parse(scope.members ?? '[]') }
      : await readRoundPicks(db, scope, snapshot);
    const leaguePlayers = new Set(Object.values(sealed).flatMap(picks => Object.values(picks)));
    for (const id of leaguePlayers) ids.add(id);
    scopes.push({ scope, previous, sealed, members, leaguePlayers });
  }
  const { matches, sourceAt } = ids.size ? await pointsForRound(schedule, event, snapshot, ids) : { matches: {}, sourceAt: null };
  for (const { scope, previous, sealed, members, leaguePlayers } of scopes) {
    if (schedule.fixturesAt < previous.fixturesAt || (sourceAt !== null && sourceAt < previous.scoreboard?.fplUpdatedAt)) continue;
    if (previous.scoreboard?.matches?.some(match => match.scored && !match.void && !matches[match.fixture]?.points && !matches[match.fixture]?.void)) continue;
    const final = members.length ? confirmedRound(event, snapshot, matches, leaguePlayers) : Boolean(event.finished && event.data_checked);
    const scoreboard = { ...scoreRound(snapshot, members, sealed, matches, round.id), fplUpdatedAt: sourceAt };
    const stored = JSON.stringify({ picks: sealed, scoreboard, fixturesAt: schedule.fixturesAt });
    if (final || stored !== scope.results) await writeScoreboard(db, scope, members, stored, now, final);
  }
}

const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const failure = (error, status) => json({ error }, status);
// The original preview cards belong to one account identified by its immutable ID.
const demoFoilsFor = async userId => await sha(userId) === 'a63664ac73c8ed568c2fe91e0e6a6abe90ada09e6f4e38a27691b8951b63b830' ? ['saka', 'rice'] : [];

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
  if (method === 'GET' && pathname === '/api/cards/roster') {
    const roster = await readCollectionRoster(db);
    if (!roster) return failure('Roster unavailable', 503);
    return json({ season: roster.season, teams: roster.teams,
      players: roster.players.map(({ code, team, name, ownership }) => ({ code, team, name, ownership })),
    });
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
  const canViewScoringDemo = user.id === scoringDemoOwner;
  if (method === 'GET' && pathname === '/api/scoring-demo') {
    return canViewScoringDemo ? json({ ...scoringDemo, now: Date.now() }) : failure('Not found', 404);
  }
  if (method === 'GET' && pathname === '/api/account/collection') {
    return json(await accountCollection(db, user.id));
  }
  const profile = method === 'GET' && pathname.match(/^\/api\/players\/([a-f0-9-]{36})\/collection$/);
  if (profile) {
    const owner = await db.prepare('SELECT id, username AS name FROM users WHERE id = ? AND deleted_at IS NULL').bind(profile[1]).first();
    if (!owner) return failure('Player not found', 404);
    const [collection, foilCards] = await Promise.all([accountCollection(db, owner.id), demoFoilsFor(owner.id)]);
    return json({ name: owner.name, ...collection, foilCards });
  }
  if (method === 'POST' && pathname === '/api/logout') {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.hash).run();
    return json({ ok: true });
  }
  if (method === 'PUT' && pathname === '/api/account/username') {
    const { status, ...value } = await renameAccount(db, user, await payload(request));
    return json(value, status);
  }
  if (pathname === '/api/account/password' && (method === 'GET' || method === 'PUT')) {
    const { status, ...value } = method === 'GET' ? await passwordChangeContext(db, user)
      : await changeAccountPassword(request, db, user, await payload(request));
    return json(value, status);
  }
  if (method === 'PUT' && pathname === '/api/account/credential-context') {
    const { status, ...value } = await updateCredentialContext(request, db, user, await payload(request));
    return json(value, status);
  }
  const leagueParam = searchParams.get('league');
  if (leagueParam !== null && !/^\d{1,9}$/.test(leagueParam)) return failure('联赛无效。', 400);
  const askedLeague = leagueParam === null ? null : Number(leagueParam);
  if (method === 'GET' && pathname === '/api/rounds') {
    const leagues = await leagueDirectory(db, user.id);
    const league = askedLeague ? leagues.find(item => item.id === askedLeague) : leagues.find(item => !item.retiredFrom);
    if (askedLeague && !league) return failure('联赛不存在。', 404);
    const enabled = leagues.length > 0;
    const listing = league
      ? db.prepare(`SELECT r.id, r.event, r.deadline, COALESCE(lr.final, 0) AS final FROM rounds r
        LEFT JOIN league_rounds lr ON lr.round_id = r.id AND lr.league_id = ?
        WHERE r.deadline > ? AND (? IS NULL OR r.deadline < (SELECT deadline FROM rounds WHERE id = ?))
        ORDER BY r.deadline DESC LIMIT 18`).bind(league.id, league.createdAt, league.retiredFrom ?? null, league.retiredFrom ?? null)
      : enabled ? null : db.prepare('SELECT id, event, deadline, final FROM rounds ORDER BY deadline DESC LIMIT 18');
    const [listed, members] = await Promise.all([listing?.all(), league ? leagueRoster(db, league.id) : []]);
    const foilCards = await demoFoilsFor(user.id);
    return json({ user: { id: user.id, name: user.name, admin, foilCards, canViewScoringDemo }, rounds: listed?.results ?? [], leagues, members, leagueId: league?.id ?? 0,
      canPick: !enabled || Boolean(league?.joined && !league.retiredFrom), leaguesEnabled: enabled, now: Date.now() });
  }
  if (method === 'POST' && ['/api/leagues/preview', '/api/leagues/join'].includes(pathname)) {
    const input = await payload(request);
    const league = await inviteLeague(db, user.id, input?.code);
    if (!league) return failure('联赛码无效。', 404);
    if (!league.joined && league.capacity !== null && league.size >= league.capacity) return failure('联赛已满。', 409);
    if (pathname.endsWith('/join') && !league.joined) {
      if (input.leagueId !== league.id) return failure('请确认联赛后再加入。', 409);
      const joined = await joinLeague(db, user.id, league.id);
      if (!joined.meta.changes && !await leagueFor(db, user.id, league.id)) return failure('联赛已满，或你已参加另一个分组。', 409);
      league.joined = 1;
    }
    return json({ id: league.id, name: league.name, joined: Boolean(league.joined) });
  }
  if (method === 'GET' && pathname === '/api/admin/leagues') {
    if (!admin) return failure('当前账号没有后台权限。', 403);
    return json({ leagues: await adminLeagueDirectory(db, Date.now()) });
  }
  const manageLeague = /^\/api\/admin\/leagues\/([1-9]\d{0,8})(?:\/(members)(?:\/([a-f0-9-]{36}))?)?$/.exec(pathname);
  if (manageLeague) {
    if (!admin) return failure('当前账号没有后台权限。', 403);
    const [, id, members, removedId] = manageLeague;
    const leagueId = Number(id);
    if (leagueId === retiredLeagueId) return failure('该联赛从 GW16 起停用。', 404);
    if (!await db.prepare('SELECT id FROM leagues WHERE id = ?').bind(leagueId).first()) return failure('联赛不存在。', 404);
    if (method === 'PUT' && !members) {
      const input = await payload(request);
      const name = typeof input?.name === 'string' ? input.name.trim() : '';
      const code = typeof input?.code === 'string' ? input.code.trim().toUpperCase() : '';
      const capacity = input?.capacity ?? null;
      if (!name || name.length > 24 || !/^[A-Z]{6}$/.test(code) ||
        (capacity !== null && (!Number.isSafeInteger(capacity) || capacity < 1))) {
        return failure('请填写联赛名、6 位英文字母联赛码和有效人数上限。', 400);
      }
      const saved = await db.prepare(`UPDATE leagues SET name = ?1, code = ?2, capacity = ?3
        WHERE id = ?4 AND NOT EXISTS (SELECT 1 FROM leagues WHERE id <> ?4 AND (name = ?1 OR code = ?2))
          AND (?3 IS NULL OR ?3 >= (SELECT COUNT(*) FROM league_members m JOIN users u ON u.id=m.user_id
            WHERE m.league_id = ?4 AND u.deleted_at IS NULL)) RETURNING id`).bind(name, code, capacity, leagueId).first();
      return saved ? json({ ok: true }) : failure('联赛名或联赛码已被使用，或人数上限低于当前人数。', 409);
    }
    if (method === 'POST' && members && !removedId) {
      const input = await payload(request);
      const name = normalizeUsername(input?.username);
      const target = await db.prepare('SELECT id FROM users WHERE username = ? AND deleted_at IS NULL').bind(name).first();
      if (!target) return failure('找不到这个账号。', 404);
      const joined = await joinLeague(db, target.id, leagueId);
      if (!joined.meta.changes && !await leagueFor(db, target.id, leagueId)) {
        return failure('联赛已满，或该玩家已参加另一个分组。', 409);
      }
      return json({ ok: true });
    }
    if (method === 'DELETE' && members && removedId) {
      const [, removed] = await db.batch([
        db.prepare(`UPDATE league_submissions SET excluded = 1 WHERE league_id = ?1 AND user_id = ?2
          AND round_id IN (SELECT id FROM rounds WHERE deadline > ${dbNow})
          AND EXISTS (SELECT 1 FROM league_members WHERE league_id = ?1 AND user_id = ?2)`).bind(leagueId, removedId),
        db.prepare('DELETE FROM league_members WHERE league_id = ? AND user_id = ?').bind(leagueId, removedId),
      ]);
      return removed.meta.changes ? json({ ok: true }) : failure('这个玩家已移出联赛。', 404);
    }
    return failure('操作无效。', 405);
  }
  if (method === 'POST' && pathname === '/api/admin/leagues') {
    if (!admin) return failure('当前账号没有后台权限。', 403);
    const input = await payload(request);
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const capacity = input?.capacity ?? null;
    if (!name || name.length > 24 || (capacity !== null && (!Number.isSafeInteger(capacity) || capacity < 1))) {
      return failure('请填写联赛名和有效人数上限。', 400);
    }
    const insert = db.prepare(`INSERT INTO leagues (name, code, capacity, created_at)
      VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING name, code`);
    const existing = db.prepare('SELECT id FROM leagues WHERE name = ?').bind(name);
    for (let attempt = 0; attempt < 5; attempt++) {
      const league = await insert.bind(name, newLeagueCode(), capacity, Date.now()).first();
      if (league) return json(league);
      if (await existing.first()) return failure('这个联赛名已存在。', 409);
    }
    return failure('联赛码生成失败，请重试。', 503);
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
  const passwordReset = /^\/api\/admin\/users\/([a-f0-9-]{36})\/password$/.exec(pathname);
  if (method === 'PUT' && passwordReset) {
    if (!admin) return failure('当前账号没有后台权限。', 403);
    const { status, ...value } = await resetAccountPassword(db, passwordReset[1], await payload(request));
    return json(value, status);
  }
  const adminUser = /^\/api\/admin\/users(?:\/([a-f0-9-]{36}))?$/.exec(pathname);
  if (adminUser) {
    if (!admin) return failure('当前账号没有后台权限。', 403);
    if (method === 'GET' && !adminUser[1]) {
      const now = Date.now();
      const requested = searchParams.get('round');
      const next = requested === null ? await db.prepare(`SELECT id FROM rounds
        ORDER BY CASE WHEN final = 0 AND deadline <= ? THEN 0 WHEN deadline > ? THEN 1 ELSE 2 END,
          CASE WHEN deadline > ? THEN deadline ELSE -deadline END LIMIT 1`).bind(now, now, now).first() : null;
      const roundId = requested ?? next?.id ?? null;
      if (roundId !== null) {
        if (!/^\d{4}-\d{1,3}$/.test(roundId)) return failure('无效轮次。', 400);
        const { results } = await db.prepare(`SELECT u.id, u.username AS name, CASE
          WHEN m.league_id IS NOT NULL AND r.deadline > l.created_at THEN ${leaguePickCount}
          WHEN s.user_id IS NULL OR s.submitted_at >= r.deadline THEN 0
          WHEN r.deadline <= ? AND json_extract(r.results, '$.scoreboard.ruleset') = 'open'
            THEN (SELECT COUNT(*) FROM json_each(r.results, '$.picks."' || u.id || '"'))
          ELSE s.pick_count END AS pickCount
          FROM users u LEFT JOIN rounds r ON r.id = ?
          LEFT JOIN league_members m ON m.user_id = u.id AND m.league_id = (SELECT l2.id FROM league_members m2
            JOIN leagues l2 ON l2.id = m2.league_id WHERE m2.user_id = u.id
            ORDER BY l2.migration_round IS NULL, m2.joined_at, l2.id LIMIT 1)
          LEFT JOIN leagues l ON l.id = m.league_id
          LEFT JOIN league_submissions ls ON ls.league_id = l.id AND ls.round_id = r.id AND ls.user_id = u.id
          LEFT JOIN league_rounds lr ON lr.league_id = l.id AND lr.round_id = r.id
          LEFT JOIN submissions s ON s.user_id = u.id AND s.round_id = r.id
          WHERE u.deleted_at IS NULL ORDER BY u.rowid`).bind(Date.now(), roundId).all();
        return json({ users: results, roundId });
      }
      const { results } = await db.prepare('SELECT id, username AS name FROM users WHERE deleted_at IS NULL ORDER BY rowid').all();
      return json({ users: results, roundId });
    }
    if (method === 'DELETE' && adminUser[1]) {
      const target = adminUser[1];
      if (target === user.id) return failure('无法删除当前管理员账号。', 403);
      if (!await deleteAccount(db, target)) return failure('这个账号已不存在。', 404);
      return json({ ok: true });
    }
  }
  const league = askedLeague ? await leagueById(db, user.id, askedLeague) : await leagueFor(db, user.id, null);
  if (!league && (askedLeague || await db.prepare('SELECT id FROM leagues LIMIT 1').first())) {
    return failure('请先加入联赛。', 403);
  }
  const table = /^\/api\/standings\/(\d{4})$/.exec(pathname);
  if (method === 'GET' && table) {
    const query = league ? db.prepare(`SELECT lr.members, json_extract(lr.results, '$.scoreboard.totals') AS totals
      FROM league_rounds lr JOIN rounds r ON r.id = lr.round_id WHERE lr.league_id = ?
        AND r.id LIKE ? AND r.deadline <= ? AND lr.final = 1 AND lr.results IS NOT NULL`)
      .bind(league.id, `${table[1]}-%`, Date.now())
      : db.prepare(`SELECT members, json_extract(results, '$.scoreboard.totals') AS totals
      FROM rounds WHERE id LIKE ? AND deadline <= ? AND final = 1 AND results IS NOT NULL AND (
        json_extract(results, '$.scoreboard.ruleset') = 'open' OR EXISTS (
          SELECT 1 FROM json_each(rounds.members) AS member WHERE json_extract(member.value, '$.id') = ?
        )
      )`).bind(`${table[1]}-%`, Date.now(), user.id);
    const [{ results }, members] = await Promise.all([query.all(), league ? leagueRoster(db, league.id) : []]);
    const standings = new Map(members.map(({ id, name }) => [id, { name, played: 0, sum: [0n, 1n] }]));
    for (const round of results) {
      const memberIds = new Map(JSON.parse(round.members).map(member => [member.name, member.id]));
      for (const entry of JSON.parse(round.totals)) {
        const key = entry.id ?? memberIds.get(entry.name) ?? entry.name;
        if (league && !standings.has(key)) continue;
        const row = standings.get(key) ?? { name: entry.name, played: 0, sum: [0n, 1n] };
        row.played += 1;
        row.sum = addScore(row.sum, deserializeScore(entry));
        standings.set(key, row);
      }
    }
    return json({ members, standings: [...standings]
      .sort(([, a], [, b]) => compareScore(b.sum, a.sum) || a.name.localeCompare(b.name))
      .map(([id, { name, played, sum }]) => ({ name, played, isSelf: id === user.id, ...serializeScore(sum) })) });
  }
  const match = /^\/api\/rounds\/(\d{4}-\d{1,3})(\/submission)?$/.exec(pathname);
  if (!match) return failure('Not found', 404);
  const id = match[1];
  if (league?.id === retiredLeagueId && roundOrder(id) >= roundOrder(leagueRetirementRound)) return failure('该联赛从 GW16 起停用。', 404);
  const spectator = league?.joined === 0 || league?.id === retiredLeagueId;
  if (spectator && (match[2] || method !== 'GET')) return failure('请先加入联赛。', 403);
  const store = leagueSubmissions(league?.id);
  const receiptFields = `receipt, submitted_at, pick_count${league ? ', legacy, origin_league_id' : ''}`;
  const watching = method === 'GET' && !match[2] && searchParams.has('after');
  const cursor = searchParams.get('after');
  const after = /^\d{1,16}$/.test(cursor ?? '') ? Number(cursor) : 0;
  let round;
  if (match[2]) {
    round = await db.prepare("SELECT deadline, release_round, json_array_length(snapshot, '$.fixtures') AS fixture_count FROM rounds WHERE id = ?").bind(id).first();
  } else if (league) {
    round = await db.prepare(`SELECT r.id, r.event, r.deadline, r.release_round, r.snapshot_at,
      ${watching ? 'NULL' : 'r.snapshot'} AS snapshot, COALESCE(lr.final, 0) AS final, lr.result_at, lr.members,
      CASE WHEN lr.result_at IS NULL OR ? = 0 OR lr.result_at <> ? THEN lr.results END AS results
      FROM rounds r LEFT JOIN league_rounds lr ON lr.round_id = r.id AND lr.league_id = ?
      WHERE r.id = ? AND r.deadline > ?`).bind(Number(watching), after, league.id, id, league.createdAt).first();
  } else if (watching) {
    round = await db.prepare(`SELECT id, event, deadline, release_round, final, result_at,
      CASE WHEN result_at <> ? THEN results END AS results, members FROM rounds WHERE id = ?`).bind(after, id).first();
  } else {
    round = await db.prepare('SELECT * FROM rounds WHERE id = ?').bind(id).first();
  }
  if (!round) return failure('Gameweek not found', 404);
  if (method === 'GET' && match[2]) {
    const saved = await db.prepare(`SELECT ${receiptFields} FROM ${store.table} WHERE round_id = ? AND user_id = ? ${store.scope}`)
      .bind(id, user.id, ...store.args).first();
    return json(saved ?? { receipt: null, submitted_at: null });
  }
  if (method === 'PATCH' && match[2]) {
    const input = await payload(request);
    const count = input?.pickCount;
    if (!/^[a-f0-9]{64}$/.test(input?.receipt ?? '') || !Number.isInteger(count) || count < 0 || count > round.fixture_count) {
      return failure('Invalid pick count', 400);
    }
    await db.prepare(`UPDATE ${store.table} SET pick_count = ? WHERE round_id = ? AND user_id = ?
      AND receipt = ? AND pick_count IS NULL ${store.scope}`).bind(count, id, user.id, input.receipt, ...store.args).run();
    return json({ ok: true });
  }
  if (method === 'GET' && !match[2]) {
    const now = Date.now();
    const cutoffPassed = now >= round.deadline;
    const revealAt = picksRevealAt(round.deadline, round.release_round);
    const visible = now >= revealAt;
    const resultUpdatedAt = visible ? round.result_at : null;
    const status = { id, event: round.event, deadline: round.deadline, revealAt, releaseRound: round.release_round, now,
      cutoffPassed, resultUpdatedAt, final: visible && Boolean(round.final), leagueId: league?.id ?? 0, canPick: !spectator };
    if (visible && resultUpdatedAt === null && !round.final) {
      context.waitUntil(env.SCHEDULER.getByName('official-fpl').ensure(true).catch(error => console.error('Picks scheduler', error.message)));
    }
    if (watching && (resultUpdatedAt ?? 0) === after) return json(status);
    const scoreboard = visible && round.results ? JSON.parse(round.results).scoreboard : null;
    const members = JSON.parse(round.members ?? '[]');
    const mayView = scoreboard?.ruleset === 'open' || members.some(member => member.id === user.id);
    const positions = new Map(members.map((member, index) => [member.id, index]));
    const submissionRanks = new Map();
    if (scoreboard && mayView) {
      const { results: submissions } = await db.prepare(`SELECT user_id FROM ${store.table}
        WHERE round_id = ? AND submitted_at < ? ${store.scope} ORDER BY submitted_at, user_id`)
        .bind(id, round.deadline, ...store.args).all();
      submissions.forEach(({ user_id }, index) => submissionRanks.set(user_id, index));
    }
    const result = { privateResult: Boolean(scoreboard && !mayView),
      results: scoreboard && mayView ? { ...scoreboard, totals: scoreboard.totals.map(({ id, ...entry }) => ({
        ...entry, isSelf: id === user.id, memberId: id, slot: positions.get(id), submissionRank: submissionRanks.get(id),
      })) } : null };
    if (watching) return json({ ...status, ...result });
    const receipt = spectator ? null : await db.prepare(`SELECT ${receiptFields}, private_draft FROM ${store.table}
      WHERE round_id = ? AND user_id = ? ${store.scope}`).bind(id, user.id, ...store.args).first();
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
    const compatible = league && leagueParam === null;
    const membership = league ? `AND EXISTS (SELECT 1 FROM league_members m JOIN leagues l ON l.id = m.league_id
      WHERE m.user_id = ? AND m.league_id = ? AND m.joined_at < rounds.deadline AND l.created_at < rounds.deadline)`
      : `AND NOT EXISTS (SELECT 1 FROM leagues WHERE created_at < rounds.deadline)`;
    const result = await db.prepare(`INSERT INTO ${store.table}
      (round_id, user_id, ciphertext, receipt, submitted_at, private_draft, player_name, pick_count${league ? ', league_id, legacy' : ''})
      SELECT id, ?, ?, ?, ${dbNow}, ?, ?, ? ${league ? ', ?, ?' : ''} FROM rounds WHERE id = ? AND release_round = ? AND ${dbNow} < deadline
        AND (SELECT receipt FROM ${store.table} WHERE round_id = rounds.id AND user_id = ? ${store.scope}) IS ?
        AND EXISTS (SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL)
        ${membership}
      ON CONFLICT(${league ? 'league_id, ' : ''}round_id, user_id) DO UPDATE SET ciphertext = excluded.ciphertext, receipt = excluded.receipt,
        submitted_at = excluded.submitted_at, private_draft = excluded.private_draft, player_name = excluded.player_name, pick_count = excluded.pick_count
        ${league ? ', legacy = excluded.legacy, origin_league_id = NULL, excluded = 0' : ''}
      RETURNING ${receiptFields}`)
      .bind(user.id, input.ciphertext, receipt, draft, user.name, count, ...(league ? [league.id, Number(compatible)] : []),
        id, round.release_round, user.id, ...store.args, previous, user.id, ...(league ? [user.id, league.id] : [])).first();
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
