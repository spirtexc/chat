import { test } from 'node:test';
import assert from 'node:assert/strict';
import { betaLists } from '../src/utils/beta.js';

test('beta lists split by membership, search name or ID, and keep the input', () => {
  const users = [{ userId: 'u2', username: 'zoe', beta: false }, { userId: 'u1', username: 'Amy', beta: true }, { userId: 'u3', username: 'bob', beta: false }];
  const names = list => list.map(user => user.username);
  const all = betaLists(users);
  assert.deepEqual([names(all.beta), names(all.others)], [['Amy'], ['bob', 'zoe']]);
  assert.deepEqual(names(betaLists(users, '  AM ').beta), ['Amy']);
  assert.deepEqual(names(betaLists(users, 'u3').others), ['bob']);
  assert.deepEqual(betaLists(users, 'nobody'), { beta: [], others: [] });
  assert.equal(users[0].username, 'zoe');
});
