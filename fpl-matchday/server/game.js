import { addScore, compareScore, serializeScore } from './score-math.js';
import { roundOrder } from '../round-id.js';

export const fixturePointLimit = 20;
export const collisionBarrierStart = '2026-16';
export const proportionalScoringStart = '2026-17';
export const foilThreshold = 15;
const collisionBarrierPoints = 10;
export const collisionBonusLimit = 10;
const quarterPointLimit = fixturePointLimit * 4;

export function validPicks(input, snapshot) {
  const { fixtures, players } = snapshot;
  const clubs = new Map(fixtures.map(fixture => [String(fixture.id), fixture.teams]));
  const eligible = new Map(players.map(player => [player.id, player.team]));
  const picks = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return picks;
  for (const [fixture, player] of Object.entries(input)) {
    if (Number.isInteger(player) && clubs.get(fixture)?.includes(eligible.get(player))) {
      picks[fixture] = player;
    }
  }
  return picks;
}

export function scoreRound(snapshot, members, sealed, matchResults, roundId = '') {
  const collisionBarrier = roundOrder(roundId) >= roundOrder(collisionBarrierStart);
  const proportional = roundOrder(roundId) >= roundOrder(proportionalScoringStart);
  const submissions = members.map(member => validPicks(sealed[member.id], snapshot));
  const totals = members.map(member => ({ id: member.id, name: member.name, sum: [0n, 1n] }));
  const matches = snapshot.fixtures.map(fixture => {
    const result = matchResults[fixture.id];
    const entries = members.map((member, index) => ({
      name: member.name,
      player: submissions[index][fixture.id] ?? null,
      earned: 0,
      bonus: 0,
      points: 0,
      choice: null,
    }));
    const shares = [];

    if (result?.points && !result.void) {
      const chosen = new Map();
      for (const entry of entries) {
        if (entry.player === null) continue;
        const selectors = chosen.get(entry.player) ?? [];
        selectors.push(entry);
        chosen.set(entry.player, selectors);
      }
      const divisor = [...chosen.values()].filter(selectors => selectors.length === 1).length;
      for (const [player, selectors] of chosen) {
        const line = result.points[player];
        const base = line?.base ?? 0;
        const boosted = line?.sub === true;
        const points = base * (boosted ? 6 : 4);
        const source = { player, base, boosted, points, count: selectors.length };
        const barrierBroken = collisionBarrier && selectors.length > 1 && points >= collisionBarrierPoints * 4;
        if (barrierBroken) source.barrierBroken = true;
        if (line?.sub === null && base !== 0) source.subPending = true;
        for (const entry of selectors) {
          entry.choice = source;
          if (selectors.length === 1) entry.earned = points;
          if (barrierBroken) entry.earned = points / selectors.length;
        }
        if (selectors.length > 1 && points !== 0 && divisor > 0) {
          shares.push(proportional
            ? { ...source, divisor, awarded: points * selectors.length / divisor }
            : collisionBarrier
            ? { ...source, awarded: points }
            : { ...source, divisor });
        }
      }
      const shared = shares.reduce((sum, item) => sum + (proportional ? item.points * item.count : item.points), 0);
      const bonusPool = collisionBarrier && !proportional ? Math.min(shared, collisionBonusLimit * 4) : shared;
      entries.forEach((entry, index) => {
        const eligible = entry.choice?.count === 1;
        const parts = eligible ? (collisionBarrier && !proportional ? 1 : divisor) : entry.choice?.barrierBroken ? entry.choice.count : 1;
        if (eligible) {
          entry.bonus = bonusPool / parts;
          if (bonusPool < shared) entry.bonusCapped = true;
        }
        const raw = entry.choice?.barrierBroken ? entry.choice.points : entry.earned * parts + (eligible ? bonusPool : 0);
        const limit = quarterPointLimit * parts;
        const numerator = proportional ? raw : Math.min(raw, limit);
        entry.points = numerator / parts;
        if (proportional && eligible && numerator >= foilThreshold * 4 * parts) entry.foilQualified = true;
        if (numerator < raw) entry.capped = true;
        totals[index].sum = addScore(totals[index].sum, [BigInt(numerator), BigInt(parts)]);
      });
    }
    return { fixture: fixture.id, status: result?.status, kickoff: result?.kickoff, entries, shares, void: result?.void ?? false, scored: Boolean(result?.points) || Boolean(result?.void) };
  });
  return {
    ruleset: 'open',
    totals: totals.toSorted((a, b) => compareScore(b.sum, a.sum)).map(({ id, name, sum }) => ({ id, name, ...serializeScore(sum) })),
    matches,
  };
}
