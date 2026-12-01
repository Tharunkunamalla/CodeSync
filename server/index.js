const express = require('express');
const app = express();
const http = require('http');
const { Server } = require('socket.io');
const ACTIONS = require('./Actions');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const cors = require('cors');
const axios = require('axios');
const Room = require('./models/Room');
const { signToken, authenticateHttp, authenticateSocket } = require('./middleware/auth');
const { RoomOTManager, diffToOp } = require('./ot');

dotenv.config();

const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: "*", // Allow all origins for dev to avoid CORS issues if port changes
        methods: ["GET", "POST"]
    },
    pingTimeout: 60000,
    transports: ['websocket', 'polling']
});

app.use(express.json());
app.use(cors());

// Health Check / Wake up route
app.get('/', (req, res) => res.send('Server is up and running!'));
app.get('/ping', (req, res) => res.send('pong'));

// Issue JWT token for room/user session
app.post('/api/auth/token', (req, res) => {
    const { username, roomId } = req.body || {};
    if (!username || typeof username !== 'string' || !username.trim()) {
        return res.status(400).json({ message: 'Username is required' });
    }
    const cleanUsername = username.trim();
    const token = signToken({
        username: cleanUsername,
        roomId: roomId || null,
    });
    return res.json({ token, username: cleanUsername, roomId: roomId || null });
});

// Database Connection
mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('MongoDB connected'))
    .catch(err => console.log(err));

const userSocketMap = {};
const dbDebounce = {}; // Map to store debounce timers for saving code
const saveLanguageDebounce = {}; // Debounce for language
const roomState = {}; // In-memory store for pending changes
const otManager = new RoomOTManager();


function getAllConnectedClients(roomId) {
    // Map
    return Array.from(io.sockets.adapter.rooms.get(roomId) || []).map(
        (socketId) => {
            return {
                socketId,
                username: userSocketMap[socketId],
            };
        }
    );
}

io.use(authenticateSocket);

io.on('connection', (socket) => {
    console.log('socket connected', socket.id);

    socket.on(ACTIONS.JOIN, async ({ roomId, username }) => {
        userSocketMap[socket.id] = username;
        socket.join(roomId);

        // Check if room exists in DB and load code if room is empty in memory (first user)
        const clients = getAllConnectedClients(roomId);
        // If only 1 client (self), load from DB
        if (clients.length === 1) {
            try {
                let room = await Room.findOne({ roomId });
                if (room) {
                    otManager.initRoom(roomId, room.code || '');
                    const state = otManager.getRoomState(roomId);
                    io.to(roomId).emit(ACTIONS.CODE_CHANGE, { code: state.document, revision: state.revision });
                    io.to(roomId).emit(ACTIONS.LANGUAGE_CHANGE, { language: room.language });
                } else {
                    // Create new room in DB if not exists
                    const defaultCode = '// Write your code here';
                    otManager.initRoom(roomId, defaultCode);
                    await Room.create({ roomId, code: defaultCode, language: 'javascript' });
                }
            } catch (err) {
                console.error("Error loading room from DB:", err);
            }
        }

        clients.forEach(({ socketId }) => {
            io.to(socketId).emit(ACTIONS.JOINED, {
                clients,
                username,
                socketId: socket.id,
            });
        });
    });

    socket.on(ACTIONS.CODE_CHANGE, ({ roomId, code, op, baseRevision, cursor }) => {
        const currentState = otManager.getRoomState(roomId);
        const operation = Array.isArray(op) ? op : diffToOp(currentState.document, code ?? '');
        const result = otManager.receiveOperation(roomId, baseRevision, operation);
        const resolvedCode = result.document;

        socket.emit('code-ack', { revision: result.revision });

        socket.in(roomId).emit(ACTIONS.CODE_CHANGE, { 
            code: resolvedCode,
            op: result.op,
            revision: result.revision,
            cursor, // Forward cursor position (optional)
            socketId: socket.id,
            username: userSocketMap[socket.id]
        });
        
        // Save to DB (Debounced)
        if (dbDebounce[roomId]) clearTimeout(dbDebounce[roomId]);

        roomState[roomId] = { ...roomState[roomId], code: resolvedCode };
        
        dbDebounce[roomId] = setTimeout(async () => {
             try {
                 await Room.findOneAndUpdate({ roomId }, { code: resolvedCode }, { upsert: true });
                 delete dbDebounce[roomId];
                 delete roomState[roomId]; // Clean up memory if saved successfully? No, keep it as "latest state" just in case.
                 // Actually, if we don't delete, memory grows. But wait, we only use roomState if debounce exists.
                 // If we successfully save, debounce is gone. So we can clear roomState[roomId].code maybe?
                 // But multiple clients might be emitting.
                 // Let's just update roomState. We can clear it on room close or empty.
             } catch (err) {
                 console.error("Error saving code to DB:", err);
             }
        }, 1000); // 1-second debounce (prevents spamming DB)
    });

    socket.on(ACTIONS.LANGUAGE_CHANGE, ({ roomId, language }) => {
        socket.in(roomId).emit(ACTIONS.LANGUAGE_CHANGE, { language });
        
        // Save to DB (Debounced)
        if (saveLanguageDebounce[roomId]) clearTimeout(saveLanguageDebounce[roomId]);

        roomState[roomId] = { ...roomState[roomId], language };
        
        saveLanguageDebounce[roomId] = setTimeout(async () => {
             try {
                 await Room.findOneAndUpdate({ roomId }, { language }, { upsert: true });
                 delete saveLanguageDebounce[roomId];
             } catch (err) {
                 console.error("Error saving language to DB:", err);
             }
        }, 500);
    });

    socket.on(ACTIONS.SYNC_CODE, ({ socketId, code, language }) => { // Sync language too
        io.to(socketId).emit(ACTIONS.CODE_CHANGE, { code });
        if(language) io.to(socketId).emit(ACTIONS.LANGUAGE_CHANGE, { language });
    });

    socket.on(ACTIONS.CURSOR_CHANGE, ({ roomId, cursor }) => {
        socket.in(roomId).emit(ACTIONS.CURSOR_CHANGE, {
            socketId: socket.id,
            cursor,
            username: userSocketMap[socket.id]
        });
    });

    socket.on('disconnecting', () => {
        const rooms = [...socket.rooms];
        rooms.forEach((roomId) => {
            socket.in(roomId).emit(ACTIONS.DISCONNECTED, {
                socketId: socket.id,
                username: userSocketMap[socket.id],
            });

            // Flush changes to DB if there's a pending debounce and this is the last user (or just to be safe)
            // Actually, we should just save if we have pending changes.
            if (mongoose.connection.readyState === 1) { // 1 = connected
                if (dbDebounce[roomId]) {
                    clearTimeout(dbDebounce[roomId]);
                    delete dbDebounce[roomId];
                    if (roomState[roomId]?.code) {
                        Room.findOneAndUpdate({ roomId }, { code: roomState[roomId].code }, { upsert: true }).catch(err => console.error(err));
                    }
                }
                if (saveLanguageDebounce[roomId]) {
                    clearTimeout(saveLanguageDebounce[roomId]);
                    delete saveLanguageDebounce[roomId];
                    if (roomState[roomId]?.language) {
                        Room.findOneAndUpdate({ roomId }, { language: roomState[roomId].language }, { upsert: true }).catch(err => console.error(err));
                    }
                }
            }
        });
        delete userSocketMap[socket.id];
        socket.leave();
    });
});

const PORT = process.env.PORT || 5000;

// Proxy Execution Route (The "Indestructible" Keyless Runner)
app.post('/api/execute', authenticateHttp, async (req, res) => {
    const { language, files } = req.body;
    const code = files[0]?.content || "";

    const runners = [
        // 1. CodeX (Very stable, no keys, high limits)
        async () => {
            const langMap = { 'javascript': 'js', 'python': 'py', 'java': 'java', 'cpp': 'cpp', 'csharp': 'cs' };
            const resp = await axios.post('https://api.codex.jaagrav.in', {
                language: langMap[language] || language,
                code: code
            }, { timeout: 8000 });
            
            if (resp.data.error) throw new Error(resp.data.error);
            return { run: { output: resp.data.output, stderr: "" } };
        },

        // 2. Judge0 Public CE (Professional grade)
        async () => {
            const judgeMap = { 'javascript': 63, 'python': 71, 'java': 62, 'cpp': 54 };
            const resp = await axios.post('https://ce.judge0.com/submissions?wait=true', {
                source_code: code,
                language_id: judgeMap[language] || 63
            }, { timeout: 10000 });
            return { run: { output: resp.data.stdout || resp.data.stderr || resp.data.compile_output, stderr: resp.data.stderr || "" } };
        },

        // 3. Pydis (Standard Piston Mirror)
        async () => {
             const resp = await axios.post('https://piston.pydis.com/api/v2/execute', {
                language, version: "*", files: [{ name: "main", content: code }]
            }, { timeout: 8000 });
            return resp.data;
        }
    ];

    for (let runTask of runners) {
        try {
            const data = await runTask();
            if (data) return res.json(data);
        } catch (e) {
            console.error("Runner failed, trying fallback...");
            continue;
        }
    }

    res.status(500).json({ message: "All execution engines are currently down. Please try again in a moment." });
});

if (require.main === module) {
    server.listen(PORT, () => console.log(`Listening on port ${PORT}`));
}

module.exports = { app, server };
