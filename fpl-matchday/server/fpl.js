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
    fixturesAt: fixtureData.sourceAt,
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
  const matches = {};
  const candidates = new Set();
  for (const fixture of snapshot.fixtures) {
    const current = fixtures.get(fixture.id);
    if (!current) continue;
    if (current.event !== event.id) {
      matches[fixture.id] = { void: true };
      continue;
    }
    const kickoff = current.kickoff_time ?? fixture.kickoff;
    const status = current.finished ? 'finished' : current.finished_provisional ? 'provisional' : current.started ? 'live' : 'pending';
    matches[fixture.id] = { status, kickoff };
    if (status !== 'pending' || Date.parse(kickoff) <= schedule.fetchedAt) candidates.add(fixture.id);
  }
  if (!candidates.size) return { matches, sourceAt: null };
  const { data, sourceAt } = await official(`event/${event.id}/live/`);
  if (!Array.isArray(data.elements)) throw new Error('FPL live scores unavailable');
  for (const player of data.elements) {
    for (const line of player.explain ?? []) {
      if (!candidates.has(line.fixture) || !line.stats?.some(stat => (stat.identifier === 'minutes' && stat.value > 0) || stat.points)) continue;
      const match = matches[line.fixture];
      match.points ??= {};
      if (match.status === 'pending') match.status = 'live';
    }
  }
  const selected = data.elements.filter(player => interested.has(player.id));
  for (let offset = 0; offset < selected.length; offset += 5) {
    await Promise.all(selected.slice(offset, offset + 5).map(async player => {
      const lines = (player.explain ?? []).filter(line => matches[line.fixture]?.points && Array.isArray(line.stats));
      if (!lines.length) return;
      const started = await startingFixtures(player);
      for (const line of lines) {
        const starts = started.get(line.fixture);
        matches[line.fixture].points[player.id] = {
          base: line.stats.reduce((sum, stat) => sum + (Number.isFinite(stat.points) ? stat.points : 0), 0),
          sub: played(line) ? (starts === undefined ? null : !starts) : false,
        };
      }
    }));
  }
  return { matches, sourceAt: Object.values(matches).some(match => match.points) ? sourceAt : null };
}

function played(line) {
  return line.stats?.some(stat => stat.identifier === 'minutes' && stat.value > 0);
}

async function startingFixtures(player) {
  const appearances = (player.explain ?? []).filter(played).map(line => line.fixture);
  const starts = player.stats?.starts;
  if (starts === 0 || starts === appearances.length) return new Map(appearances.map(id => [id, starts !== 0]));
  const history = new Map();
  if (!appearances.length) return history;
  try {
    const summary = await official(`element-summary/${player.id}/`);
    for (const match of summary.data.history) {
      if (appearances.includes(match.fixture) && (match.starts === 0 || match.starts === 1) && match.minutes > 0) {
        history.set(match.fixture, Boolean(match.starts));
      }
    }
  } catch { /* Live points can still be shown while FPL confirms individual starts. */ }
  const remaining = appearances.filter(id => !history.has(id));
  const remainingStarts = starts - [...history.values()].filter(Boolean).length;
  if (remainingStarts === 0 || remainingStarts === remaining.length) {
    for (const id of remaining) history.set(id, remainingStarts !== 0);
  }
  return history;
}

export function confirmedRound(event, snapshot, matches, interested) {
  return Boolean(event.finished && event.data_checked && snapshot.fixtures.every(({ id }) => {
    const match = matches[id];
    return match?.void || (match?.status === 'finished' && match.points &&
      Object.entries(match.points).every(([player, line]) => (interested && !interested.has(Number(player))) || line.sub !== null || line.base === 0));
  }));
}
