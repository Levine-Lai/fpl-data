import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credentials, protectDraft, restoreDraft } from '../src/private-picks.js';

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
