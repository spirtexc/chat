// A private chat with oneself is the saved-messages chat.
export const isSavedChat = (chat, userId) => chat?.type === 'private' && chat.id === userId;

// The bubble shown for a send the server refused. It carries no file ID, so it
// never offers a download; a file is identified by its name.
export function failedMessage({ senderId, target, text, fileId, fileName, result, now = Date.now() }) {
  return {
    id: `failed-${now}-${Math.random()}`, senderId, targetId: target.id, targetType: target.type,
    content: text, timestamp: now, sendFailed: true, sentFile: !!fileId, failedFileName: fileName,
    error: result?.error, code: result?.code,
  };
}

// `error` comes from a refused send; `sendError` is stored with the message.
export function failureReason(message, t) {
  if (message.code === 'friend_request_not_accepted') return t('notAccepted');
  return message.sendError || message.error || t('notSent');
}
