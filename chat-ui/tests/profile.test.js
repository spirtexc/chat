import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byteSize, initial, plainName, sftpLines } from '../src/utils/profile.js';
import { LANGUAGES, TEXT, preferredLanguage, translate } from '../src/utils/i18n.js';

test('a nickname is always shown with its username', () => {
  assert.equal(plainName({ username: 'amy', nickname: '小艾' }), '小艾 (@amy)');
  assert.equal(plainName({ username: 'amy', nickname: null }), 'amy');
  assert.equal(plainName(undefined, 'user_1'), 'user_1');
  assert.equal(initial({ username: 'amy', nickname: '😀x' }), '😀');
  assert.equal(initial({ username: 'amy' }), 'A');
});
test('every interface text exists in each language with the same placeholders', () => {
  const placeholders = text => (text.match(/\{\w+\}/g) || []).sort().join();
  for (const [key, entry] of Object.entries(TEXT)) {
    assert.equal(entry.length, Object.keys(LANGUAGES).length, key);
    for (const text of entry) assert.ok(text, key);
    for (const text of entry) assert.equal(placeholders(text), placeholders(entry[0]), key);
  }
  assert.equal(translate('zh-Hans', 'typeUsername', { name: 'amy' }), '输入你的用户名“amy”以确认');
  assert.equal(translate('xx', 'send'), 'Send');
});
test('SFTP sizes and status lines never invent usage', () => {
  assert.equal(byteSize(0), '0 B');
  assert.equal(byteSize(1500), '1.5 KB');
  assert.equal(byteSize(2_500_000), '2.5 MB');
  assert.equal(byteSize(5_000_000_000), '5 GB');
  const info = { state: 'approved', serviceEnabled: true, quotaBytes: 5e9, usedBytes: 1e9, remainingBytes: 4e9 };
  const keys = value => sftpLines(value).map(([key]) => key);
  assert.deepEqual(keys(info), ['sftpApproved', 'sftpTotal', 'sftpUsed', 'sftpRemaining']);
  assert.deepEqual(sftpLines(info)[3], ['sftpRemaining', { size: '4 GB' }]);
  assert.deepEqual(keys({ ...info, serviceEnabled: false, usedBytes: null, remainingBytes: null }),
    ['sftpApproved', 'sftpTotal', 'sftpUsageUnknown', 'sftpNotEnabled']);
  assert.deepEqual(keys({ state: 'none', serviceEnabled: true }), []);
  assert.deepEqual(keys({ state: 'requested', serviceEnabled: false }), ['sftpPending', 'sftpNotEnabled']);
  assert.deepEqual(keys({ state: 'declined', serviceEnabled: true }), ['sftpDeclined']);
  for (const [key] of sftpLines(info)) assert.ok(TEXT[key], key);
});
test('language follows the saved choice, then the browser', () => {
  assert.equal(preferredLanguage('zh-Hant', 'en-US'), 'zh-Hant');
  assert.equal(preferredLanguage(null, 'zh-TW'), 'zh-Hant');
  assert.equal(preferredLanguage(null, 'zh-CN'), 'zh-Hans');
  assert.equal(preferredLanguage('bogus', 'fr'), 'en');
});
