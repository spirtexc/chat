import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedMessage, failureReason, isSavedChat } from '../src/utils/chat.js';
import { TEXT, translate } from '../src/utils/i18n.js';

const target = { id: 'user_me', type: 'private' };
const zh = (key, values) => translate('zh-Hans', key, values);

test('only a private chat with oneself is the saved-messages chat', () => {
  assert.equal(isSavedChat(target, 'user_me'), true);
  assert.equal(isSavedChat(target, 'user_other'), false);
  assert.equal(isSavedChat({ id: 'user_me', type: 'group' }, 'user_me'), false);
  assert.equal(isSavedChat(null, 'user_me'), false);
});

test('a refused file keeps its name and reason without a downloadable file ID', () => {
  const failed = failedMessage({ senderId: 'user_me', target, text: '', fileId: 'file_1', fileName: 'a.pdf', result: { ok: false, error: 'Rate limit exceeded' } });
  assert.equal(failed.sentFile, true);
  assert.equal(failed.failedFileName, 'a.pdf');
  assert.equal(failed.fileId, undefined);
  assert.equal(failureReason(failed, zh), 'Rate limit exceeded');
});

test('refusal reasons are localized where the client can tell them apart', () => {
  const refused = failedMessage({ senderId: 'user_me', target, text: 'hi', result: { error: 'server text', code: 'friend_request_not_accepted' } });
  assert.equal(refused.sentFile, false);
  assert.equal(failureReason(refused, zh), TEXT.notAccepted[2]);
  assert.equal(failureReason(failedMessage({ senderId: 'user_me', target, text: 'hi' }), zh), TEXT.notSent[2]);
  assert.equal(failureReason({ sendFailed: true, sendError: 'stored reason' }, zh), 'stored reason');
});

test('the saved chat and failure texts exist in all three languages', () => {
  for (const key of ['savedMessages', 'notAccepted', 'fileNotSent']) assert.equal(TEXT[key].filter(Boolean).length, 3, key);
});
