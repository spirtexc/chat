import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initial, plainName } from '../src/utils/profile.js';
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
test('language follows the saved choice, then the browser', () => {
  assert.equal(preferredLanguage('zh-Hant', 'en-US'), 'zh-Hant');
  assert.equal(preferredLanguage(null, 'zh-TW'), 'zh-Hant');
  assert.equal(preferredLanguage(null, 'zh-CN'), 'zh-Hans');
  assert.equal(preferredLanguage('bogus', 'fr'), 'en');
});
