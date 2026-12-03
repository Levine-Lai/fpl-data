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
  const totals = members.map(member => ({ name: member.name, points: 0 }));
  const matches = snapshot.fixtures.map(fixture => {
    const result = matchResults[fixture.id];
    const entries = members.map((member, index) => ({
      name: member.name,
      player: submissions[index][fixture.id] ?? defaults[fixture.id],
      auto: submissions[index][fixture.id] === undefined,
      earned: 0,
      bonus: 0,
      from: null,
    }));

    if (result?.points && !result.void && members.length === 3) {
      const chosen = new Map();
      for (const entry of entries) {
        if (entry.player === null) continue;
        const selectors = chosen.get(entry.player) ?? [];
        selectors.push(entry);
        chosen.set(entry.player, selectors);
      }
      for (const [player, selectors] of chosen) {
        const points = result.points[player]?.base ?? 0;
        const quarters = points * (points > 0 && result.points[player]?.sub ? 6 : 4);
        if (quarters < 0 || selectors.length === 1) {
          for (const entry of selectors) entry.earned += quarters;
        } else if (quarters > 0 && selectors.length === 2) {
          const recipient = entries.find(entry => entry.player !== player);
          recipient.bonus += quarters / 2;
          recipient.from = player;
        }
      }
    }
    entries.forEach((entry, index) => {
      totals[index].points += entry.earned + entry.bonus;
    });
    return { fixture: fixture.id, entries, void: result?.void ?? false, scored: Boolean(result?.points) || Boolean(result?.void) };
  });
  return { totals: totals.toSorted((a, b) => b.points - a.points), matches };
}
