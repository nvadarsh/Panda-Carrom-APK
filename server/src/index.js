'use strict';

const crypto = require('crypto');
const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');
const {
  CONSTANTS,
  createInitialCoins,
  isStrikerPlacementValid,
  findSpotNearCenter,
  simulateShot
} = require('./physics');

const PORT = Number(process.env.PORT || 3000);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const RECONNECT_GRACE_MS = 45000;
const SHOT_COOLDOWN_MS = 350;

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json({ limit: '64kb' }));
app.use(rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false }));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'panda-carrom-server',
    rooms: rooms.size,
    onlineSockets: io.engine.clientsCount,
    uptimeSec: Math.floor(process.uptime())
  });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CORS_ORIGIN, methods: ['GET', 'POST'] },
  pingInterval: 15000,
  pingTimeout: 20000
});

// In-memory state (swap with Redis/Postgres for multi-instance production scaling)
const rooms = new Map();
const matchmakingQueues = { '1v1': [], '2v2': [] };
const playerSessions = new Map(); // playerId -> { tokenHash, roomCode, name, avatar }

function hashPassword(pwd) {
  if (!pwd) return null;
  const salt = crypto.randomBytes(12).toString('hex');
  const key = crypto.scryptSync(String(pwd), salt, 32).toString('hex');
  return `${salt}:${key}`;
}

function verifyPassword(pwd, stored) {
  if (!stored) return true;
  if (!pwd) return false;
  const [salt, key] = stored.split(':');
  const derived = crypto.scryptSync(String(pwd), salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(derived, 'hex'));
}

function sanitizeText(str, maxLen = 24) {
  return String(str || '').replace(/[<>]/g, '').trim().slice(0, maxLen) || 'BambooPanda';
}

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[crypto.randomInt(chars.length)];
  return rooms.has(code) ? genRoomCode() : code;
}

function genId() {
  return 'PC-' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

function makeRoom({ hostPlayer, mode = '1v1', isPrivate = true, password = '', rules = {} }) {
  const code = genRoomCode();
  const maxPlayers = mode === '2v2' ? 4 : 2;
  const room = {
    code,
    mode,
    maxPlayers,
    isPrivate: Boolean(isPrivate),
    passwordHash: password ? hashPassword(password) : null,
    hostId: hostPlayer.playerId,
    rules: {
      requireOwnBeforeQueen: rules.requireOwnBeforeQueen !== false,
      shotClockSec: [0, 20, 25, 30, 45].includes(Number(rules.shotClockSec)) ? Number(rules.shotClockSec) : 30
    },
    status: 'lobby', // lobby | playing | finished
    players: [{
      playerId: hostPlayer.playerId,
      socketId: hostPlayer.socketId,
      name: hostPlayer.name,
      avatar: hostPlayer.avatar,
      seat: 0,
      team: 'white',
      ready: true,
      connected: true,
      disconnectTimer: null
    }],
    game: null,
    lastShotAt: 0,
    createdAt: Date.now(),
    chatHistory: []
  };
  rooms.set(code, room);
  return room;
}

function publicRoomState(room) {
  return {
    code: room.code,
    mode: room.mode,
    maxPlayers: room.maxPlayers,
    isPrivate: room.isPrivate,
    hasPassword: Boolean(room.passwordHash),
    hostId: room.hostId,
    rules: room.rules,
    status: room.status,
    players: room.players.map(p => ({
      playerId: p.playerId,
      name: p.name,
      avatar: p.avatar,
      seat: p.seat,
      team: p.team,
      ready: p.ready,
      connected: p.connected
    })),
    game: room.game ? {
      turnSeat: room.game.turnSeat,
      turnTeam: room.game.turnTeam,
      coins: room.game.coins,
      scores: room.game.scores,
      queenState: room.game.queenState,
      queenPendingTeam: room.game.queenPendingTeam,
      winnerTeam: room.game.winnerTeam,
      turnEndsAt: room.game.turnEndsAt,
      shotSeq: room.game.shotSeq,
      banner: room.game.banner
    } : null
  };
}

function startRoomMatch(room) {
  // Turn order: 1v1 = [0 (white,bottom), 1 (black,top)]; 2v2 = [0, 3, 2, 1] alternating teams
  const turnOrder = room.mode === '2v2' ? [0, 3, 2, 1] : [0, 1];
  room.status = 'playing';
  room.game = {
    coins: createInitialCoins(),
    turnOrder,
    turnIdx: 0,
    turnSeat: 0,
    turnTeam: 'white',
    scores: { white: 0, black: 0 },
    pocketedByTeam: { white: 0, black: 0 },
    queenState: 'on_board', // on_board | pending | covered
    queenPendingTeam: null,
    winnerTeam: null,
    shotSeq: 0,
    turnEndsAt: room.rules.shotClockSec > 0 ? Date.now() + room.rules.shotClockSec * 1000 : null,
    banner: 'Match Started!'
  };
  scheduleTurnTimer(room);
  io.to(room.code).emit('match:started', publicRoomState(room));
}

function clearTurnTimer(room) {
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
}

function scheduleTurnTimer(room) {
  clearTurnTimer(room);
  if (!room.game || room.status !== 'playing' || !room.rules.shotClockSec) return;
  room.game.turnEndsAt = Date.now() + room.rules.shotClockSec * 1000;
  room.turnTimer = setTimeout(() => {
    if (!rooms.has(room.code) || room.status !== 'playing') return;
    // Time expired: if queen was pending for this team, return queen
    if (room.game.queenState === 'pending' && room.game.queenPendingTeam === room.game.turnTeam) {
      returnQueen(room.game);
    }
    advanceTurn(room, false, 'Time Out! Turn Passed');
    io.to(room.code).emit('room:update', publicRoomState(room));
  }, room.rules.shotClockSec * 1000 + 250);
}

function returnQueen(game) {
  const q = game.coins.find(c => c.type === 'queen');
  if (q) {
    const pos = findSpotNearCenter(game.coins, q.r);
    q.pocketed = false; q.x = pos.x; q.y = pos.y; q.vx = 0; q.vy = 0;
  }
  game.queenState = 'on_board';
  game.queenPendingTeam = null;
}

function returnOneTeamCoin(game, team) {
  const c = game.coins.find(x => x.type === team && x.pocketed);
  if (c) {
    const pos = findSpotNearCenter(game.coins, c.r);
    c.pocketed = false; c.x = pos.x; c.y = pos.y; c.vx = 0; c.vy = 0;
    game.pocketedByTeam[team] = Math.max(0, game.pocketedByTeam[team] - 1);
    return true;
  }
  return false;
}

function advanceTurn(room, keepTurn, banner) {
  const g = room.game;
  if (!keepTurn) {
    g.turnIdx = (g.turnIdx + 1) % g.turnOrder.length;
    g.turnSeat = g.turnOrder[g.turnIdx];
    g.turnTeam = (g.turnSeat === 0 || g.turnSeat === 2) ? 'white' : 'black';
  }
  g.banner = banner || '';
  scheduleTurnTimer(room);
}

function evaluateMatchWin(room) {
  const g = room.game;
  const whiteLeft = g.coins.filter(c => c.type === 'white' && !c.pocketed).length;
  const blackLeft = g.coins.filter(c => c.type === 'black' && !c.pocketed).length;
  if (whiteLeft === 0 || blackLeft === 0) {
    // If queen still on board, opponent didn't lose queen bonus; final score compares coins + queen
    const whiteScore = 9 - whiteLeft + (g.queenState === 'covered' && g.queenCoveredBy === 'white' ? 3 : 0);
    const blackScore = 9 - blackLeft + (g.queenState === 'covered' && g.queenCoveredBy === 'black' ? 3 : 0);
    g.scores.white = whiteScore;
    g.scores.black = blackScore;
    g.winnerTeam = whiteScore > blackScore ? 'white' : blackScore > whiteScore ? 'black' : (whiteLeft === 0 ? 'white' : 'black');
    room.status = 'finished';
    room.players.forEach(p => { p.ready = false; });
    clearTurnTimer(room);
    return true;
  }
  g.scores.white = 9 - whiteLeft + (g.queenState === 'covered' && g.queenCoveredBy === 'white' ? 3 : 0);
  g.scores.black = 9 - blackLeft + (g.queenState === 'covered' && g.queenCoveredBy === 'black' ? 3 : 0);
  return false;
}

function removeFromQueues(socketId) {
  for (const mode of ['1v1', '2v2']) {
    matchmakingQueues[mode] = matchmakingQueues[mode].filter(entry => entry.socketId !== socketId);
  }
}

function assignSeatsAndTeams(room) {
  // Seat mapping: 0=bottom(white), 1=top(black), 2=right(white), 3=left(black)
  const seatPlan = room.mode === '2v2' ? [0, 1, 2, 3] : [0, 1];
  const taken = new Set(room.players.map(p => p.seat));
  return seatPlan.find(s => !taken.has(s));
}

// Socket-level lightweight anti-spam rate limiter
function allowRate(socket, key, minIntervalMs) {
  const now = Date.now();
  socket._rates = socket._rates || {};
  if (now - (socket._rates[key] || 0) < minIntervalMs) return false;
  socket._rates[key] = now;
  return true;
}

io.on('connection', (socket) => {
  socket.on('auth:hello', (payload = {}, cb) => {
    const requestedId = typeof payload.playerId === 'string' && /^PC-[A-F0-9]{6,12}$/i.test(payload.playerId)
      ? payload.playerId.toUpperCase()
      : genId();
    const token = typeof payload.token === 'string' ? payload.token : crypto.randomBytes(16).toString('hex');
    const name = sanitizeText(payload.name, 18);
    const avatar = sanitizeText(payload.avatar || 'bambo', 14);

    let session = playerSessions.get(requestedId);
    if (!session) {
      session = { token, roomCode: null, name, avatar };
      playerSessions.set(requestedId, session);
    } else if (session.token === token) {
      session.name = name;
      session.avatar = avatar;
    } else {
      // Token mismatch -> issue safe new ID
      const safeId = genId();
      session = { token: crypto.randomBytes(16).toString('hex'), roomCode: null, name, avatar };
      playerSessions.set(safeId, session);
      socket.playerId = safeId;
      socket.playerName = name;
      socket.playerAvatar = avatar;
      return cb && cb({ ok: true, playerId: safeId, token: session.token, room: null });
    }

    socket.playerId = requestedId;
    socket.playerName = name;
    socket.playerAvatar = avatar;

    // Reconnect to existing room if inside grace window
    let rejoinedRoom = null;
    if (session.roomCode && rooms.has(session.roomCode)) {
      const room = rooms.get(session.roomCode);
      const p = room.players.find(x => x.playerId === requestedId);
      if (p) {
        if (p.disconnectTimer) { clearTimeout(p.disconnectTimer); p.disconnectTimer = null; }
        p.socketId = socket.id;
        p.connected = true;
        socket.join(room.code);
        socket.roomCode = room.code;
        rejoinedRoom = publicRoomState(room);
        io.to(room.code).emit('room:update', rejoinedRoom);
      }
    }
    cb && cb({ ok: true, playerId: requestedId, token: session.token, room: rejoinedRoom });
  });

  socket.on('room:create', (payload = {}, cb) => {
    if (!socket.playerId) return cb && cb({ ok: false, error: 'Authenticate first.' });
    if (!allowRate(socket, 'room', 800)) return cb && cb({ ok: false, error: 'Slow down.' });
    const mode = payload.mode === '2v2' ? '2v2' : '1v1';
    const room = makeRoom({
      hostPlayer: {
        playerId: socket.playerId,
        socketId: socket.id,
        name: socket.playerName,
        avatar: socket.playerAvatar
      },
      mode,
      isPrivate: payload.isPrivate !== false,
      password: payload.password || '',
      rules: payload.rules || {}
    });
    socket.join(room.code);
    socket.roomCode = room.code;
    const sess = playerSessions.get(socket.playerId);
    if (sess) sess.roomCode = room.code;
    cb && cb({ ok: true, room: publicRoomState(room) });
  });

  socket.on('room:join', (payload = {}, cb) => {
    if (!socket.playerId) return cb && cb({ ok: false, error: 'Authenticate first.' });
    if (!allowRate(socket, 'room', 500)) return cb && cb({ ok: false, error: 'Slow down.' });
    const code = String(payload.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return cb && cb({ ok: false, error: 'Room not found.' });
    if (room.players.some(p => p.playerId === socket.playerId)) {
      socket.join(room.code);
      socket.roomCode = room.code;
      return cb && cb({ ok: true, room: publicRoomState(room) });
    }
    if (room.status !== 'lobby') return cb && cb({ ok: false, error: 'Match already in progress.' });
    if (room.players.length >= room.maxPlayers) return cb && cb({ ok: false, error: 'Room is full.' });
    if (room.passwordHash && !verifyPassword(payload.password || '', room.passwordHash)) {
      return cb && cb({ ok: false, error: 'Incorrect room password.' });
    }
    const seat = assignSeatsAndTeams(room);
    const team = (seat === 0 || seat === 2) ? 'white' : 'black';
    room.players.push({
      playerId: socket.playerId,
      socketId: socket.id,
      name: socket.playerName,
      avatar: socket.playerAvatar,
      seat, team, ready: false, connected: true, disconnectTimer: null
    });
    socket.join(room.code);
    socket.roomCode = room.code;
    const sess = playerSessions.get(socket.playerId);
    if (sess) sess.roomCode = room.code;
    const state = publicRoomState(room);
    io.to(room.code).emit('room:update', state);
    cb && cb({ ok: true, room: state });
  });

  socket.on('matchmaking:join', (payload = {}, cb) => {
    if (!socket.playerId) return cb && cb({ ok: false, error: 'Authenticate first.' });
    const mode = payload.mode === '2v2' ? '2v2' : '1v1';
    removeFromQueues(socket.id);
    matchmakingQueues[mode].push({
      playerId: socket.playerId,
      socketId: socket.id,
      name: socket.playerName,
      avatar: socket.playerAvatar
    });
    const needed = mode === '2v2' ? 4 : 2;
    if (matchmakingQueues[mode].length >= needed) {
      const group = matchmakingQueues[mode].splice(0, needed);
      const room = makeRoom({ hostPlayer: group[0], mode, isPrivate: false });
      const s0 = io.sockets.sockets.get(group[0].socketId);
      if (s0) { s0.join(room.code); s0.roomCode = room.code; }
      for (let i = 1; i < group.length; i++) {
        const g = group[i];
        const seat = i;
        const team = (seat === 0 || seat === 2) ? 'white' : 'black';
        room.players.push({
          playerId: g.playerId, socketId: g.socketId, name: g.name, avatar: g.avatar,
          seat, team, ready: true, connected: true, disconnectTimer: null
        });
        const si = io.sockets.sockets.get(g.socketId);
        if (si) { si.join(room.code); si.roomCode = room.code; }
        const sess = playerSessions.get(g.playerId);
        if (sess) sess.roomCode = room.code;
      }
      const sess0 = playerSessions.get(group[0].playerId);
      if (sess0) sess0.roomCode = room.code;
      startRoomMatch(room);
    } else {
      cb && cb({ ok: true, queued: true, waiting: needed - matchmakingQueues[mode].length });
    }
  });

  socket.on('matchmaking:cancel', () => removeFromQueues(socket.id));

  socket.on('room:ready', (payload = {}) => {
    const room = rooms.get(socket.roomCode);
    if (!room || room.status !== 'lobby') return;
    const p = room.players.find(x => x.playerId === socket.playerId);
    if (!p) return;
    p.ready = Boolean(payload.ready);
    io.to(room.code).emit('room:update', publicRoomState(room));
  });

  socket.on('room:start', (_payload, cb) => {
    const room = rooms.get(socket.roomCode);
    if (!room) return cb && cb({ ok: false, error: 'Room not found.' });
    if (room.hostId !== socket.playerId) return cb && cb({ ok: false, error: 'Only host can start.' });
    if (room.players.length < room.maxPlayers) return cb && cb({ ok: false, error: `Need ${room.maxPlayers} players.` });
    if (!room.players.every(p => p.ready)) return cb && cb({ ok: false, error: 'All players must be ready.' });
    startRoomMatch(room);
    cb && cb({ ok: true });
  });

  socket.on('room:list', (_payload, cb) => {
    const list = [];
    for (const r of rooms.values()) {
      if (!r.isPrivate && !r.passwordHash && r.status === 'lobby' && r.players.length < r.maxPlayers) {
        list.push({ code: r.code, mode: r.mode, count: r.players.length, max: r.maxPlayers });
      }
    }
    cb && cb({ ok: true, rooms: list.slice(0, 20) });
  });

  socket.on('game:shot', (payload = {}, cb) => {
    const room = rooms.get(socket.roomCode);
    if (!room || room.status !== 'playing' || !room.game) return cb && cb({ ok: false, error: 'No active match.' });
    const g = room.game;
    const activePlayer = room.players.find(p => p.seat === g.turnSeat);
    if (!activePlayer || activePlayer.playerId !== socket.playerId) {
      return cb && cb({ ok: false, error: 'Not your turn.' });
    }
    const now = Date.now();
    if (now - room.lastShotAt < SHOT_COOLDOWN_MS) return cb && cb({ ok: false, error: 'Shot rate limit.' });

    const { x, y, vx, vy } = payload;
    if (!isStrikerPlacementValid(g.coins, Number(x), Number(y), g.turnSeat)) {
      return cb && cb({ ok: false, error: 'Invalid striker position.' });
    }
    const speed = Math.hypot(Number(vx), Number(vy));
    if (!Number.isFinite(speed) || speed < CONSTANTS.MIN_SHOT_SPEED || speed > CONSTANTS.MAX_SHOT_SPEED + 2) {
      return cb && cb({ ok: false, error: 'Shot velocity out of bounds.' });
    }

    room.lastShotAt = now;
    clearTurnTimer(room);

    const prevCoins = g.coins.map(c => ({ ...c }));
    const sim = simulateShot(g.coins, { x: Number(x), y: Number(y) }, Number(vx), Number(vy));
    g.coins = sim.coins;
    g.shotSeq++;

    const team = g.turnTeam;
    const foul = sim.pocketedThisShot.some(p => p.type === 'striker');
    const ownPocketed = sim.pocketedThisShot.filter(p => p.type === team).length;
    const queenPocketed = sim.pocketedThisShot.some(p => p.type === 'queen');
    const hadOwnBefore = g.pocketedByTeam[team] > 0;
    g.pocketedByTeam[team] += ownPocketed;

    let keepTurn = false;
    let banner = '';

    if (foul) {
      banner = 'Foul! Striker Pocketed';
      if (g.queenState === 'pending' && g.queenPendingTeam === team) returnQueen(g);
      if (queenPocketed) returnQueen(g);
      returnOneTeamCoin(g, team);
      keepTurn = false;
    } else if (queenPocketed) {
      if (room.rules.requireOwnBeforeQueen && !hadOwnBefore && ownPocketed === 0) {
        returnQueen(g);
        banner = 'Pocket your coin before Queen!';
        keepTurn = false;
      } else if (ownPocketed > 0) {
        g.queenState = 'covered';
        g.queenCoveredBy = team;
        g.queenPendingTeam = null;
        banner = 'QUEEN COVERED! +3';
        keepTurn = true;
      } else {
        g.queenState = 'pending';
        g.queenPendingTeam = team;
        banner = 'Queen Pocketed! Cover it!';
        keepTurn = true;
      }
    } else if (g.queenState === 'pending' && g.queenPendingTeam === team) {
      if (ownPocketed > 0) {
        g.queenState = 'covered';
        g.queenCoveredBy = team;
        g.queenPendingTeam = null;
        banner = 'QUEEN COVERED! +3';
        keepTurn = true;
      } else {
        returnQueen(g);
        banner = 'Queen Not Covered!';
        keepTurn = false;
      }
    } else if (ownPocketed > 0) {
      banner = ownPocketed > 1 ? `Double Pot! +${ownPocketed}` : 'Nice Shot!';
      keepTurn = true;
    } else {
      banner = '';
      keepTurn = false;
    }

    const ended = evaluateMatchWin(room);
    if (!ended) advanceTurn(room, keepTurn, banner);

    io.to(room.code).emit('game:shot_result', {
      shotSeq: g.shotSeq,
      shooterSeat: activePlayer.seat,
      strikerStart: { x: Number(x), y: Number(y) },
      vx: Number(vx),
      vy: Number(vy),
      prevCoins,
      pocketedThisShot: sim.pocketedThisShot,
      room: publicRoomState(room)
    });
    cb && cb({ ok: true });
  });

  socket.on('game:rematch', () => {
    const room = rooms.get(socket.roomCode);
    if (!room || room.status !== 'finished') return;
    const p = room.players.find(x => x.playerId === socket.playerId);
    if (p) p.ready = true;
    if (room.players.every(x => x.ready)) {
      startRoomMatch(room);
    } else {
      io.to(room.code).emit('room:update', publicRoomState(room));
    }
  });

  socket.on('chat:send', (payload = {}) => {
    const room = rooms.get(socket.roomCode);
    if (!room || !allowRate(socket, 'chat', 500)) return;
    const msg = {
      id: crypto.randomBytes(4).toString('hex'),
      playerId: socket.playerId,
      name: socket.playerName,
      kind: payload.kind === 'emoji' ? 'emoji' : 'text',
      text: sanitizeText(payload.text, payload.kind === 'emoji' ? 8 : 64),
      ts: Date.now()
    };
    room.chatHistory.push(msg);
    if (room.chatHistory.length > 30) room.chatHistory.shift();
    io.to(room.code).emit('chat:msg', msg);
  });

  socket.on('room:leave', () => leaveRoom(socket));

  socket.on('disconnect', () => {
    removeFromQueues(socket.id);
    const room = rooms.get(socket.roomCode);
    if (!room) return;
    const p = room.players.find(x => x.playerId === socket.playerId);
    if (!p) return;
    p.connected = false;
    io.to(room.code).emit('room:update', publicRoomState(room));
    p.disconnectTimer = setTimeout(() => {
      if (!rooms.has(room.code)) return;
      const cur = room.players.find(x => x.playerId === p.playerId);
      if (cur && !cur.connected) {
        if (room.status === 'playing') {
          room.status = 'finished';
          room.game.winnerTeam = cur.team === 'white' ? 'black' : 'white';
          room.game.banner = `${cur.name} disconnected`;
          clearTurnTimer(room);
          io.to(room.code).emit('room:update', publicRoomState(room));
        }
        room.players = room.players.filter(x => x.playerId !== p.playerId);
        if (room.players.length === 0) {
          clearTurnTimer(room);
          rooms.delete(room.code);
        }
      }
    }, RECONNECT_GRACE_MS);
  });
});

function leaveRoom(socket) {
  const code = socket.roomCode;
  if (!code || !rooms.has(code)) return;
  const room = rooms.get(code);
  socket.leave(code);
  socket.roomCode = null;
  const sess = playerSessions.get(socket.playerId);
  if (sess && sess.roomCode === code) sess.roomCode = null;
  room.players = room.players.filter(x => x.playerId !== socket.playerId);
  if (room.players.length === 0) {
    clearTurnTimer(room);
    rooms.delete(code);
  } else {
    if (room.hostId === socket.playerId) room.hostId = room.players[0].playerId;
    io.to(code).emit('room:update', publicRoomState(room));
  }
}

server.listen(PORT, () => {
  console.log(`Panda Carrom server listening on port ${PORT}`);
});
