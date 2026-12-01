const jwt = require('jsonwebtoken');

function getJwtSecret() {
    return process.env.JWT_SECRET || 'dev_jwt_secret_change_in_production';
}

function signToken(payload, options = { expiresIn: '24h' }) {
    return jwt.sign(payload, getJwtSecret(), options);
}

function verifyToken(token) {
    return jwt.verify(token, getJwtSecret());
}

function extractBearerToken(headerValue) {
    if (!headerValue || typeof headerValue !== 'string') return null;
    const parts = headerValue.split(' ');
    if (parts.length === 2 && parts[0].toLowerCase() === 'bearer') {
        return parts[1];
    }
    return null;
}

function authenticateHttp(req, res, next) {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
        return res.status(401).json({ message: 'Authentication required' });
    }
    try {
        req.user = verifyToken(token);
        return next();
    } catch (err) {
        return res.status(401).json({ message: 'Invalid or expired token' });
    }
}

function authenticateSocket(socket, next) {
    const token =
        socket.handshake?.auth?.token ||
        extractBearerToken(socket.handshake?.headers?.authorization);

    if (!token) {
        return next(new Error('Authentication error: token required'));
    }

    try {
        socket.user = verifyToken(token);
        return next();
    } catch (err) {
        return next(new Error('Authentication error: invalid or expired token'));
    }
}

module.exports = {
    getJwtSecret,
    signToken,
    verifyToken,
    authenticateHttp,
    authenticateSocket,
};
