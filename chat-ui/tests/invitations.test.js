import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inviteCardError, inviteStatus, sortInvitations } from '../src/utils/invitations.js';

test('invitation timestamps sort numerically without mutating inventory', () => {
  const rows = [{ id: 'b', createdAt: 100, expiresAt: 900 }, { id: 'a', createdAt: 20, expiresAt: 1000 }];
  assert.deepEqual(sortInvitations(rows, { field: 'createdAt', direction: 'ascending' }).map(x => x.id), ['a', 'b']);
  assert.deepEqual(sortInvitations(rows, { field: 'expiresAt', direction: 'descending' }).map(x => x.id), ['a', 'b']);
  assert.equal(rows[0].id, 'b');
});
test('text fields sort in both directions with stable identity ties', () => {
  for (const field of ['codePreview', 'createdBy', 'status']) {
    const rows = [{ id: 'b', [field]: 'Zulu' }, { id: 'c', [field]: 'Alpha' }, { id: 'a', [field]: 'Alpha' }];
    assert.deepEqual(sortInvitations(rows, { field, direction: 'ascending' }).map(x => x.id), ['a', 'c', 'b']);
    assert.deepEqual(sortInvitations(rows, { field, direction: 'descending' }).map(x => x.id), ['b', 'a', 'c']);
  }
});
test('a code the server no longer lists is used before expiry and expired after', () => {
  const invite = { status: 'unused', expiresAt: 100 };
  assert.equal(inviteStatus(invite, true, 50), 'unused');
  assert.equal(inviteStatus(invite, false, 50), 'used');
  assert.equal(inviteStatus(invite, false, 100), 'expired');
  assert.equal(inviteStatus(invite, true, 101), 'expired');
  assert.equal(inviteStatus({ ...invite, status: 'used' }, false, 101), 'used');
});
test('the no-slots message shows only when there is no code to list', () => {
  const full = 'You have no invitation slots available';
  assert.equal(inviteCardError(full, 2), '');
  assert.equal(inviteCardError(full, 0), full);
  assert.equal(inviteCardError('Too many requests; try again later', 2), 'Too many requests; try again later');
});
