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
  cleanupRoom,
  createRoom
} = require('./gameState');

const BATTLE_TRANSITION_GRACE_MS = 8000;
const ROUND_REVEAL_MS = 1000;
const ACTIONS = new Set(['attack', 'defend', 'dodge', 'stay']);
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

    socket.on('requestRematch', ({ roomId } = {}) => {
      const room = getRoom(roomId);
      const player = room ? rebindPlayerSocket(room, socket.username, socket.id) : null;
      if (!room || !player || room.phase !== 'gameover' || room.ended !== true) {
        socket.emit('rematchError', { error: 'Rematch is no longer available.' });
        return;
      }

      socket.join(room.id);
      room.rematchReady.add(player.playerIndex);
      io.to(room.id).emit('rematchStatus', {
        readyPlayers: Array.from(room.rematchReady).sort((a, b) => a - b)
      });

      if (room.rematchReady.size !== room.players.length) {
        return;
      }

      const sockets = room.players
        .map((entry) => io.sockets.sockets.get(entry.socketId))
        .filter(Boolean);

      if (sockets.length !== room.players.length) {
        socket.emit('rematchError', { error: 'Both players must be connected to restart.' });
        return;
      }

      if (room.cleanupTimer) {
        clearTimeout(room.cleanupTimer);
        room.cleanupTimer = null;
      }

      const nextRoom = createRoom(sockets[0], sockets[1]);
      nextRoom.players.forEach((entry) => {
        const playerSocket = io.sockets.sockets.get(entry.socketId);
        if (!playerSocket) return;

        playerSocket.join(nextRoom.id);
        playerSocket.emit('matchFound', {
          roomId: nextRoom.id,
          playerIndex: entry.playerIndex,
          players: publicPlayers(nextRoom)
        });
      });

      cleanupRoom(room.id);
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

      socket.emit('roomState', serializeRoomState(room, player.playerIndex));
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

    socket.on('submitTurnAction', ({ roomId, action, cheatBoost } = {}) => {
      const room = getRoom(roomId) || getRoomBySocket(socket.id);
      const player = getPlayer(room, socket.id);
      if (!room || !player || room.phase !== 'battle' || !room.turnDeadline) return;

      const normalizedAction = normalizeAction(action);
      if (!normalizedAction) {
        socket.emit('turnError', { error: 'Unknown action.' });
        return;
      }

      const availabilityError = validateActionAvailability(player, normalizedAction);
      if (availabilityError) {
        socket.emit('turnError', { error: availabilityError });
        return;
      }

      room.pendingActions.set(player.playerIndex, {
        action: normalizedAction,
        cheatBoost: Boolean(cheatBoost)
      });
      if (cheatBoost) {
        player.stats.cheatUsed = true;
      }
      socket.emit('turnActionAccepted', { action: normalizedAction, turnNumber: room.turnNumber });
      io.to(room.id).emit('turnProgress', {
        playersSubmitted: Array.from(room.pendingActions.keys()).sort((a, b) => a - b)
      });

      if (room.pendingActions.size === room.players.length) {
        resolveTurn(io, room, 'submitted');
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
  room.turnNumber = 0;
  room.pendingActions.clear();
  room.lastRound = null;

  io.to(room.id).emit('battleStart', {
    roomId: room.id,
    players: publicPlayers(room),
    startedAt: room.battleStartedAt,
    maxTurns: room.maxTurns,
    turnDurationMs: room.turnDurationMs
  });

  room.transitionTimer = setTimeout(() => {
    const activeRoom = getRoom(room.id);
    if (!activeRoom || activeRoom.ended || activeRoom.transitioningPlayers.size === 0) return;

    const missing = activeRoom.transitioningPlayers;
    const winner = activeRoom.players.find((player) => !missing.has(player.playerIndex));
    finishGame(io, activeRoom, winner ? winner.playerIndex : null, 'disconnect');
  }, BATTLE_TRANSITION_GRACE_MS);

  beginTurn(io, room);
}

function beginTurn(io, room) {
  if (!room || room.ended || room.phase !== 'battle') return;

  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }

  room.turnNumber += 1;
  room.pendingActions = new Map();
  room.turnDeadline = Date.now() + room.turnDurationMs;

  io.to(room.id).emit('turnStarted', {
    turnNumber: room.turnNumber,
    turnDurationMs: room.turnDurationMs,
    turnDeadline: room.turnDeadline,
    players: publicPlayers(room)
  });

  room.turnTimer = setTimeout(() => {
    const activeRoom = getRoom(room.id);
    if (!activeRoom || activeRoom.ended || activeRoom.phase !== 'battle') return;
    resolveTurn(io, activeRoom, 'timeout');
  }, room.turnDurationMs + 25);
}

function resolveTurn(io, room, resolutionType) {
  if (!room || room.ended || room.phase !== 'battle') return;

  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }

  room.turnDeadline = 0;

  const round = buildRoundResult(room, resolutionType);
  room.lastRound = round;

  io.to(room.id).emit('turnResolved', round);

  const winner = findWinner(room);
  if (winner !== undefined) {
    finishGame(io, room, winner, winner ? 'hp' : 'draw');
    return;
  }

  if (room.turnNumber >= room.maxTurns) {
    finishGame(io, room, decideWinnerByHp(room), 'turn-limit');
    return;
  }

  room.roundTimer = setTimeout(() => {
    const activeRoom = getRoom(room.id);
    if (!activeRoom || activeRoom.ended) return;
    beginTurn(io, activeRoom);
  }, ROUND_REVEAL_MS);
}

function buildRoundResult(room, resolutionType) {
  const p1 = getPlayer(room, 1);
  const p2 = getPlayer(room, 2);
  const entry1 = room.pendingActions.get(1) || { action: 'stay', cheatBoost: false };
  const entry2 = room.pendingActions.get(2) || { action: 'stay', cheatBoost: false };
  const a1 = entry1.action;
  const a2 = entry2.action;
  const players = [p1, p2];
  const actions = { 1: a1, 2: a2 };
  const cheatBoost = { 1: Boolean(entry1.cheatBoost), 2: Boolean(entry2.cheatBoost) };
  const beforeHp = { 1: p1.hp, 2: p2.hp };
  const damage = { 1: 0, 2: 0 };
  const blocked = { 1: false, 2: false };
  const dodged = { 1: false, 2: false };
  const statuses = { 1: [], 2: [] };
  const log = [];

  players.forEach((player) => {
    const action = actions[player.playerIndex];
    if (action === 'attack') {
      player.actionsRemaining.attack = Math.max(0, player.actionsRemaining.attack - 1);
      player.stats.attacksSent += 1;
    } else if (action === 'defend') {
      player.actionsRemaining.defend = Math.max(0, player.actionsRemaining.defend - 1);
      player.stats.defendsUsed += 1;
      statuses[player.playerIndex].push('Raised a shield.');
      log.push(`${player.username} braced for impact.`);
    } else if (action === 'dodge') {
      player.actionsRemaining.dodge = Math.max(0, player.actionsRemaining.dodge - 1);
      statuses[player.playerIndex].push('Prepared a quick sidestep.');
      log.push(`${player.username} looked for an opening to evade.`);
    }
    if (action === 'stay') {
      player.stats.staysUsed += 1;
      statuses[player.playerIndex].push('Stayed still and watched closely.');
      log.push(`${player.username} stayed calm and conserved energy.`);
    }
  });

  const attackEvents = [
    resolveAttack(p1, p2, a1, a2, cheatBoost[1], blocked, dodged, statuses, log),
    resolveAttack(p2, p1, a2, a1, cheatBoost[2], blocked, dodged, statuses, log)
  ].filter(Boolean);

  attackEvents.forEach(({ target, amount }) => {
    const updated = applyDamage(room, target.playerIndex, amount);
    if (updated) {
      damage[target.playerIndex] += amount;
    }
  });

  players.forEach((player) => {
    player.stats.finalHP = player.hp;
  });

  return {
    turnNumber: room.turnNumber,
    resolutionType,
    players: room.players.map((player) => ({
      playerIndex: player.playerIndex,
      username: player.username,
      hp: player.hp,
      beforeHp: beforeHp[player.playerIndex],
      action: actions[player.playerIndex],
      cheatBoost: cheatBoost[player.playerIndex],
      damageTaken: damage[player.playerIndex],
      blocked: blocked[player.playerIndex],
      dodged: dodged[player.playerIndex],
      actionsRemaining: { ...player.actionsRemaining },
      statuses: statuses[player.playerIndex]
    })),
    log
  };
}

function resolveAttack(attacker, defender, attackerAction, defenderAction, cheatBoost, blocked, dodged, statuses, log) {
  if (attackerAction !== 'attack') return null;

  const baseDamage = cheatBoost ? 48 : 24;
  if (cheatBoost) {
    statuses[attacker.playerIndex].push('Cheat power doubled the strike.');
  }
  if (defenderAction === 'dodge') {
    defender.stats.attacksDodged += 1;
    dodged[defender.playerIndex] = true;
    statuses[defender.playerIndex].push('Dodged the attack completely.');
    log.push(`${attacker.username}${cheatBoost ? ' unleashed a boosted strike,' : ' lunged,'} but ${defender.username} dodged cleanly.`);
    return null;
  }

  if (defenderAction === 'defend') {
    const reduced = cheatBoost ? 16 : 8;
    blocked[defender.playerIndex] = true;
    statuses[defender.playerIndex].push('Reduced the hit with a shield.');
    log.push(`${attacker.username}${cheatBoost ? ' used a cheat boost,' : ' attacked,'} but ${defender.username} defended and only lost ${reduced} HP.`);
    return { target: defender, amount: reduced };
  }

  if (defenderAction === 'stay') {
    statuses[defender.playerIndex].push('Was hit while standing still.');
  }

  log.push(`${attacker.username}${cheatBoost ? ' landed a doubled cheat strike' : ' struck'} ${defender.username} for ${baseDamage} HP.`);
  return { target: defender, amount: baseDamage };
}

function findWinner(room) {
  const living = room.players.filter((player) => player.hp > 0);
  if (living.length === 2) return undefined;
  if (living.length === 0) return null;
  return living[0].playerIndex;
}

function decideWinnerByHp(room) {
  const [p1, p2] = room.players;
  if (p1.hp === p2.hp) return null;
  return p1.hp > p2.hp ? p1.playerIndex : p2.playerIndex;
}

function finishGame(io, room, winnerIndex, reason) {
  if (!room || room.ended) return;

  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
  if (room.roundTimer) {
    clearTimeout(room.roundTimer);
    room.roundTimer = null;
  }
  room.ended = true;
  room.phase = 'gameover';

  const winner = winnerIndex ? room.players.find((player) => player.playerIndex === winnerIndex) : null;
  const loser = winner
    ? room.players.find((player) => player.playerIndex !== winner.playerIndex)
    : null;

  updateScoreboard(winner, loser);
  const stats = serializeRoomStats(room, winnerIndex, reason);
  stats.turnsPlayed = room.turnNumber;
  stats.lastRound = room.lastRound;
  io.to(room.id).emit('gameOver', stats);

  room.cleanupTimer = setTimeout(() => cleanupRoom(room.id), 30000);
}

function serializeRoomState(room, playerIndex) {
  return {
    roomId: room.id,
    phase: room.phase,
    startedAt: room.battleStartedAt,
    playerIndex,
    players: publicPlayers(room),
    turnNumber: room.turnNumber,
    turnDeadline: room.turnDeadline,
    turnDurationMs: room.turnDurationMs,
    maxTurns: room.maxTurns,
    pendingPlayers: Array.from(room.pendingActions.keys()).sort((a, b) => a - b),
    lastRound: room.lastRound
  };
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
    actionsRemaining: { ...player.actionsRemaining },
    stats: player.stats
  }));
}

function validateActionAvailability(player, action) {
  if (action === 'attack' && player.actionsRemaining.attack <= 0) {
    return 'You have no attacks left.';
  }
  if (action === 'defend' && player.actionsRemaining.defend <= 0) {
    return 'You have already used defend.';
  }
  if (action === 'dodge' && player.actionsRemaining.dodge <= 0) {
    return 'You have already used dodge.';
  }
  return null;
}

function normalizeAction(action) {
  const value = typeof action === 'string' ? action.trim().toLowerCase() : '';
  return ACTIONS.has(value) ? value : null;
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }

  return Math.max(min, Math.min(max, number));
}

module.exports = { registerSocketHandlers };
