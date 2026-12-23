import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultRules } from '../rules-content.js';
import { exampleMatch, examplePlayers } from '../src/rules-example.js';
import { ruleSections } from '../src/rules.js';

test('the public rules example uses ten picks, live scoring formulas and one foil', () => {
  const { entries, shares } = exampleMatch;
  assert.equal(entries.length, 10);
  assert.deepEqual(shares.map(({ count, divisor, awarded }) => [count, divisor, awarded / 4]),
    [[3, 5, 6.6], [2, 5, 3.6]]);
  assert.deepEqual(entries.slice(0, 5).map(entry => entry.points / 4), [11 / 3, 11 / 3, 11 / 3, 0, 0]);
  assert.deepEqual(entries.slice(5).map(entry => entry.points / 4), [11.2, 11.7, 24.2, 10.2, 13.2]);
  assert.equal(entries[8].earned, 0);
  assert.deepEqual(entries.filter(entry => entry.foilQualified).map(entry => examplePlayers.find(player => player.id === entry.player).name), ['Rice']);
});

test('rules preserve the copy and render a stacked fraction without a highlight', () => {
  const html = ruleSections(defaultRules, text => text.replaceAll('<', '&lt;'));
  assert.match(html, /<h2>细则：<\/h2><ol><li><strong>选人。<\/strong> 截止时间与 FPL 同步，每轮第一场比赛前90分钟/);
  assert.match(html, /<mark>一名球员<\/mark>/);
  assert.match(html, /class="rule-equation"><span class="rule-fraction"><span>撞选该球员的人数<\/span>.*本场独选玩家人数/);
  assert.doesNotMatch(html, /<mark>[^<]*撞选该球员的人数/);
  assert.doesNotMatch(html, /\{\{撞选公式\}\}/);
});
