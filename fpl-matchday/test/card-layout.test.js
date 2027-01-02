import assert from 'node:assert/strict';
import test from 'node:test';
import { cardLettering, cardPosition } from '../src/card-layout.js';
import labels from '../src/card-portrait-labels.json' with { type: 'json' };
import clubs from '../src/album-roster.json' with { type: 'json' };

test('card positions prefer the earned FPL role and fall back to the listed position', () => {
  for (const [index, full, short] of [[1, 'Goalkeeper', 'GK'], [2, 'Defender', 'DEF'],
    [3, 'Midfielder', 'MID'], [4, 'Forward', 'FWD']]) {
    assert.equal(cardPosition(index, 'MIDFIELDER'), short);
    assert.equal(cardPosition(String(index)), short);
    assert.equal(cardPosition(null, full), short);
    assert.equal(cardPosition(short), short);
  }
  assert.equal(cardPosition('GKP'), 'GK');
  assert.equal(cardPosition(undefined, 'DEFENDER', 'WINGER'), 'DEF');
  assert.equal(cardPosition(null, undefined), '');
});

test('regular, special and earned cards use exactly the same footer for each club', () => {
  for (const { name } of clubs) {
    const inputs = { club: name, position: 'FWD', given: 'Nicolas', surname: 'Jackson', logo: 'logo.png' };
    const footer = options => cardLettering({ ...inputs, ...options }).match(/<g class="card-footer">[\s\S]+/)[0];
    assert.equal(footer({}), footer({ special: true }));
    assert.equal(footer({}), footer({ event: 18 }));
    assert.notEqual(footer({}), footer({ position: 'GK' }));
    assert.notEqual(footer({}), footer({ club: name + ' City' }));
  }
});

test('all current card names render as outlines, independent of device fonts', () => {
  for (const player of Object.values(labels.players)) {
    const position = cardPosition(player.position);
    assert(position);
    for (const special of [false, true]) {
      const svg = cardLettering({ ...player, special, club: 'Crystal Palace', position, logo: 'logo.png', event: 38 });
      assert(!/<text|NaN|Infinity/.test(svg), player.surname);
    }
  }
});
