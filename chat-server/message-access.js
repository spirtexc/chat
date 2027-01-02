'use strict';
// Who may see a stored message and therefore read its attachment. History,
// downloads, upload deduplication and re-attaching all use these two checks.

const relationKey = (a, b) => [a, b].sort().join(':');

// Deleting an account moves its DM relations into the archive entry. They still
// decide what the other participant may see.
function relationFor(state, a, b) {
    const key = relationKey(a, b);
    if (state.dmRelations[key]) return state.dmRelations[key];
    for (const archive of [state.pendingAccountArchives, state.archivedUsers]) {
        const relation = archive[a]?.relations?.[key] || archive[b]?.relations?.[key];
        if (relation) return relation;
    }
    return null;
}

function canSeeMessage(state, userId, message) {
    if (message.targetType === 'public') return true;
    if (message.targetType === 'group') {
        return state.groups.some(group => group.id === message.targetId && group.members.includes(userId));
    }
    if (message.targetType !== 'private') return false;
    const own = message.senderId === userId;
    if (!own && (message.targetId !== userId || message.sendFailed)) return false;
    // Saved messages: one party, so no DM request applies.
    if (own && message.targetId === userId) return true;
    const relation = relationFor(state, message.senderId, message.targetId);
    return !relation || relation.status === 'accepted' || message.id === relation.requestMessageId ||
        (own && relation.status === 'pending') || (own && relation.status === 'rejected' && !!message.sendFailed);
}

function canAccessFile(state, userId, fileId) {
    const file = Object.hasOwn(state.files, fileId) ? state.files[fileId] : null;
    if (!file) return false;
    return file.createdBy === userId ||
        state.messages.some(message => message.fileId === fileId && canSeeMessage(state, userId, message));
}

module.exports = { relationKey, canSeeMessage, canAccessFile };
