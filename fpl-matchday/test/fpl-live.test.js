import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmedRound, pointsForRound } from '../server/fpl.js';
import { scoreRound } from '../server/game.js';

const now = Date.now();
const kickoff = new Date(now - 45 * 60_000).toISOString();
const event = { id: 12, finished: false, data_checked: false };
const snapshot = {
  fixtures: [{ id: 101, teams: [1, 2], kickoff }, { id: 102, teams: [1, 3], kickoff }],
  players: [{ id: 1, team: 1 }, { id: 2, team: 2 }, { id: 3, team: 3 }],
};
const interested = new Set([1, 2]);
const line = (fixture, points, minutes = 45) => ({ fixture, stats: [{ identifier: 'minutes', value: minutes, points }] });
const player = (id, starts, ...explain) => ({ id, stats: { starts }, explain });
const schedule = (...fixtures) => ({ fetchedAt: now, fixtures });
const response = data => Response.json(data, { headers: { Age: '20' } });

test('wait for kickoff, then count live fixture points even if fixture flags lag', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => response({ elements: [
    player(1, 1, line(101, 4), line(102, 0, 0)),
    player(2, 0, line(101, -2, 12)),
  ] }));
  const future = new Date(now + 30 * 60_000).toISOString();
  const pending = await pointsForRound(schedule({ id: 101, event: 12, kickoff_time: future }), event, snapshot, interested);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(pending.matches[101].status, 'pending');

  const live = await pointsForRound(schedule({ id: 101, event: 12 }, { id: 102, event: 12, kickoff_time: future }), event, snapshot, interested);
  assert.equal(live.matches[101].status, 'live');
  assert.equal(live.matches[101].points[1].base, 4);
  assert.deepEqual(live.matches[101].points[2], { base: -2, sub: true });
  assert.equal(live.matches[102].points, undefined);
  assert(live.sourceAt <= Date.now() - 20_000);
  assert.equal(confirmedRound({ ...event, finished: true, data_checked: true }, snapshot, live.matches), false);
});

test('officially finished fixtures without scoring rows stay provisional and postponed fixtures are void', async t => {
  let elements = [];
  t.mock.method(globalThis, 'fetch', async () => response({ elements }));
  const fixtures = schedule({ id: 101, event: 12, finished: true }, { id: 102, event: null });
  const checked = { ...event, finished: true, data_checked: true };
  const missing = await pointsForRound(fixtures, checked, snapshot, interested);
  assert.equal(missing.matches[101].points, undefined);
  assert.deepEqual(missing.matches[102], { void: true });
  assert.equal(confirmedRound(checked, snapshot, missing.matches), false);
  elements = [player(1, 1, line(101, 5, 90))];
  const ready = await pointsForRound(fixtures, checked, snapshot, interested);
  assert.equal(confirmedRound(event, snapshot, ready.matches), false);
  assert.equal(confirmedRound(checked, snapshot, ready.matches), true);
});

test('a double gameweek shows base points until individual starts are known', async t => {
  let history = [];
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('/live/')
    ? response({ elements: [player(1, 1, line(101, 8, 20), line(102, 4, 90))] }) : response({ history }));
  const fixtures = schedule({ id: 101, event: 12, finished: true }, { id: 102, event: 12, finished: true });
  const checked = { ...event, finished: true, data_checked: true };
  const score = data => scoreRound(snapshot, [{ id: 'a', name: 'A' }], { a: { 101: 1, 102: 1 } }, data.matches);
  const pending = await pointsForRound(fixtures, checked, snapshot, interested);
  assert.equal(score(pending).matches[0].entries[0].choice.subPending, true);
  assert.equal(score(pending).totals[0].points, 48);
  assert.equal(confirmedRound(checked, snapshot, pending.matches), false);
  history = [{ fixture: 102, starts: 1, minutes: 90 }];
  const ready = await pointsForRound(fixtures, checked, snapshot, interested);
  assert.equal(ready.matches[101].points[1].sub, true);
  assert.equal(ready.matches[102].points[1].sub, false);
  assert.equal(score(ready).totals[0].points, 64);
  assert.equal(confirmedRound(checked, snapshot, ready.matches), true);
});
