// No installed dependencies needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { canSeeMessage, canAccessFile } = require('./message-access');

const dm = (id, senderId, targetId, extra) => ({ id, senderId, targetId, targetType: 'private', fileId: `file_${id}`, ...extra });
function state(status) {
    const messages = [dm('first', 'a', 'b'), dm('queued', 'a', 'b', status === 'rejected' ? { sendFailed: true } : {})];
    return {
        messages, groups: [{ id: 'g', members: ['a', 'b'] }], archivedUsers: {}, pendingAccountArchives: {},
        dmRelations: { 'a:b': { requesterId: 'a', recipientId: 'b', status, requestMessageId: 'first' } },
        files: { file_first: { createdBy: 'a' }, file_queued: { createdBy: 'a' } },
    };
}
const access = s => ['a', 'b', 'c'].map(user => ['file_first', 'file_queued'].map(file => canAccessFile(s, user, file)));

test('recipient sees only the first-contact attachment until accepted', () => {
    for (const status of ['pending', 'rejected']) {
        assert.deepEqual(access(state(status)), [[true, true], [true, false], [false, false]], status);
    }
    assert.deepEqual(access(state('accepted')), [[true, true], [true, true], [false, false]]);
});
test('deleting either account does not reveal queued or rejected messages', () => {
    for (const status of ['pending', 'rejected']) {
        for (const [archive, owner] of [['archivedUsers', 'a'], ['pendingAccountArchives', 'a'], ['archivedUsers', 'b']]) {
            const s = state(status);
            s[archive][owner] = { relations: s.dmRelations };
            s.dmRelations = {};
            assert.equal(canSeeMessage(s, 'b', s.messages[1]), false, `${status} ${archive} ${owner}`);
            assert.equal(canSeeMessage(s, 'b', s.messages[0]), true);
            assert.equal(canSeeMessage(s, 'a', s.messages[1]), true);
        }
    }
});
test('group attachments follow current membership and a hidden forward grants nothing', () => {
    const s = state('pending');
    s.messages.push({ id: 'g1', senderId: 'a', targetId: 'g', targetType: 'group', fileId: 'file_queued' });
    assert.equal(canAccessFile(s, 'b', 'file_queued'), true);
    s.groups[0].members = ['a'];
    assert.equal(canAccessFile(s, 'b', 'file_queued'), false);
    assert.equal(canAccessFile(s, 'b', 'missing'), false);
});
