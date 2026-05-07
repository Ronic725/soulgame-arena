const { randomUUID } = require('crypto');

const users = new Map();
const scoreboard = new Map();
const rooms = new Map();
const waitingQueue = [];
const socketToRoom = new Map();

function ensureScoreboardEntry(username) {
  const key = username.toLowerCase();
  if (!scoreboard.has(key)) {
    scoreboard.set(key, { username, wins: 0, losses: 0, games: 0 });
  }

  return scoreboard.get(key);
}

function enqueueSocket(socket) {
  if (waitingQueue.some((entry) => entry.id === socket.id)) {
    return null;
  }

  waitingQueue.push(socket);
  return tryCreateMatch();
}

function removeFromQueue(socketId) {
  const index = waitingQueue.findIndex((socket) => socket.id === socketId);
  if (index !== -1) {
    waitingQueue.splice(index, 1);
  }
}

function tryCreateMatch() {
  while (waitingQueue.length >= 2) {
    const first = waitingQueue.shift();
    const second = waitingQueue.shift();

    if (!first.connected || !second.connected || first.id === second.id) {
      if (first.connected) waitingQueue.push(first);
      if (second.connected && second.id !== first.id) waitingQueue.push(second);
      continue;
    }

    return createRoom(first, second);
  }

  return null;
}

function createRoom(socketA, socketB) {
  const roomId = randomUUID();
  const players = [
    createPlayer(socketA, 1, 280, 320),
    createPlayer(socketB, 2, 340, 320)
  ];

  const room = {
    id: roomId,
    players,
    phase: 'lobby',
    createdAt: Date.now(),
    ready: new Set(),
    battleTimer: null,
    transitionTimer: null,
    turnTimer: null,
    roundTimer: null,
    battleStartedAt: null,
    transitionUntil: 0,
    transitioningPlayers: new Set(),
    ended: false,
    turnNumber: 0,
    turnDeadline: 0,
    turnDurationMs: 15000,
    maxTurns: 6,
    pendingActions: new Map(),
    lastRound: null,
    rematchReady: new Set(),
    cleanupTimer: null
  };

  rooms.set(roomId, room);
  socketToRoom.set(socketA.id, roomId);
  socketToRoom.set(socketB.id, roomId);
  return room;
}

function createPlayer(socket, playerIndex, x, y) {
  return {
    socketId: socket.id,
    username: socket.username,
    playerIndex,
    hp: 100,
    ready: false,
    x,
    y,
    direction: 'down',
    frame: 0,
    soul: { x: 142, y: 142, vx: 0, vy: 0 },
    actionsRemaining: {
      attack: 3,
      defend: 1,
      dodge: 1
    },
    stats: {
      finalHP: 100,
      damageTaken: 0,
      attacksSent: 0,
      attacksDodged: 0,
      defendsUsed: 0,
      staysUsed: 0,
      cheatUsed: false
    }
  };
}

function getRoom(roomId) {
  return rooms.get(roomId);
}

function getRoomBySocket(socketId) {
  const roomId = socketToRoom.get(socketId);
  return roomId ? rooms.get(roomId) : null;
}

function getPlayer(room, socketIdOrIndex) {
  if (!room) return null;
  return room.players.find(
    (player) => player.socketId === socketIdOrIndex || player.playerIndex === Number(socketIdOrIndex)
  );
}

function getPlayerByUsername(room, username) {
  if (!room || !username) return null;
  return room.players.find((player) => player.username.toLowerCase() === String(username).toLowerCase());
}

function rebindPlayerSocket(room, username, socketId) {
  const player = getPlayerByUsername(room, username);
  if (!player) return null;

  if (player.socketId && player.socketId !== socketId) {
    socketToRoom.delete(player.socketId);
  }

  player.socketId = socketId;
  socketToRoom.set(socketId, room.id);
  return player;
}

function detachSocket(socketId) {
  socketToRoom.delete(socketId);
}

function getOpponent(room, socketId) {
  if (!room) return null;
  return room.players.find((player) => player.socketId !== socketId);
}

function applyDamage(room, playerIndex, amount) {
  const player = getPlayer(room, playerIndex);
  if (!player || room.ended) {
    return null;
  }

  const damage = Math.max(0, Math.min(100, Number(amount) || 0));
  player.hp = Math.max(0, player.hp - damage);
  player.stats.damageTaken += damage;
  player.stats.finalHP = player.hp;
  return player;
}

function updateScoreboard(winner, loser) {
  if (winner) {
    const winnerScore = ensureScoreboardEntry(winner.username);
    winnerScore.wins += 1;
    winnerScore.games += 1;
  }

  if (loser) {
    const loserScore = ensureScoreboardEntry(loser.username);
    loserScore.losses += 1;
    loserScore.games += 1;
  }
}

function serializeRoomStats(room, winnerIndex, reason) {
  return {
    roomId: room.id,
    winner: winnerIndex,
    reason,
    players: room.players.map((player) => ({
      playerIndex: player.playerIndex,
      username: player.username,
      hp: player.hp,
      stats: {
        ...player.stats,
        finalHP: player.hp
      }
    }))
  };
}

function cleanupRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;

  if (room.npcTimer) {
    clearTimeout(room.npcTimer);
  }
  if (room.battleTimer) {
    clearTimeout(room.battleTimer);
  }

  if (room.transitionTimer) {
    clearTimeout(room.transitionTimer);
  }

  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
  }

  if (room.roundTimer) {
    clearTimeout(room.roundTimer);
  }

  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
  }

  room.players.forEach((player) => {
    if (socketToRoom.get(player.socketId) === roomId) {
      socketToRoom.delete(player.socketId);
    }
  });
  rooms.delete(roomId);
}

module.exports = {
  users,
  scoreboard,
  rooms,
  waitingQueue,
  socketToRoom,
  createRoom,
  ensureScoreboardEntry,
  enqueueSocket,
  removeFromQueue,
  getRoom,
  getRoomBySocket,
  getPlayer,
  getPlayerByUsername,
  rebindPlayerSocket,
  detachSocket,
  getOpponent,
  applyDamage,
  updateScoreboard,
  serializeRoomStats,
  cleanupRoom
};
