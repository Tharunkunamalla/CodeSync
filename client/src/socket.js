import { io } from 'socket.io-client';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5000';
const TOKEN_STORAGE_KEY = 'codesync_jwt';

export const getStoredToken = () => {
    try {
        return sessionStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
        return null;
    }
};

export const fetchAuthToken = async (username, roomId) => {
    const response = await fetch(`${BACKEND_URL}/api/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, roomId }),
    });
    if (!response.ok) {
        throw new Error('Failed to authenticate session');
    }
    const data = await response.json();
    try {
        sessionStorage.setItem(TOKEN_STORAGE_KEY, data.token);
    } catch {
        // Ignore storage errors in restricted environments
    }
    return data.token;
};

export const initSocket = (token) => {
    const authToken = token || getStoredToken();
    const options = {
        'force new connection': true,
        reconnectionAttempts: Infinity,
        timeout: 20000,
        transports: ['websocket', 'polling'],
        ...(authToken ? { auth: { token: authToken } } : {}),
    };
    return io(BACKEND_URL, options);
};
