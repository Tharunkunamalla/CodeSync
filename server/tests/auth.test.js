const request = require('supertest');
const { app } = require('../index');
const { signToken, verifyToken } = require('../middleware/auth');

describe('JWT Authentication', () => {
    it('should sign and verify a JWT token using JWT_SECRET', () => {
        const token = signToken({ username: 'alice', roomId: 'room-1' });
        expect(typeof token).toBe('string');

        const decoded = verifyToken(token);
        expect(decoded.username).toBe('alice');
        expect(decoded.roomId).toBe('room-1');
    });

    it('POST /api/auth/token should return 400 when username is missing', async () => {
        const res = await request(app)
            .post('/api/auth/token')
            .send({ roomId: 'room-1' });
        expect(res.statusCode).toBe(400);
        expect(res.body.message).toMatch(/username/i);
    });

    it('POST /api/auth/token should issue a valid JWT token', async () => {
        const res = await request(app)
            .post('/api/auth/token')
            .send({ username: 'bob', roomId: 'room-42' });
        expect(res.statusCode).toBe(200);
        expect(res.body.token).toBeTruthy();
        expect(res.body.username).toBe('bob');

        const decoded = verifyToken(res.body.token);
        expect(decoded.username).toBe('bob');
        expect(decoded.roomId).toBe('room-42');
    });

    it('POST /api/execute should reject requests without a JWT token', async () => {
        const res = await request(app)
            .post('/api/execute')
            .send({ language: 'javascript', files: [{ content: 'console.log(1)' }] });
        expect(res.statusCode).toBe(401);
    });

    it('POST /api/execute should reject requests with an invalid JWT token', async () => {
        const res = await request(app)
            .post('/api/execute')
            .set('Authorization', 'Bearer invalid.token.here')
            .send({ language: 'javascript', files: [{ content: 'console.log(1)' }] });
        expect(res.statusCode).toBe(401);
    });
});
