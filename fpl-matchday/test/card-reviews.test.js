import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { reviewFor, reviewStatus, selectedVersion, updateReview } from '../src/card-reviews.js';

const versions = [{ file: 'one.webp' }, { file: 'two.webp', legacy: true }, { file: 'new.webp' }];

test('workbench portraits have local artwork and any required photo cutout', () => {
  const read = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  const full = JSON.parse(read('card-portrait-index.json'));
  const foil = JSON.parse(read('portrait-foil-index.json'));
  const labels = JSON.parse(read('card-portrait-labels.json'));
  const extra = JSON.parse(read('card-extra-portraits.json'));
  const clips = read('media/card-portrait-clips.svg');
  const folder = new URL(`../public/portraits-extra/${extra.season}/`, import.meta.url);
  const sources = JSON.parse(readFileSync(new URL('sources.json', folder), 'utf8'));
  assert(existsSync(new URL('../src/media/card-player-default.webp', import.meta.url)));
  const check = file => assert(existsSync(new URL(file, folder)), 'Missing card image ' + file);
  assert.equal(full.season, extra.season);
  assert.equal(String(full.season), labels.season);
  for (const code of Object.keys(labels.players)) {
    assert(full.assets[code] || foil.assets[code] || extra.players[code], 'Missing regular portrait ' + code);
  }
  for (const file of Object.values(full.assets)) check(file);
  for (const file of Object.values(foil.assets)) {
    assert(existsSync(new URL('../public/portraits-foil/' + file, import.meta.url)), 'Missing foil portrait ' + file);
  }
  for (const [code, photo] of Object.entries(extra.players)) {
    assert.notEqual(photo.style, 'head', 'Head-only portraits are not suitable for cards');
    if (photo.style === 'default') {
      assert(!photo.file && !sources[code], 'Anonymous portraits must not reference an individual photo');
      continue;
    }
    check(photo.file);
    if (photo.standardFile) check(photo.standardFile);
    if (photo.style === 'studio') {
      assert(sources[code]?.source && sources[code].image);
      const { width, left, top } = photo.crop;
      assert([width, left, top].every(Number.isFinite) && width > 0);
    }
    if (photo.cutout || ['group', 'photo'].includes(photo.style)) assert(clips.includes(`id="portrait-${code}"`));
  }
});

test('legacy reviews and adjustments stay attached to the art the reviewer actually saw', () => {
  const reviewed = reviewFor({ x: -2, status: 'approved' }, versions);
  assert.equal(selectedVersion(versions, reviewed).file, 'two.webp');
  assert.equal(reviewed.byFile['two.webp'].x, -2);
  assert.equal(reviewStatus(reviewed, 'new.webp'), 'review');
  const draft = reviewFor({ y: 11, status: 'revise' }, versions);
  assert.equal(selectedVersion(versions, draft).file, 'new.webp');
  assert.equal(reviewStatus(draft, 'two.webp'), 'revise');
  assert.equal(reviewFor({ status: 'approved' }, [versions[0]]).final, 'one.webp');
});

test('preview, per-version edits and new editions preserve the final until explicitly replaced', () => {
  const first = updateReview(reviewFor(null, versions), 'one.webp', { scale: 87 }, 'approved');
  assert.equal(selectedVersion(versions, first, 'two.webp').file, 'two.webp');
  const next = updateReview(first, 'two.webp', { scale: 120 }, 'revise');
  assert.equal(selectedVersion([...versions, { file: 'four.webp' }], next).file, 'one.webp');
  assert.equal(next.byFile['one.webp'].scale, 87);
  const changed = updateReview(next, 'two.webp', { scale: 120 }, 'approved');
  assert.equal(reviewStatus(changed, 'one.webp'), 'review');
  assert.equal(reviewStatus(changed, 'two.webp'), 'approved');
  assert.equal(updateReview(changed, 'two.webp', {}, 'review').final, null);
  assert.equal(selectedVersion(versions.slice(2), changed).file, 'new.webp');
});

test('every workbench layer belongs to one player and every illustrated version has a preview', () => {
  const read = file => JSON.parse(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'));
  const roster = read('card-workbench.json');
  const archives = read('card-versions.json');
  const path = new URL('../public/cards/layers/', import.meta.url);
  const files = new Set();
  const add = (name, preview = true) => {
    assert(!files.has(name), 'Duplicate drawing: ' + name);
    assert(existsSync(new URL(name, path)), 'Missing drawing: ' + name);
    files.add(name);
    if (preview) add(name.replace(/\.webp$/, '-preview.webp'), false);
  };
  for (const team of Object.values(roster)) {
    for (const [code, row] of Object.entries(team)) {
      if (row.standard) add(row.standard, false);
      if (row.gold) add(row.gold);
      if (row.asset || row.special) add(row.special ?? row.asset + '.webp');
      const previous = archives[code] ?? [];
      assert(previous.filter(v => v.legacy).length <= 1);
      for (const version of previous) add(version.file);
    }
  }
  assert.deepEqual(readdirSync(path).filter(name => name.endsWith('.webp') && !files.has(name)), [],
    'Keep older drawings available in card-versions.json when replacing an artwork');
});
