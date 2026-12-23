import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRound, validPicks } from '../server/game.js';
import { addScore, compareScore, deserializeScore } from '../server/score-math.js';
import { releaseAfter, sealPicks } from '../seal.js';
import { validCiphertext } from '../server/timelock.js';
import { roundTime } from 'tlock-js';
import { beaconInfo } from '../seal.js';

const snapshot = {
  fixtures: [{ id: 101, teams: [1, 2] }, { id: 102, teams: [1, 3] }],
  players: [
    { id: 2, team: 1, ownership: 40 },
    { id: 3, team: 2, ownership: 40 },
    { id: 4, team: 3, ownership: 67 },
    { id: 5, team: 3, ownership: 32 },
  ],
};
const members = ['a', 'b', 'c'].map(id => ({ id, name: id }));

test('accept only players on teams in the specified fixture', () => {
  assert.deepEqual(validPicks({ 101: 5, 102: 2, 109: 2 }, snapshot), { 102: 2 });
});

test('one unique pick gets all the collided points, including negatives and substitute boosts', () => {
  const picks = { a: { 101: 2, 102: 2 }, b: { 101: 2, 102: 5 }, c: { 101: 3, 102: 5 } };
  const results = { 101: { points: { 2: { base: 3, sub: true }, 3: { base: 6 } } }, 102: { points: { 2: { base: 1 }, 5: { base: -2, sub: true } } } };
  const { totals, matches } = scoreRound(snapshot, members, picks, results);
  assert.deepEqual(totals.map(({ name, points }) => [name, points]), [['c', 42], ['b', 0], ['a', -8]]);
  assert.deepEqual(matches[0].shares, [{ player: 2, base: 3, boosted: true, points: 18, count: 2, divisor: 1 }]);
  assert.deepEqual(matches[1].shares, [{ player: 5, base: -2, boosted: true, points: -12, count: 2, divisor: 1 }]);
  assert.equal(matches[1].entries[0].bonus, -12);
  assert.equal(matches[1].entries[1].earned, 0);
});

test('cap each fixture after signed shares and keep exact gameweek totals', () => {
  const five = [...members, { id: 'd', name: 'd' }, { id: 'e', name: 'e' }];
  const expanded = { ...snapshot, players: [...snapshot.players, { id: 6, team: 1 }, { id: 7, team: 1 }] };
  const picks = {
    a: { 101: 2 }, b: { 101: 2 }, c: { 101: 3, 102: 5 }, d: { 101: 6 }, e: { 101: 7, 102: 4 },
  };
  const { totals, matches } = scoreRound(expanded, five, picks, {
    101: { points: { 2: { base: 4 }, 3: { base: 19 }, 6: { base: 18 }, 7: { base: 20 } } },
    102: { points: { 4: { base: 20 }, 5: { base: -16, sub: true } } },
  });
  assert.deepEqual(matches[0].entries.map(({ points, capped }) => [points, !!capped]), [
    [0, false], [0, false], [80, true], [232 / 3, false], [80, true],
  ]);
  assert.equal(matches[1].entries[2].points, -96);
  assert.equal(matches[1].entries[4].capped, undefined);
  const scored = Object.fromEntries(totals.map(({ id, exact }) => [id, exact]));
  assert.deepEqual(scored, { a: ['0', '1'], b: ['0', '1'], c: ['-16', '1'], d: ['232', '3'], e: ['160', '1'] });
});

test('share the full score of a collided player before capping the recipient', () => {
  const picks = { a: { 101: 2 }, b: { 101: 2 }, c: { 101: 3 } };
  const { matches } = scoreRound(snapshot, members, picks, { 101: { points: { 2: { base: 16, sub: true }, 3: { base: -5 } } } });
  assert.equal(matches[0].shares[0].points, 96);
  assert.equal(matches[0].entries[2].points, 76);
});

test('every distinct collision is split once and exact fractions add across gameweeks', () => {
  const five = [...members, { id: 'd', name: 'd' }, { id: 'e', name: 'e' }];
  const expanded = {
    ...snapshot,
    players: [...snapshot.players, ...[6, 7, 8].map(id => ({ id, team: 1 }))],
  };
  const picks = {
    a: { 101: 2, 102: 2 }, b: { 101: 2, 102: 2 }, c: { 101: 3, 102: 6 },
    d: { 101: 7, 102: 6 }, e: { 101: 8, 102: 7 },
  };
  const { totals, matches } = scoreRound(expanded, five, picks, {
    101: { points: { 2: { base: 1 } } },
    102: { points: { 2: { base: -2 }, 6: { base: 3 }, 7: { base: 1 } } },
  });
  assert.deepEqual(matches[0].shares.map(({ player, divisor }) => [player, divisor]), [[2, 3]]);
  assert.deepEqual(matches[1].shares.map(({ player, points, divisor }) => [player, points, divisor]), [[2, -8, 1], [6, 12, 1]]);
  assert.deepEqual(matches[1].entries.map(({ earned, bonus }) => earned + bonus), [0, 0, 0, 0, 8]);
  assert.deepEqual(totals.find(({ id }) => id === 'c').exact, ['4', '3']);
  assert.deepEqual(totals[0].exact, ['28', '3']);
  const sum = addScore(deserializeScore(totals[0]), addScore([4n, 3n], [-2n, 3n]));
  assert.equal(compareScore(sum, [10n, 1n]), 0);
});

test('empty slots stay empty and cannot cause a collision or receive a share', () => {
  const results = { 101: { points: { 2: { base: 4 } } }, 102: { points: { 2: { base: -3 } } } };
  const { matches, totals } = scoreRound(snapshot, members, { a: { 101: 2, 102: 2 }, b: { 102: 2 }, c: {} }, results);
  assert.deepEqual(matches[0].entries.map(entry => entry.player), [2, null, null]);
  assert.deepEqual(matches[1].entries.map(entry => entry.player), [2, 2, null]);
  assert.deepEqual(matches[1].shares, []);
  assert.deepEqual(totals.map(entry => entry.points), [16, 0, 0]);
});

test('fully collided and postponed fixtures award zero points', () => {
  const picks = Object.fromEntries(members.map(({ id }) => [id, { 101: 2, 102: 5 }]));
  const { matches, totals } = scoreRound(snapshot, members, picks, { 101: { points: { 2: { base: 5 } } }, 102: { void: true } });
  assert.equal(matches[1].void, true);
  assert(totals.every(entry => entry.points === 0));
});

test('GW16 collision barrier uses boosted points for qualification and division', () => {
  const picks = { a: { 101: 2, 102: 2 }, b: { 101: 2, 102: 2 }, c: { 101: 3, 102: 4 } };
  const results = { 101: { points: { 2: { base: 7, sub: true }, 3: { base: 1 } } },
    102: { points: { 2: { base: 6, sub: true } } } };
  const { matches } = scoreRound(snapshot, members, picks, results, '2026-16');
  assert.deepEqual(matches[0].entries.map(entry => entry.points), [21, 21, 44]);
  assert.equal(matches[0].entries[0].choice.barrierBroken, true);
  assert.deepEqual(matches[1].entries.map(entry => entry.points), [0, 0, 36]);
  const exact = scoreRound(snapshot, members, picks, { 101: { points: { 2: { base: 10 } } } }, '2026-16');
  assert.deepEqual(exact.matches[0].entries.map(entry => entry.points), [20, 20, 40]);
  const prior = scoreRound(snapshot, members, picks, results, '2026-15');
  assert.deepEqual(prior.matches[0].entries.map(entry => entry.points), [0, 0, 46]);
});

test('GW16 caps each unique pick’s combined bonus after negative contributions', () => {
  const players = [...members, ...['d', 'e', 'f'].map(id => ({ id, name: id }))];
  const picks = { a: { 102: 2 }, b: { 102: 2 }, c: { 102: 4 }, d: { 102: 4 }, e: { 102: 5 }, f: { 102: 5 } };
  const expanded = { ...snapshot, players: [...snapshot.players, { id: 6, team: 3 }, { id: 7, team: 3 }] };
  picks.e[102] = 6;
  picks.f[102] = 7;
  const { matches } = scoreRound(expanded, players, picks, { 102: { points: { 2: { base: 12 }, 4: { base: -2 }, 6: { base: 3 }, 7: { base: 15 } } } }, '2026-16');
  assert.deepEqual(matches[1].shares.map(entry => entry.awarded), [48, -8]);
  assert.deepEqual(matches[1].entries.map(entry => entry.points), [24, 24, 0, 0, 52, 80]);
  assert.equal(matches[1].entries[4].bonus, 40);
  assert.equal(matches[1].entries[4].bonusCapped, undefined);
});

test('GW16 collision fractions stay exact even with no unique pick', () => {
  const picks = Object.fromEntries(members.map(({ id }) => [id, { 101: 2 }]));
  const { matches, totals } = scoreRound(snapshot, members, picks, { 101: { points: { 2: { base: 11 } } } }, '2026-16');
  assert.deepEqual(matches[0].shares, []);
  assert.deepEqual(totals.map(entry => entry.exact), [['44', '3'], ['44', '3'], ['44', '3']]);
});

test('GW17 checks the unrounded card threshold and keeps GW16 eligibility separate', () => {
  const entrants = Array.from({ length: 23 }, (_, id) => ({ id, name: String(id) }));
  const expanded = {
    ...snapshot,
    players: Array.from({ length: 22 }, (_, id) => ({ id: id + 2, team: 1 })),
  };
  const picks = Object.fromEntries(entrants.map(({ id }) => [id, { 101: id < 2 ? 2 : id + 1 }]));
  const results = { 101: { points: { 2: { base: 10 }, 3: { base: 14 }, 4: { base: 15 } } } };
  const entry = scoreRound(expanded, entrants, picks, results, '2026-17').matches[0].entries;
  assert.equal(entry[2].points, 1256 / 21);
  assert.equal((entry[2].points / 4).toFixed(1), '15.0');
  assert.equal(entry[2].foilQualified, undefined);
  assert.equal(entry[3].foilQualified, true);
  const old = scoreRound(expanded, entrants, picks, results, '2026-16').matches[0].entries;
  assert.equal(old[3].points, 80);
  assert.equal(old[3].foilQualified, undefined);
});

test('GW17 records full fixture scores above 20 for both unique and collided picks', () => {
  const picks = { a: { 101: 2 }, b: { 101: 2 }, c: { 101: 3 } };
  const results = { 101: { points: { 2: { base: 50 }, 3: { base: 1 } } } };
  const current = scoreRound(snapshot, members, picks, results, '2026-17');
  assert.deepEqual(current.matches[0].entries.map(entry => entry.points / 4), [25, 25, 101]);
  assert.deepEqual(current.matches[0].entries.map(entry => Boolean(entry.foilQualified)), [false, false, true]);
  assert.equal(current.matches[0].entries.some(entry => entry.capped), false);
  assert.equal(current.totals[0].points / 4, 101);
  const prior = scoreRound(snapshot, members, picks, results, '2026-16');
  assert.deepEqual(prior.matches[0].entries.map(entry => entry.points / 4), [20, 20, 11]);
});

test('envelope size hides picks and envelope must target the pinned chain and post-deadline round', async () => {
  const deadline = Date.now() + 60_000;
  const round = { id: '2026-14', deadline, releaseRound: releaseAfter(deadline) };
  const empty = await sealPicks({}, round, 'a');
  const filled = await sealPicks({ 101: 2, 102: 3 }, round, 'a');
  assert(roundTime(beaconInfo, round.releaseRound) > deadline);
  assert.equal(empty.length, filled.length);
  assert.notEqual(empty, filled);
  assert.equal(validCiphertext(filled, round.releaseRound), true);
  assert.equal(validCiphertext(filled, round.releaseRound - 1), false);
  await assert.rejects(sealPicks({}, { ...round, releaseRound: round.releaseRound - 1 }, 'a'), /封存时间/);
});
