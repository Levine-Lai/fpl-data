const base = 'https://fantasy.premierleague.com/api/';

async function official(path) {
  const response = await fetch(base + path, { headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`FPL ${path}: ${response.status}`);
  const data = await response.json();
  const age = Number(response.headers.get('Age') ?? 0);
  const responseTime = Date.parse(response.headers.get('Date') ?? '');
  const fetched = Date.now();
  const sourceAt = Math.min(fetched, Number.isFinite(responseTime) ? responseTime : fetched, fetched - (Number.isFinite(age) ? age : 0) * 1000);
  return { data, sourceAt, fetched };
}

export async function loadSchedule() {
  const [boot, fixtureData] = await Promise.all([official('bootstrap-static/'), official('fixtures/')]);
  const { data: { events, teams, elements }, sourceAt } = boot;
  return {
    events,
    season: new Date(events[0].deadline_time).getUTCFullYear(),
    fixtures: fixtureData.data,
    fetchedAt: Math.max(boot.fetched, fixtureData.fetched),
    sourceAt,
    teams: teams.map(team => ({ id: team.id, name: team.name, short: team.short_name, code: team.code })),
    players: elements.filter(player => player.can_select === true && !player.removed && !player.special).map(player => ({
      id: player.id,
      code: player.code,
      team: player.team,
      name: player.web_name,
      fullName: [player.first_name, player.second_name].join(' '),
      position: player.element_type,
      ownership: Number(player.selected_by_percent) || 0,
      status: player.status,
      autoEligible: ['a', 'd'].includes(player.status),
    })),
  };
}

export function roundSnapshot(schedule, event) {
  return {
    teams: schedule.teams,
    players: schedule.players,
    fixtures: schedule.fixtures.filter(fixture => fixture.event === event.id && fixture.kickoff_time)
      .map(fixture => ({ id: fixture.id, teams: [fixture.team_h, fixture.team_a], kickoff: fixture.kickoff_time }))
      .toSorted((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff) || a.id - b.id),
  };
}

export async function pointsForRound(schedule, event, snapshot, interested) {
  const fixtures = new Map(schedule.fixtures.map(fixture => [fixture.id, fixture]));
  const results = {};
  for (const fixture of snapshot.fixtures) {
    const current = fixtures.get(fixture.id);
    if (current && current.event !== event.id) results[fixture.id] = { void: true };
    else if (current?.finished || current?.finished_provisional) results[fixture.id] = { points: {} };
  }
  if (!Object.values(results).some(result => result.points)) return results;
  const { data } = await official(`event/${event.id}/live/`);
  for (const player of data.elements) {
    if (!interested.has(player.id)) continue;
    const played = player.explain.filter(line => line.stats.some(stat => stat.identifier === 'minutes' && stat.value > 0));
    const lines = player.explain.filter(line => results[line.fixture]?.points);
    if (!lines.length) continue;
    let history;
    if (played.length > 1 && player.stats.starts > 0 && player.stats.starts < played.length) {
      const summary = await official(`element-summary/${player.id}/`);
      history = new Map(summary.data.history.map(match => [match.fixture, match]));
    }
    for (const line of lines) {
      const minutes = line.stats.find(stat => stat.identifier === 'minutes')?.value ?? 0;
      const starts = history?.get(line.fixture)?.starts;
      if (history && minutes > 0 && starts === undefined) throw new Error('FPL fixture starts unavailable');
      results[line.fixture].points[player.id] = {
        base: line.stats.reduce((sum, stat) => sum + stat.points, 0),
        sub: minutes > 0 && (history ? starts === 0 : Number(player.stats.starts) === 0),
      };
    }
  }
  return results;
}
