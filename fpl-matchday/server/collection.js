import { fixturePointLimit } from './game.js';

export async function saveCollectionRoster(db, schedule) {
  const { teams, players, season, sourceAt } = schedule;
  await db.prepare(`INSERT INTO collection_roster VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET source_at = excluded.source_at, roster = excluded.roster
    WHERE excluded.source_at > collection_roster.source_at`)
    .bind(sourceAt, JSON.stringify({ season, teams, players })).run();
}

export function earnedCards(rows) {
  const cards = new Map();
  for (const row of rows) {
    const snapshot = JSON.parse(row.snapshot);
    const player = snapshot.players.find(player => player.id === row.player);
    const match = snapshot.fixtures.find(fixture => fixture.id === row.fixture);
    if (!player || !match) continue;
    const teams = match.teams.map(id => snapshot.teams.find(team => team.id === id));
    const club = teams.find(team => team?.id === player.team);
    if (!club) continue;
    const id = `${row.round}-${row.fixture}-${player.code}`;
    if (!cards.has(id)) cards.set(id, {
      id, player, club, teams, event: row.event, season: Number(row.round.split('-')[0]),
      kickoff: row.kickoff ?? match.kickoff, points: (row.points ?? fixturePointLimit * 4) / 4,
    });
  }
  return [...cards.values()];
}

export async function collectEarnedCards(db, userId) {
  const { results } = await db.prepare(`WITH finalized AS (
      SELECT id AS round, event, snapshot, members, results FROM rounds WHERE final = 1 AND results IS NOT NULL
      UNION ALL
      SELECT r.id, r.event, r.snapshot, lr.members, lr.results FROM league_rounds lr JOIN rounds r ON r.id = lr.round_id
      WHERE lr.final = 1 AND lr.results IS NOT NULL
    )
    SELECT round, event, snapshot, json_extract(match.value, '$.fixture') AS fixture,
      json_extract(match.value, '$.kickoff') AS kickoff,
      json_extract(match.value, '$.entries[' || member.key || '].player') AS player,
      json_extract(match.value, '$.entries[' || member.key || '].points') AS points
    FROM finalized, json_each(members) AS member, json_each(finalized.results, '$.scoreboard.matches') AS match
    WHERE json_extract(member.value, '$.id') = ?
      AND json_extract(match.value, '$.scored') = 1 AND COALESCE(json_extract(match.value, '$.void'), 0) = 0
      AND (json_extract(match.value, '$.entries[' || member.key || '].foilQualified') = 1
        OR json_extract(match.value, '$.entries[' || member.key || '].points') = ?)
      AND json_extract(match.value, '$.entries[' || member.key || '].player') IS NOT NULL
      AND COALESCE(json_extract(match.value, '$.entries[' || member.key || '].choice.count'), 1) = 1
    ORDER BY substr(round, 1, 4) DESC, event DESC, kickoff DESC, fixture DESC`).bind(userId, fixturePointLimit * 4).all();
  return earnedCards(results);
}

export async function readCollectionRoster(db) {
  const current = await db.prepare('SELECT roster FROM collection_roster WHERE id = 1').first();
  if (current) return JSON.parse(current.roster);
  const fallback = await db.prepare('SELECT id, snapshot FROM rounds ORDER BY snapshot_at DESC LIMIT 1').first();
  return fallback ? { ...JSON.parse(fallback.snapshot), season: Number(fallback.id.split('-')[0]) } : null;
}

export async function accountCollection(db, userId) {
  const [roster, cards] = await Promise.all([readCollectionRoster(db), collectEarnedCards(db, userId)]);
  return { roster, cards };
}
