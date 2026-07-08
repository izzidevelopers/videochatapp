// server.js
// Signaling server for the video chat app.
// Handles room creation/joining and relays WebRTC signaling (offers,
// answers, ICE candidates) plus chat + reactions between peers in a room.
// Actual audio/video never touches this server — it flows peer-to-peer.

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.status(200).send('ok'));

app.get('/api/stats', (req, res) => {
  let totalParticipants = 0;
  for (const room of rooms.values()) {
    totalParticipants += room.participants.size;
  }
  res.json({
    rooms: rooms.size,
    participants: totalParticipants
  });
});

app.get('/api/admin', (req, res) => {
  if (req.query.password !== '078616') {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  
  const allRooms = [];
  for (const [roomId, room] of rooms.entries()) {
    allRooms.push({
      id: roomId,
      hostId: room.hostId,
      createdAt: room.createdAt,
      participants: Array.from(room.participants.entries()).map(([id, p]) => ({ id, name: p.name }))
    });
  }
  
  res.json({
    activeRooms: allRooms.length,
    rooms: allRooms
  });
});

// ---- In-memory room state -------------------------------------------------
// rooms: Map<roomId, { hostId: string, createdAt: number,
//                       participants: Map<socketId, { name: string }> }>
const rooms = new Map();

const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no confusing chars
function generateRoomId(segments = 3, segmentLength = 3) {
  const part = () =>
    Array.from({ length: segmentLength }, () =>
      ROOM_ID_ALPHABET[Math.floor(Math.random() * ROOM_ID_ALPHABET.length)]
    ).join('');
  return Array.from({ length: segments }, part).join('-');
}

function getOrCreateRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, {
      hostId: null,
      createdAt: Date.now(),
      participants: new Map(),
    });
  }
  return rooms.get(roomId);
}

function publicParticipantList(room) {
  return Array.from(room.participants.entries()).map(([id, p]) => ({
    id,
    name: p.name,
    isHost: id === room.hostId,
  }));
}

function safeName(name) {
  const trimmed = (name || '').toString().trim().slice(0, 40);
  return trimmed.length ? trimmed : 'Guest';
}

// ---- Socket handling --------------------------------------------------
io.on('connection', (socket) => {
  let currentRoomId = null;

  socket.on('create-room', ({ name } = {}, ack) => {
    let roomId = generateRoomId();
    while (rooms.has(roomId)) roomId = generateRoomId();
    const room = getOrCreateRoom(roomId);
    room.hostId = socket.id;
    joinRoomInternal(roomId, name, ack);
  });

  socket.on('join-room', ({ roomId, name } = {}, ack) => {
    if (!roomId || typeof roomId !== 'string') {
      if (typeof ack === 'function') ack({ error: 'A room code is required.' });
      return;
    }
    joinRoomInternal(roomId.trim().toUpperCase(), name, ack);
  });

  function joinRoomInternal(roomId, name, ack) {
    const room = getOrCreateRoom(roomId);
    if (!room.hostId) room.hostId = socket.id; // first person in an empty room becomes host

    if (room.participants.size >= 12) {
      if (typeof ack === 'function') ack({ error: 'This room is full (12 max).' });
      return;
    }

    currentRoomId = roomId;
    socket.join(roomId);
    room.participants.set(socket.id, { name: safeName(name) });

    if (typeof ack === 'function') {
      ack({
        roomId,
        selfId: socket.id,
        hostId: room.hostId,
        participants: publicParticipantList(room).filter((p) => p.id !== socket.id),
      });
    }

    socket.to(roomId).emit('user-joined', {
      id: socket.id,
      name: safeName(name),
      isHost: room.hostId === socket.id,
    });
  }

  // Relay WebRTC signaling data (offer / answer / ICE candidate) to a specific peer
  socket.on('signal', ({ to, data }) => {
    if (!to || !data) return;
    io.to(to).emit('signal', { from: socket.id, data });
  });

  socket.on('chat-message', ({ text } = {}) => {
    if (!currentRoomId || !text) return;
    const room = rooms.get(currentRoomId);
    const participant = room && room.participants.get(socket.id);
    const message = {
      id: `${socket.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      from: socket.id,
      name: participant ? participant.name : 'Guest',
      text: text.toString().slice(0, 1000),
      time: Date.now(),
    };
    io.to(currentRoomId).emit('chat-message', message);
  });

  socket.on('reaction', ({ emoji } = {}) => {
    if (!currentRoomId || !emoji) return;
    const room = rooms.get(currentRoomId);
    const participant = room && room.participants.get(socket.id);
    io.to(currentRoomId).emit('reaction', {
      from: socket.id,
      name: participant ? participant.name : 'Guest',
      emoji: emoji.toString().slice(0, 8),
    });
  });

  socket.on('media-state', ({ kind, enabled } = {}) => {
    if (!currentRoomId || !kind) return;
    socket.to(currentRoomId).emit('media-state', { id: socket.id, kind, enabled: !!enabled });
  });

  function leaveCurrentRoom() {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (room) {
      room.participants.delete(socket.id);
      if (room.participants.size === 0) {
        rooms.delete(currentRoomId);
      } else if (room.hostId === socket.id) {
        room.hostId = room.participants.keys().next().value;
        io.to(currentRoomId).emit('host-changed', { hostId: room.hostId });
      }
      socket.to(currentRoomId).emit('user-left', { id: socket.id });
    }
    socket.leave(currentRoomId);
    currentRoomId = null;
  }

  socket.on('leave-room', leaveCurrentRoom);
  socket.on('disconnect', leaveCurrentRoom);
});

server.listen(PORT, () => {
  console.log(`Video chat server listening on port ${PORT}`);
});
