const {
  enqueueSocket,
  removeFromQueue,
  getRoom,
  getRoomBySocket,
  getPlayer,
  rebindPlayerSocket,
  detachSocket,
  getOpponent,
  applyDamage,
  updateScoreboard,
  serializeRoomStats,
  cleanupRoom
} = require('./gameState');
const { generateSeed, pickPattern, nextDelayMs, generatePatternPayload } = require('./attackPatterns');

const BATTLE_LENGTH_MS = 60000;
const BATTLE_TRANSITION_GRACE_MS = 8000;
const BATTLE_BOX_X = { 1: 70, 2: 430 };
const BATTLE_BOX_Y = 190;
const SOUL_SIZE = 16;
const PLAYER_PROJECTILE_SIZE = 14;
const PLAYER_PROJECTILE_SPEED = 320;

function registerSocketHandlers(io) {
  io.on('connection', (socket) => {
    socket.emit('connected', { socketId: socket.id, username: socket.username });

    socket.on('pingCheck', (timestamp, ack) => {
      if (typeof ack === 'function') {
        ack(timestamp);
      }
    });

    socket.on('joinQueue', () => {
      const room = enqueueSocket(socket);
      socket.emit('queueJoined');

      if (room) {
        room.players.forEach((player) => {
          const playerSocket = io.sockets.sockets.get(player.socketId);
          if (!playerSocket) return;

          playerSocket.join(room.id);
          playerSocket.emit('matchFound', {
            roomId: room.id,
            playerIndex: player.playerIndex,
            players: publicPlayers(room)
          });
        });
      }
    });

    socket.on('leaveQueue', () => {
      removeFromQueue(socket.id);
      socket.emit('queueLeft');
    });

    socket.on('joinRoom', ({ roomId } = {}) => {
      const room = getRoom(roomId);
      const player = rebindPlayerSocket(room, socket.username, socket.id);
      if (!room || !player) {
        socket.emit('roomError', { error: 'Room not found.' });
        return;
      }

      socket.join(room.id);
      if (room.phase === 'battle') {
        room.transitioningPlayers.delete(player.playerIndex);
      }
      socket.to(room.id).emit('playerJoinedRoom', {
        playerIndex: player.playerIndex,
        players: publicPlayers(room)
      });
      socket.emit('roomState', {
        roomId: room.id,
        phase: room.phase,
        startedAt: room.battleStartedAt,
        durationMs: BATTLE_LENGTH_MS,
        playerIndex: player.playerIndex,
        players: publicPlayers(room)
      });
    });

    socket.on('playerMove', (data = {}) => {
      const room = getRoom(data.roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      if (!room || !player || room.phase !== 'lobby') return;

      player.x = clampNumber(data.x, 0, 2000, player.x);
      player.y = clampNumber(data.y, 0, 1400, player.y);
      player.direction = typeof data.direction === 'string' ? data.direction : player.direction;
      player.frame = Number.isFinite(data.frame) ? data.frame : player.frame;

      socket.to(room.id).emit('playerMove', {
        playerIndex: player.playerIndex,
        x: player.x,
        y: player.y,
        direction: player.direction,
        frame: player.frame
      });
    });

    socket.on('playerReady', ({ roomId } = {}) => {
      const room = getRoom(roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      if (!room || !player || room.phase !== 'lobby') return;

      player.ready = true;
      room.ready.add(player.playerIndex);
      io.to(room.id).emit('readyState', {
        players: room.players.map(({ playerIndex, ready }) => ({ playerIndex, ready }))
      });

      if (room.ready.size === 2) {
        startBattle(io, room);
      }
    });

    socket.on('soulMove', (data = {}) => {
      const room = getRoom(data.roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      if (!room || !player || room.phase !== 'battle') return;

      player.soul = {
        x: clampNumber(data.x, 0, 284, player.soul.x),
        y: clampNumber(data.y, 0, 284, player.soul.y),
        vx: clampNumber(data.vx, -600, 600, 0),
        vy: clampNumber(data.vy, -600, 600, 0)
      };

      socket.to(room.id).emit('opponentMove', {
        playerIndex: player.playerIndex,
        ...player.soul
      });
    });

    socket.on('sendAttack', (data = {}) => {
      const room = getRoom(data.roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      const opponent = getOpponent(room, socket.id);
      if (!room || !player || !opponent || room.phase !== 'battle') return;

      player.stats.attacksSent += 1;
      const seed = generateSeed();
      const damage = data.cheatActive ? 12 : 8;
      const shooterBoxX = BATTLE_BOX_X[player.playerIndex];
      const targetBoxX = BATTLE_BOX_X[opponent.playerIndex];
      const direction = targetBoxX > shooterBoxX ? 1 : -1;
      const shooterCenterX = shooterBoxX + player.soul.x + SOUL_SIZE / 2;
      const shooterCenterY = BATTLE_BOX_Y + player.soul.y + SOUL_SIZE / 2;

      io.to(room.id).emit('attackIncoming', {
        x: shooterCenterX - PLAYER_PROJECTILE_SIZE / 2,
        y: shooterCenterY - PLAYER_PROJECTILE_SIZE / 2,
        vx: direction * PLAYER_PROJECTILE_SPEED,
        vy: 0,
        width: PLAYER_PROJECTILE_SIZE,
        height: PLAYER_PROJECTILE_SIZE,
        shooterId: player.playerIndex,
        targetId: opponent.playerIndex,
        damage,
        seed
      });

      io.to(player.socketId).emit('attackSent', { attacksSent: player.stats.attacksSent });
    });

    socket.on('takeDamage', (data = {}) => {
      const room = getRoom(data.roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      if (!room || !player || room.phase !== 'battle') return;

      if (data.cheatActive) {
        player.stats.cheatUsed = true;
        io.to(room.id).emit('playerHit', {
          playerId: player.playerIndex,
          newHP: player.hp,
          source: data.source || 'cheat-block'
        });
        return;
      }

      const updated = applyDamage(room, player.playerIndex, data.amount);
      if (!updated) return;

      io.to(room.id).emit('playerHit', {
        playerId: updated.playerIndex,
        newHP: updated.hp,
        source: data.source || 'unknown'
      });

      if (updated.hp <= 0) {
        const winner = getOpponent(room, updated.socketId);
        finishGame(io, room, winner ? winner.playerIndex : null, 'hp');
      }
    });

    socket.on('attackDodged', ({ roomId } = {}) => {
      const room = getRoom(roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      if (room && player) {
        player.stats.attacksDodged += 1;
      }
    });

    socket.on('cheatUsed', ({ roomId, active } = {}) => {
      const room = getRoom(roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      if (!room || !player) return;

      if (active) {
        player.stats.cheatUsed = true;
      }

      socket.to(room.id).emit('cheatStatus', {
        playerIndex: player.playerIndex,
        used: player.stats.cheatUsed
      });
    });

    socket.on('disconnect', () => {
      removeFromQueue(socket.id);
      const room = getRoomBySocket(socket.id);
      if (!room || room.ended) return;

      const player = getPlayer(room, socket.id);
      if (!player) return;

      if (room.phase === 'lobby') {
        return;
      }

      const isBattlePageTransition =
        room.phase === 'battle' &&
        room.transitioningPlayers.has(player.playerIndex) &&
        Date.now() <= room.transitionUntil;

      if (isBattlePageTransition) {
        detachSocket(socket.id);
        return;
      }

      const opponent = getOpponent(room, socket.id);
      io.to(room.id).emit('opponentDisconnected', {
        message: 'Opponent fled!',
        winner: opponent ? opponent.playerIndex : null
      });

      if (opponent) {
        setTimeout(() => {
          const activeRoom = getRoom(room.id);
          if (activeRoom && !activeRoom.ended) {
            finishGame(io, activeRoom, opponent.playerIndex, 'disconnect');
          }
        }, 3000);
      } else {
        cleanupRoom(room.id);
      }
    });
  });
}

function startBattle(io, room) {
  room.phase = 'battle';
  room.battleStartedAt = Date.now();
  room.transitionUntil = room.battleStartedAt + BATTLE_TRANSITION_GRACE_MS;
  room.transitioningPlayers = new Set(room.players.map((player) => player.playerIndex));

  io.to(room.id).emit('battleStart', {
    roomId: room.id,
    players: publicPlayers(room),
    startedAt: room.battleStartedAt,
    durationMs: BATTLE_LENGTH_MS
  });

  room.transitionTimer = setTimeout(() => {
    const activeRoom = getRoom(room.id);
    if (!activeRoom || activeRoom.ended || activeRoom.transitioningPlayers.size === 0) return;

    const missing = activeRoom.transitioningPlayers;
    const winner = activeRoom.players.find((player) => !missing.has(player.playerIndex));
    finishGame(io, activeRoom, winner ? winner.playerIndex : null, 'disconnect');
  }, BATTLE_TRANSITION_GRACE_MS);

  scheduleNpcAttack(io, room);
  room.battleTimer = setTimeout(() => {
    const activeRoom = getRoom(room.id);
    if (!activeRoom || activeRoom.ended) return;

    const [p1, p2] = activeRoom.players;
    let winner = null;
    if (p1.hp > p2.hp) winner = p1.playerIndex;
    if (p2.hp > p1.hp) winner = p2.playerIndex;
    finishGame(io, activeRoom, winner, 'timer');
  }, BATTLE_LENGTH_MS);
}

function scheduleNpcAttack(io, room) {
  if (room.ended || room.phase !== 'battle') return;

  room.npcTimer = setTimeout(() => {
    const activeRoom = getRoom(room.id);
    if (!activeRoom || activeRoom.ended || activeRoom.phase !== 'battle') return;

    const pattern = pickPattern();
    const seed = generateSeed();
    const payload = generatePatternPayload(pattern, seed);
    activeRoom.lastPatternAt = Date.now();

    io.to(activeRoom.id).emit('npcAttack', {
      ...payload,
      timestamp: activeRoom.lastPatternAt
    });

    scheduleNpcAttack(io, activeRoom);
  }, nextDelayMs());
}

function finishGame(io, room, winnerIndex, reason) {
  if (!room || room.ended) return;

  room.ended = true;
  room.phase = 'gameover';

  const winner = winnerIndex ? room.players.find((player) => player.playerIndex === winnerIndex) : null;
  const loser = winner
    ? room.players.find((player) => player.playerIndex !== winner.playerIndex)
    : null;

  updateScoreboard(winner, loser);
  const stats = serializeRoomStats(room, winnerIndex, reason);
  io.to(room.id).emit('gameOver', stats);

  setTimeout(() => cleanupRoom(room.id), 5000);
}

function publicPlayers(room) {
  return room.players.map((player) => ({
    playerIndex: player.playerIndex,
    username: player.username,
    hp: player.hp,
    x: player.x,
    y: player.y,
    direction: player.direction,
    frame: player.frame,
    ready: player.ready,
    stats: player.stats
  }));
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }

  return Math.max(min, Math.min(max, number));
}

module.exports = { registerSocketHandlers };
