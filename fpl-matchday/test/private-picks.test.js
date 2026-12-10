import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUsername, validUsername } from '../auth-input.js';
import { credentials, protectDraft, restoreDraft, unwrapDraftKey, wrapDraftKey } from '../src/private-picks.js';

test('registration accepts one-character and mixed-language usernames', () => {
  assert.equal(normalizeUsername('　Ａ　'), 'A');
  assert(validUsername('林'));
  assert(validUsername('Blue 球迷 ⚽'));
  assert(!validUsername(normalizeUsername('　')));
  assert(!validUsername('bad\nname'));
});

test('two devices can restore the same draft without sharing the login credential as the encryption key', async () => {
  const password = 'local-test-only-password';
  const [first, second] = await Promise.all([credentials('Alex', password), credentials('alex', password)]);
  assert.deepEqual(first, second);
  const picks = { 147: 3 };
  const draft = await protectDraft(picks, first.privateKey, 'user:round');
  assert.match(draft, /^[A-Za-z0-9+/]{1403}=$/);
  assert.deepEqual(await restoreDraft(draft, second.privateKey, 'user:round'), picks);
  await assert.rejects(restoreDraft(draft, first.credential, 'user:round'));
  await assert.rejects(restoreDraft(draft, first.privateKey, 'user:new-round'));
});

test('renaming keeps the draft key and binds the new encrypted copy to its account', async () => {
  const original = Buffer.alloc(32, 3).toString('base64');
  const replacement = Buffer.alloc(32, 7).toString('base64');
  const wrapped = await wrapDraftKey(original, replacement, 'user');
  assert.match(wrapped, /^[A-Za-z0-9+/]{80}$/);
  assert.equal(await unwrapDraftKey(wrapped, replacement, 'user'), original);
  await assert.rejects(unwrapDraftKey(wrapped, original, 'user'));
  await assert.rejects(unwrapDraftKey(wrapped, replacement, 'other-user'));
});
