// Account lifecycle events are private to the authenticated user's room.
export function subscribeAccountEvents(socket, userId, { onLogin, onExpired }) {
    const login = (event) => {
        if (event?.userId === userId) onLogin(event);
    };
    const expired = (event) => {
        if (event?.userId === userId) onExpired(event);
    };
    socket.on('user:login', login);
    socket.on('user:expired', expired);
    return () => {
        socket.off('user:login', login);
        socket.off('user:expired', expired);
    };
}
