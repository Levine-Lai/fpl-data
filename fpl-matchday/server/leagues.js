import { randomInt } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const retiredLeagueId = 3;
export const leagueRetirementRound = '2026-16';

export function newLeagueCode() {
  return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export async function leagueDirectory(db, userId) {
  const { results } = await db.prepare(`SELECT l.id, l.name, l.capacity, l.created_at AS createdAt,
    m.user_id IS NOT NULL AS joined, m.joined_at AS joinedAt FROM leagues l
    LEFT JOIN league_members m ON m.league_id = l.id AND m.user_id = ?
    ORDER BY m.user_id IS NULL, l.migration_round IS NULL, m.joined_at, l.id`).bind(userId).all();
  return results.map(league => league.id === retiredLeagueId ? { ...league, retiredFrom: leagueRetirementRound } : league);
}

export function leagueById(db, userId, id) {
  return db.prepare(`SELECT l.id, l.created_at AS createdAt, m.user_id IS NOT NULL AS joined FROM leagues l
    LEFT JOIN league_members m ON m.league_id = l.id AND m.user_id = ? WHERE l.id = ?`).bind(userId, id).first();
}

export async function leagueFor(db, userId, id) {
  return db.prepare(`SELECT l.id, l.name, l.capacity, l.created_at AS createdAt
    FROM league_members m JOIN leagues l ON l.id = m.league_id WHERE m.user_id = ? AND (? IS NULL OR l.id = ?) AND l.id <> ?
    ORDER BY l.migration_round IS NULL, m.joined_at, l.id LIMIT 1`).bind(userId, id, id, retiredLeagueId).first();
}

export async function leagueRoster(db, id) {
  const { results } = await db.prepare(`SELECT u.id, u.username AS name FROM league_members m
    JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL WHERE m.league_id = ?`).bind(id).all();
  return results;
}

export async function inviteLeague(db, userId, input) {
  const code = typeof input === 'string' ? input.trim() : '';
  if (!/^[A-Za-z]{6}$/.test(code)) return null;
  return db.prepare(`SELECT l.id, l.name, l.capacity,
    EXISTS (SELECT 1 FROM league_members WHERE league_id = l.id AND user_id = ?) AS joined,
    (SELECT COUNT(*) FROM league_members m JOIN users u ON u.id = m.user_id
      WHERE m.league_id = l.id AND u.deleted_at IS NULL) AS size
    FROM leagues l WHERE l.code = ? AND l.id <> ?`).bind(userId, code.toUpperCase(), retiredLeagueId).first();
}

export async function joinLeague(db, userId, leagueId) {
  return db.prepare(`INSERT INTO league_members (league_id, user_id, joined_at)
    SELECT l.id, ?, ? FROM leagues l WHERE l.id = ? AND l.id <> ?
      AND EXISTS (SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL)
      AND (l.capacity IS NULL OR (SELECT COUNT(*) FROM league_members m
        JOIN users u ON u.id = m.user_id WHERE m.league_id = l.id AND u.deleted_at IS NULL) < l.capacity)
      AND (l.migration_round IS NULL OR NOT EXISTS (
        SELECT 1 FROM league_members m JOIN leagues old ON old.id = m.league_id
        WHERE m.user_id = ? AND old.migration_round IS NOT NULL))
    ON CONFLICT DO NOTHING`).bind(userId, Date.now(), leagueId, retiredLeagueId, userId, userId).run();
}

export function leagueSubmissions(leagueId) {
  return leagueId
    ? { table: 'league_submissions', scope: 'AND league_id = ? AND excluded = 0', args: [leagueId] }
    : { table: 'submissions', scope: '', args: [] };
}
