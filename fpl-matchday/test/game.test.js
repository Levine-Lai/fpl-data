import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultPicks, scoreRound, validPicks } from '../server/game.js';
import { releaseAfter, sealPicks } from '../seal.js';
import { validCiphertext } from '../server/timelock.js';
import { roundTime } from 'tlock-js';
import { beaconInfo } from '../seal.js';

const snapshot = {
  fixtures: [{ id: 101, teams: [1, 2] }, { id: 102, teams: [1, 3] }],
  players: [
    { id: 2, team: 1, ownership: 40, autoEligible: true },
    { id: 3, team: 2, ownership: 40, autoEligible: true },
    { id: 4, team: 3, ownership: 67, autoEligible: false },
    { id: 5, team: 3, ownership: 32, autoEligible: true },
  ],
};
const members = ['a', 'b', 'c'].map(id => ({ id, name: id }));

test('auto-select by eligible ownership, break equal percentages by FPL ID', () => {
  assert.deepEqual(defaultPicks(snapshot), { 101: 2, 102: 2 });
  assert.deepEqual(validPicks({ 101: 5, 102: 2, 109: 2 }, snapshot), { 102: 2 });
});

test('half of substitute points goes to the third entry in addition to their own pick', () => {
  const picks = { a: { 101: 2, 102: 2 }, b: { 101: 2, 102: 5 }, c: { 101: 3, 102: 5 } };
  const results = { 101: { points: { 2: { base: 3, sub: true }, 3: { base: 6 } } }, 102: { points: { 2: { base: 1 }, 5: { base: -2, sub: true } } } };
  const { totals, matches } = scoreRound(snapshot, members, picks, results);
  assert.deepEqual(totals, [{ name: 'c', points: 25 }, { name: 'a', points: 4 }, { name: 'b', points: -8 }]);
  assert.equal(matches[0].entries[2].bonus, 9);
  assert.equal(matches[1].entries[0].earned, 4);
});

test('empty slots auto-pick, triple picks void positive points and postponed fixtures void all scores', () => {
  const results = { 101: { points: { 2: { base: 4 } } }, 102: { void: true } };
  const { matches, totals } = scoreRound(snapshot, members, { a: { 101: 2 } }, results);
  assert.deepEqual(matches[0].entries.map(entry => entry.auto), [false, true, true]);
  assert.equal(matches[1].void, true);
  assert(totals.every(entry => entry.points === 0));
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
