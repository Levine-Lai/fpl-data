import { addScore, compareScore, serializeScore } from './score-math.js';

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

export function defaultPicks(snapshot) {
  const ranked = snapshot.players
    .filter(player => player.autoEligible)
    .toSorted((a, b) => b.ownership - a.ownership || a.id - b.id);
  return Object.fromEntries(snapshot.fixtures.map(fixture => [
    fixture.id, ranked.find(player => fixture.teams.includes(player.team))?.id ?? null,
  ]));
}

export function scoreRound(snapshot, members, sealed, matchResults) {
  const defaults = defaultPicks(snapshot);
  const submissions = members.map(member => validPicks(sealed[member.id], snapshot));
  const totals = members.map(member => ({ id: member.id, name: member.name, sum: [0n, 1n] }));
  const matches = snapshot.fixtures.map(fixture => {
    const result = matchResults[fixture.id];
    const entries = members.map((member, index) => ({
      name: member.name,
      player: submissions[index][fixture.id] ?? defaults[fixture.id],
      auto: submissions[index][fixture.id] === undefined,
      earned: 0,
      bonus: 0,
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
        const base = result.points[player]?.base ?? 0;
        const boosted = base > 0 && Boolean(result.points[player]?.sub);
        const points = base * (boosted ? 6 : 4);
        const source = { player, base, boosted, points, count: selectors.length };
        for (const entry of selectors) {
          entry.choice = source;
          if (selectors.length === 1) entry.earned = points;
        }
        if (selectors.length > 1 && points !== 0 && divisor > 0) shares.push({ ...source, divisor });
      }
      const shared = shares.reduce((sum, item) => sum + item.points, 0);
      entries.forEach((entry, index) => {
        const eligible = entry.choice?.count === 1;
        const parts = eligible ? divisor : 1;
        if (eligible) entry.bonus = shared / divisor;
        const numerator = entry.earned * parts + (eligible ? shared : 0);
        totals[index].sum = addScore(totals[index].sum, [BigInt(numerator), BigInt(parts)]);
      });
    }
    return { fixture: fixture.id, entries, shares, void: result?.void ?? false, scored: Boolean(result?.points) || Boolean(result?.void) };
  });
  return {
    ruleset: 'open',
    totals: totals.toSorted((a, b) => compareScore(b.sum, a.sum)).map(({ id, name, sum }) => ({ id, name, ...serializeScore(sum) })),
    matches,
  };
}
