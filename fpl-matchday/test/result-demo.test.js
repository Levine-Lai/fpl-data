import assert from 'node:assert/strict';
import { test } from 'node:test';
import demo from '../src/result-demo.js';

test('GW12 Demo uses the current scoring engine for ten labelled rule cases', () => {
  const { matches, totals } = demo.results;
  assert.deepEqual(matches.map(match => match.entries.map(entry => entry.points)), [
    [48, 0, 0, 52, 0],
    [272, 38, 38, 22, 22],
    [0, 0, 0, 0, 0],
    [200 / 3, 20, 20, 80 / 3, 248 / 3],
    [126, 14, 14, 14, 0],
    [60, 24, 24, 0, 0],
    [44 / 3, 44 / 3, 44 / 3, 0, 0],
    [10, 0, 0, -12, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ]);
  assert.equal(Object.keys(demo.demoCases).length, matches.length);
  assert.equal(matches[1].entries[0].bonusCapped, undefined);
  assert.equal(matches[1].entries[0].bonus, 60 * 4);
  assert.deepEqual(matches[1].shares.map(share => share.awarded), [152, 88]);
  assert.equal(matches[3].entries[4].capped, undefined);
  assert.equal(matches[4].entries[1].choice.boosted, true);
  assert.equal(matches[5].entries[0].bonusCapped, undefined);
  assert.deepEqual(matches[6].shares, []);
  assert.equal(matches[8].scored, false);
  assert.equal(matches[9].void, true);
  assert.equal(matches[4].entries[0].earned, 0);
  assert.equal(matches[4].entries[0].foilQualified, true);
  assert.equal(matches[5].entries[0].foilQualified, true);
  assert.equal(matches[8].entries.some(entry => entry.foilQualified), false);
  assert.equal(matches[9].entries.some(entry => entry.foilQualified), false);
  assert.deepEqual(totals.find(row => row.isSelf).exact, ['1792', '3']);
});
