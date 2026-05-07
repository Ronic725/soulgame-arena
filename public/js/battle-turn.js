if (!SBA.requireAuth()) {
  throw new Error('Auth required');
}

const canvas = document.getElementById('battleCanvas');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('battleStatus');
const messageEl = document.getElementById('battleMessage');
const turnInfoEl = document.getElementById('turnInfo');
const actionButtons = Array.from(document.querySelectorAll('.turn-action'));
const instructionModal = document.getElementById('instructionModal');
const closeInstructionButton = document.getElementById('closeInstructionButton');
const socket = SBA.getSocket();
const roomId = SBA.getRoomId();
const match = JSON.parse(sessionStorage.getItem('sba_match') || '{}');
const battleAudio = new Audio('/assets/audio/battle-bgm.mp3');

const ASSET_DEFS = {
  player1: { src: '/assets/sprites/player_red_sprite.png', transparentBlack: true },
  player2: { src: '/assets/sprites/player_blue_sprite.png', transparentBlack: true },
  boss: { src: '/assets/sprites/npcboss_sprite.png', transparentBlack: true },
  projectile: { src: '/assets/attacks/attack_projectiles_sprite.png', transparentBlack: true, frames: computeProjectileSpriteFrames }
};
const assets = loadAssets(ASSET_DEFS);
const PLAYER_BOX = {
  1: { x: 85, y: 178, width: 250, height: 250 },
  2: { x: 465, y: 178, width: 250, height: 250 }
};
const ACTION_LABELS = {
  attack: 'Attack',
  defend: 'Defend',
  dodge: 'Dodge',
  stay: 'Stay'
};
const ACTION_KEYS = {
  attack: '1',
  defend: '2',
  dodge: '3',
  stay: '4'
};

let playerIndex = Number(sessionStorage.getItem('sba_playerIndex') || match.playerIndex || 1);
let opponentIndex = playerIndex === 1 ? 2 : 1;
let players = normalizePlayers(match.players || []);
let selectedAction = null;
let lockedAction = null;
let gameOver = false;
let latency = 0;
let battleStartAt = Date.now();
let turnNumber = 0;
let maxTurns = 12;
let turnDeadline = 0;
let turnDurationMs = 20000;
let latestRound = null;
let lastResolvedAt = 0;
let npcMood = 'idle';
let actionFx = [];
let cheatArmed = false;
let homeBgmStopped = false;
let audioContext = null;
let audioUnlocked = false;
let battleBgmStarted = false;
let instructionOpen = true;

if (!roomId) {
  window.location.href = '/index.html';
}

function setMessage(message) {
  messageEl.textContent = message || '';
}

function setTurnInfo(message) {
  turnInfoEl.textContent = message || '';
}

function showInstructions() {
  instructionOpen = true;
  instructionModal.classList.remove('hidden');
  disableActionButtons(true);
}

function hideInstructions() {
  instructionOpen = false;
  instructionModal.classList.add('hidden');
  if (!lockedAction && !gameOver) {
    disableActionButtons(false);
    refreshActionButtons();
    const me = localPlayer();
    if (me) {
      setTurnInfo('Choose one action for this turn.');
    }
  }
}

function loadAssets(defs) {
  return Object.fromEntries(
    Object.entries(defs).map(([name, def]) => {
      const asset = { image: new Image(), ready: false };
      asset.image.onload = () => {
        asset.image = def.transparentBlack ? makeBlackTransparent(asset.image) : asset.image;
        if (typeof def.frames === 'function') {
          asset.frames = def.frames(asset.image);
        }
        asset.ready = true;
      };
      asset.image.src = def.src;
      return [name, asset];
    })
  );
}

function makeBlackTransparent(image) {
  const offscreen = document.createElement('canvas');
  offscreen.width = image.naturalWidth;
  offscreen.height = image.naturalHeight;
  const offscreenCtx = offscreen.getContext('2d');
  offscreenCtx.drawImage(image, 0, 0);
  const pixels = offscreenCtx.getImageData(0, 0, offscreen.width, offscreen.height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const total = pixels.data[i] + pixels.data[i + 1] + pixels.data[i + 2];
    if (total < 18) pixels.data[i + 3] = 0;
  }
  offscreenCtx.putImageData(pixels, 0, 0);
  return offscreen;
}

function computeProjectileSpriteFrames(image) {
  const cols = 3;
  const rows = 2;
  const frameWidth = Math.round(image.width / cols);
  const frameHeight = Math.round(image.height / rows);
  return Array.from({ length: rows }, (_, row) =>
    Array.from({ length: cols }, (_, col) => ({
      sx: col * frameWidth,
      sy: row * frameHeight,
      sw: frameWidth,
      sh: frameHeight
    }))
  );
}

function normalizePlayers(list) {
  const normalized = Array.isArray(list) ? list.map((player) => ({
    ...player,
    actionsRemaining: {
      attack: 0,
      defend: 0,
      dodge: 0,
      ...(player.actionsRemaining || {})
    },
    stats: {
      finalHP: player.hp ?? 100,
      damageTaken: 0,
      attacksSent: 0,
      attacksDodged: 0,
      defendsUsed: 0,
      staysUsed: 0,
      cheatUsed: false,
      ...(player.stats || {})
    }
  })) : [];
  return normalized.sort((a, b) => a.playerIndex - b.playerIndex);
}

function getPlayer(index) {
  return players.find((player) => player.playerIndex === index);
}

function updatePlayers(nextPlayers) {
  players = normalizePlayers(nextPlayers);
}

function localPlayer() {
  return getPlayer(playerIndex);
}

socket.emit('joinRoom', { roomId });

socket.on('roomState', (state) => {
  playerIndex = state.playerIndex;
  opponentIndex = playerIndex === 1 ? 2 : 1;
  battleStartAt = state.startedAt || battleStartAt;
  turnNumber = state.turnNumber || 0;
  maxTurns = state.maxTurns || maxTurns;
  turnDeadline = state.turnDeadline || 0;
  turnDurationMs = state.turnDurationMs || turnDurationMs;
  updatePlayers(state.players || players);
  latestRound = state.lastRound || latestRound;

  if (state.phase !== 'battle') {
    setMessage('Waiting for both souls to enter the void...');
    setTurnInfo('Battle has not started yet.');
    disableActionButtons(true);
  } else {
    setMessage('Choose one action each round. Attack x3, Defend x1, Dodge x1, Stay unlimited.');
    syncTurnUi(state.pendingPlayers || []);
  }
  if (state.phase !== 'battle') {
    cheatArmed = false;
  }
  refreshActionButtons();
});

socket.on('battleStart', ({ players: roomPlayers, startedAt, maxTurns: nextMaxTurns, turnDurationMs: nextTurnDurationMs }) => {
  updatePlayers(roomPlayers || players);
  battleStartAt = startedAt || Date.now();
  maxTurns = nextMaxTurns || maxTurns;
  turnDurationMs = nextTurnDurationMs || turnDurationMs;
  npcMood = 'attack';
  setTimeout(() => {
    npcMood = 'idle';
  }, 700);
  startBattleBgm();
  stopHomeBgm();
  setMessage('The duel begins. Limited moves, six rounds, no wasted turns.');
  refreshActionButtons();
  showInstructions();
});

socket.on('turnStarted', ({ turnNumber: nextTurn, turnDeadline: nextDeadline, turnDurationMs: nextDuration, players: nextPlayers }) => {
  turnNumber = nextTurn;
  turnDeadline = nextDeadline;
  turnDurationMs = nextDuration || turnDurationMs;
  updatePlayers(nextPlayers || players);
  selectedAction = null;
  lockedAction = null;
  latestRound = null;
  cheatArmed = false;
  npcMood = 'idle';
  setMessage(`Turn ${turnNumber} started. Choose wisely.`);
  setTurnInfo('Pick one action. Press Space before attacking to double that attack.');
  syncActionSelection();
  disableActionButtons(false);
  refreshActionButtons();
  if (instructionOpen) {
    disableActionButtons(true);
  }
});

socket.on('turnProgress', ({ playersSubmitted = [] }) => {
  const opponentSubmitted = playersSubmitted.includes(opponentIndex);
  if (lockedAction) {
    setTurnInfo(opponentSubmitted ? 'Both players are ready. Resolving...' : 'Action locked. Waiting for your opponent.');
  } else {
    setTurnInfo(opponentSubmitted ? 'Opponent has locked an action. Choose yours now.' : 'Choose one action for this turn.');
  }
});

socket.on('turnActionAccepted', ({ action, turnNumber: acknowledgedTurn }) => {
  lockedAction = action;
  if (acknowledgedTurn === turnNumber) {
    setTurnInfo('Action locked. Waiting for your opponent.');
  }
  syncActionSelection();
  disableActionButtons(true);
});

socket.on('turnResolved', (round) => {
  latestRound = round;
  turnNumber = round.turnNumber;
  lastResolvedAt = performance.now();
  cheatArmed = false;
  npcMood = 'attack';
  updatePlayersFromRound(round);
  queueRoundEffects(round);
  renderRoundMessages(round);
  setTimeout(() => {
    npcMood = 'idle';
  }, 1200);
  refreshActionButtons();
});

socket.on('turnError', ({ error }) => {
  setTurnInfo(error || 'Unable to lock your action.');
});

socket.on('opponentDisconnected', ({ message }) => {
  setMessage(`${message} Auto-win in 3 seconds...`);
  disableActionButtons(true);
});

socket.on('gameOver', (stats) => {
  gameOver = true;
  playGameOverSound(stats.winner === playerIndex);
  battleAudio.pause();
  battleAudio.currentTime = 0;
  sessionStorage.setItem('sba_gameover', JSON.stringify(stats));
  const winner = stats.winner || 'draw';
  setTimeout(() => {
    window.location.href = `/gameover.html?room=${encodeURIComponent(stats.roomId)}&winner=${encodeURIComponent(winner)}`;
  }, 900);
});

actionButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const action = button.dataset.action;
    if (!action || lockedAction || gameOver || instructionOpen) return;
    unlockAudio();
    selectedAction = action;
    syncActionSelection();
    socket.emit('submitTurnAction', { roomId, action, cheatBoost: cheatArmed && action === 'attack' });
    setTurnInfo(`Locking ${ACTION_LABELS[action]}${cheatArmed && action === 'attack' ? ' with CHEAT BOOST' : ''}...`);
    if (cheatArmed && action === 'attack') {
      playTone(880, 0.12, 'square', 0.05);
    }
    cheatArmed = false;
  });
});

window.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'i') {
    event.preventDefault();
    if (instructionOpen) {
      hideInstructions();
    } else {
      showInstructions();
    }
    return;
  }
  if (instructionOpen || gameOver || lockedAction) return;
  if (event.code === 'Space') {
    event.preventDefault();
    unlockAudio();
    if (remainingUses(localPlayer(), 'attack') > 0) {
      cheatArmed = !cheatArmed;
      setTurnInfo(cheatArmed ? 'Cheat armed: your next Attack this turn will deal double damage.' : 'Cheat disarmed.');
    } else {
      setTurnInfo('No attacks left to boost.');
    }
    return;
  }
  const shortcut = {
    Digit1: 'attack',
    Digit2: 'defend',
    Digit3: 'dodge',
    Digit4: 'stay'
  }[event.code];
  if (shortcut) {
    const button = document.querySelector(`.turn-action[data-action="${shortcut}"]`);
    if (button && !button.disabled) {
      button.click();
    }
  }
});

function syncTurnUi(pendingPlayers) {
  lockedAction = pendingPlayers.includes(playerIndex) ? lockedAction : null;
  disableActionButtons(Boolean(lockedAction));
  syncActionSelection();
  refreshActionButtons();
  if (lockedAction) {
    setTurnInfo('Action locked. Waiting for your opponent.');
  } else {
    setTurnInfo('Choose one action for this turn.');
  }
}

function syncActionSelection() {
  actionButtons.forEach((button) => {
    const isSelected = button.dataset.action === (lockedAction || selectedAction);
    button.classList.toggle('selected', isSelected);
  });
}

function disableActionButtons(disabled) {
  actionButtons.forEach((button) => {
    button.disabled = disabled;
  });
}

function refreshActionButtons() {
  const me = localPlayer();
  actionButtons.forEach((button) => {
    const action = button.dataset.action;
    const remaining = me ? remainingUses(me, action) : null;
    const countText = remaining === null ? '' : remaining === Infinity ? '∞' : String(remaining);
    button.textContent = `${ACTION_LABELS[action]}${countText ? ` (${countText})` : ''}`;
    const unavailable = remaining !== null && remaining <= 0;
    if ((!lockedAction && unavailable) || instructionOpen) {
      button.disabled = true;
    }
    button.classList.toggle('spent', unavailable);
  });
}

function remainingUses(player, action) {
  if (!player || !player.actionsRemaining) return null;
  if (action === 'stay') return Infinity;
  return Number(player.actionsRemaining[action] ?? 0);
}

function updatePlayersFromRound(round) {
  round.players.forEach((roundPlayer) => {
    const current = getPlayer(roundPlayer.playerIndex) || { playerIndex: roundPlayer.playerIndex, stats: {} };
    const existingStats = current.stats || {};
    const hp = roundPlayer.hp;
    const merged = {
      ...current,
      hp,
      stats: {
        ...existingStats,
        finalHP: hp
      },
      actionsRemaining: { ...(roundPlayer.actionsRemaining || current.actionsRemaining || {}) }
    };
    const index = players.findIndex((player) => player.playerIndex === roundPlayer.playerIndex);
    if (index === -1) {
      players.push(merged);
    } else {
      players[index] = merged;
    }
  });
  players.sort((a, b) => a.playerIndex - b.playerIndex);
}

function renderRoundMessages(round) {
  const me = round.players.find((player) => player.playerIndex === playerIndex);
  const opponent = round.players.find((player) => player.playerIndex === opponentIndex);
  if (!me || !opponent) return;

  const summary = [
    `Turn ${round.turnNumber}: you used ${ACTION_LABELS[me.action]}${me.cheatBoost ? ' with CHEAT BOOST' : ''}, opponent used ${ACTION_LABELS[opponent.action]}${opponent.cheatBoost ? ' with CHEAT BOOST' : ''}.`,
    me.damageTaken ? `You lost ${me.damageTaken} HP.` : `You took no damage.`,
    me.blocked ? 'Your defend softened the blow.' : '',
    me.dodged ? 'Your dodge avoided the strike.' : '',
    me.statuses[0] || ''
  ].filter(Boolean).join(' ');

  setMessage(summary);
  setTurnInfo(round.log.join(' '));
}

function queueRoundEffects(round) {
  actionFx = [];
  round.players.forEach((entry) => {
    const box = PLAYER_BOX[entry.playerIndex];
    const centerX = box.x + box.width / 2;
    const centerY = box.y + 116;
    if (entry.action === 'attack') {
      queueEffect({
        kind: 'attack',
        playerIndex: entry.playerIndex,
        x: centerX,
        y: centerY,
        vx: entry.playerIndex === 1 ? 6 : -6,
        life: 900,
        cheatBoost: Boolean(entry.cheatBoost)
      });
      playAttackSound(entry.playerIndex === playerIndex ? 720 : 620, 0.16);
      if (entry.cheatBoost) {
        playTone(960, 0.16, 'sawtooth', 0.05);
      }
    }
    if (entry.action === 'defend') {
      queueEffect({
        kind: 'defend',
        playerIndex: entry.playerIndex,
        x: centerX,
        y: centerY,
        life: 850
      });
      playTone(320, 0.16, 'triangle', 0.06);
      playTone(210, 0.12, 'square', 0.025);
    }
    if (entry.action === 'dodge') {
      queueEffect({
        kind: 'dodge',
        playerIndex: entry.playerIndex,
        x: centerX,
        y: centerY,
        life: 850
      });
      playTone(540, 0.12, 'sawtooth', 0.045);
      playNoiseBurst(0.08, 0.012, 1800);
    }
    if (entry.action === 'stay') {
      queueEffect({
        kind: 'stay',
        playerIndex: entry.playerIndex,
        x: centerX,
        y: centerY,
        life: 750
      });
      playTone(240, 0.12, 'sine', 0.024);
    }
  });
}

function queueEffect(effect) {
  actionFx.push({
    ...effect,
    startedAt: performance.now()
  });
}

function draw(now) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawBackground(now);
  drawPlayers(now);
  drawActionEffects(now);
  drawRoundBanner(now);
  drawHud();
}

function drawBackground(now) {
  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, '#0f1020');
  gradient.addColorStop(0.5, '#121229');
  gradient.addColorStop(1, '#050509');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  drawNpc(now);

  [1, 2].forEach((playerNo) => {
    const box = PLAYER_BOX[playerNo];
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.strokeStyle = playerNo === playerIndex ? '#ffd166' : '#f7f7ff';
    ctx.lineWidth = playerNo === playerIndex ? 3 : 2;
    ctx.strokeRect(box.x, box.y, box.width, box.height);
  });
}

function drawNpc(now) {
  if (assets.boss.ready) {
    const cols = 3;
    const frameWidth = assets.boss.image.width / cols;
    const frameHeight = assets.boss.image.height / 4;
    const frame = Math.floor(now / 180) % cols;
    const row = npcMood === 'attack' ? 1 : 0;
    ctx.save();
    ctx.translate(canvas.width / 2, 88 + Math.sin(now / 400) * 6);
    if (npcMood === 'attack') {
      ctx.translate(Math.sin(now / 30) * 4, 0);
    }
    ctx.drawImage(assets.boss.image, frame * frameWidth, row * frameHeight, frameWidth, frameHeight, -70, -74, 140, 148);
    ctx.restore();
  } else {
    ctx.save();
    ctx.translate(canvas.width / 2, 90);
    ctx.fillStyle = '#16162a';
    ctx.beginPath();
    ctx.moveTo(0, -56);
    ctx.lineTo(60, 50);
    ctx.lineTo(-60, 50);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  ctx.font = '16px "Press Start 2P"';
  ctx.fillStyle = '#f7f7ff';
  ctx.textAlign = 'center';
  ctx.fillText('THE VOID JUDGE', canvas.width / 2, 160);
}

function drawPlayers(now) {
  [1, 2].forEach((index) => {
    const box = PLAYER_BOX[index];
    const player = getPlayer(index);
    if (!player) return;

    const recentlyHit =
      index === playerIndex &&
      performance.now() - lastResolvedAt < 350 &&
      latestRound &&
      latestRound.players.find((entry) => entry.playerIndex === index && entry.damageTaken > 0);
    drawSoul(box, player, index === 1 ? '#e94560' : '#4fc3f7', recentlyHit);

    ctx.font = '16px "Press Start 2P"';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f7f7ff';
    ctx.fillText(player.username || `PLAYER ${index}`, box.x + box.width / 2, box.y + 210);
    ctx.fillStyle = '#bdbde0';
    ctx.fillText(actionSummary(player), box.x + box.width / 2, box.y + 236);

    if (latestRound) {
      const roundPlayer = latestRound.players.find((entry) => entry.playerIndex === index);
      if (roundPlayer) {
        ctx.fillStyle = '#ffffff';
        ctx.fillText(ACTION_LABELS[roundPlayer.action], box.x + box.width / 2, box.y + 32);
        if (roundPlayer.damageTaken > 0) {
          drawFloatingText(`-${roundPlayer.damageTaken}`, box.x + box.width / 2, box.y + 68, '#ff7b8b', now);
        } else if (roundPlayer.blocked) {
          drawFloatingText('BLOCK', box.x + box.width / 2, box.y + 68, '#7dd3fc', now);
        } else if (roundPlayer.dodged) {
          drawFloatingText('DODGE', box.x + box.width / 2, box.y + 68, '#fde68a', now);
        } else if (roundPlayer.action === 'stay') {
          drawFloatingText('STAY', box.x + box.width / 2, box.y + 68, '#c4b5fd', now);
        }
      }
    }
  });
}

function drawActionEffects(now) {
  actionFx = actionFx.filter((effect) => now - effect.startedAt < effect.life);
  actionFx.forEach((effect) => {
    const age = (now - effect.startedAt) / effect.life;
    if (effect.kind === 'attack') {
      drawAttackEffect(effect, age);
    } else if (effect.kind === 'defend') {
      drawDefendEffect(effect, age);
    } else if (effect.kind === 'dodge') {
      drawDodgeEffect(effect, age);
    } else if (effect.kind === 'stay') {
      drawStayEffect(effect, age);
    }
  });
}

function drawAttackEffect(effect, age) {
  const targetBox = PLAYER_BOX[effect.playerIndex === 1 ? 2 : 1];
  const x = effect.x + effect.vx * age * 48;
  const y = effect.y + Math.sin(age * Math.PI) * -20;
  if (assets.projectile.ready) {
    const row = effect.playerIndex === 1 ? 0 : 1;
    const frame = Math.min(2, Math.floor(age * 3));
    const source = assets.projectile.frames[row][frame];
    ctx.save();
    ctx.globalAlpha = 1 - age * 0.3;
    ctx.translate(x, y);
    ctx.rotate(effect.vx > 0 ? 0 : Math.PI);
    if (effect.cheatBoost) {
      ctx.shadowColor = '#ffd166';
      ctx.shadowBlur = 22;
      ctx.scale(1.25, 1.25);
    }
    ctx.drawImage(assets.projectile.image, source.sx, source.sy, source.sw, source.sh, -22, -22, 44, 44);
    ctx.restore();
  } else {
    ctx.save();
    ctx.globalAlpha = 1 - age * 0.3;
    ctx.fillStyle = effect.cheatBoost ? '#ffd166' : effect.playerIndex === 1 ? '#e94560' : '#4fc3f7';
    ctx.beginPath();
    ctx.arc(x, y, effect.cheatBoost ? 14 : 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  if (age > 0.6) {
    const impactX = targetBox.x + targetBox.width / 2;
    const impactY = targetBox.y + 116;
    ctx.save();
    ctx.globalAlpha = (1 - age) * 1.6;
    ctx.strokeStyle = effect.cheatBoost ? 'rgba(255, 209, 102, 0.95)' : 'rgba(255,255,255,0.8)';
    ctx.lineWidth = effect.cheatBoost ? 6 : 4;
    ctx.beginPath();
    ctx.arc(impactX, impactY, (effect.cheatBoost ? 26 : 18) + age * 28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function drawDefendEffect(effect, age) {
  ctx.save();
  ctx.globalAlpha = 0.9 - age * 0.6;
  ctx.strokeStyle = '#7dd3fc';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(effect.x, effect.y, 28 + age * 10, Math.PI * 0.95, Math.PI * 0.05, true);
  ctx.stroke();
  ctx.restore();
}

function drawDodgeEffect(effect, age) {
  ctx.save();
  ctx.globalAlpha = 0.8 - age * 0.6;
  ctx.strokeStyle = '#fde68a';
  ctx.lineWidth = 3;
  for (let i = 0; i < 3; i += 1) {
    ctx.beginPath();
    ctx.moveTo(effect.x - 18 - i * 8, effect.y + 18 - i * 6);
    ctx.lineTo(effect.x + 12 - i * 8, effect.y - 8 - i * 6);
    ctx.stroke();
  }
  ctx.restore();
}

function drawStayEffect(effect, age) {
  ctx.save();
  ctx.globalAlpha = 0.7 - age * 0.5;
  ctx.fillStyle = '#c4b5fd';
  ctx.beginPath();
  ctx.arc(effect.x, effect.y + 28, 8 + age * 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawSoul(box, player, color, flashing) {
  const asset = assets[player.playerIndex === 1 ? 'player1' : 'player2'];
  const centerX = box.x + box.width / 2;
  const centerY = box.y + 128;

  if (asset.ready) {
    const frame = Math.floor(performance.now() / 180) % 3;
    const frameWidth = Math.round(asset.image.width / 3);
    const frameHeight = Math.round(asset.image.height / 4);
    const sx = frame * frameWidth;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.filter = flashing ? 'brightness(2)' : 'none';
    ctx.drawImage(asset.image, sx, 0, frameWidth, frameHeight, centerX - 42, centerY - 50, 84, 84);
    ctx.restore();
  } else {
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.fillStyle = flashing ? '#ffffff' : color;
    ctx.beginPath();
    ctx.moveTo(0, 16);
    ctx.bezierCurveTo(-28, -8, -10, -30, 0, -14);
    ctx.bezierCurveTo(10, -30, 28, -8, 0, 16);
    ctx.fill();
    ctx.restore();
  }
}

function drawFloatingText(text, x, y, color, now) {
  const age = Math.min(1, (performance.now() - lastResolvedAt) / 900);
  ctx.save();
  ctx.globalAlpha = 1 - age * 0.45;
  ctx.fillStyle = color;
  ctx.font = '18px "Press Start 2P"';
  ctx.textAlign = 'center';
  ctx.fillText(text, x, y - age * 20 + Math.sin(now / 120) * 2);
  ctx.restore();
}

function drawRoundBanner(now) {
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
  ctx.fillRect(215, 448, 370, 58);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.strokeRect(215, 448, 370, 58);
  ctx.fillStyle = '#f7f7ff';
  ctx.font = '16px "Press Start 2P"';
  ctx.textAlign = 'center';
  ctx.fillText(`TURN ${Math.max(1, turnNumber)} / ${maxTurns}`, 400, 474);
  if (latestRound) {
    const pulse = 0.7 + Math.sin(now / 160) * 0.3;
    ctx.fillStyle = `rgba(255, 209, 102, ${pulse})`;
    ctx.fillText('Resolution complete. Next turn soon.', 400, 498);
  } else if (lockedAction) {
    ctx.fillStyle = '#ffd166';
    ctx.fillText(`Locked: ${ACTION_LABELS[lockedAction]}`, 400, 498);
  } else {
    ctx.fillStyle = '#4fc3f7';
    ctx.fillText('Action phase active', 400, 498);
  }
  ctx.restore();
}

function drawHud() {
  ctx.font = '16px "Press Start 2P"';
  ctx.textAlign = 'left';
  drawHpBar(70, 548, 1);
  drawHpBar(430, 548, 2);
  const turnSeconds = turnDeadline ? Math.max(0, Math.ceil((turnDeadline - Date.now()) / 1000)) : 0;
  ctx.fillStyle = '#f7f7ff';
  ctx.fillText(`Turn Timer: ${turnSeconds}s`, 70, 585);
  ctx.fillText(`Ping: ${latency}ms`, 548, 585);

  const me = localPlayer();
  statusEl.textContent = me
    ? `${me.username} HP ${me.hp} | ${lockedAction ? `Locked ${ACTION_LABELS[lockedAction]}` : cheatArmed ? 'CHEAT ATTACK ARMED' : 'Choosing action'}`
    : 'Connecting...';
}

function drawHpBar(x, y, index) {
  const player = getPlayer(index);
  const hp = player ? player.hp : 0;
  ctx.fillStyle = '#f7f7ff';
  ctx.fillText(`P${index} HP`, x, y - 10);
  ctx.strokeStyle = '#fff';
  ctx.strokeRect(x + 88, y - 26, 160, 18);
  ctx.fillStyle = index === 1 ? '#e94560' : '#4fc3f7';
  ctx.fillRect(x + 90, y - 24, Math.max(0, hp) * 1.56, 14);
}

function actionSummary(player) {
  const remain = player.actionsRemaining || {};
  return `A${remain.attack ?? 0} D${remain.defend ?? 0} G${remain.dodge ?? 0}`;
}

function updateLatency(now) {
  if (updateLatency.next && now < updateLatency.next) return;
  updateLatency.next = now + 2000;
  const sent = Date.now();
  socket.emit('pingCheck', sent, (echo) => {
    latency = Math.max(0, Date.now() - echo);
  });
}

function getAudioContext() {
  if (!audioContext) {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
  }
  return audioContext;
}

function unlockAudio() {
  const audio = getAudioContext();
  const resume = audio.state === 'suspended' ? audio.resume() : Promise.resolve();
  return resume.then(() => {
    audioUnlocked = true;
    if (battleBgmStarted) {
      startBattleBgm();
    }
  });
}

function playTone(frequency, duration, type = 'sine', gainValue = 0.05) {
  if (!audioUnlocked) return;
  const audio = getAudioContext();
  const now = audio.currentTime;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, now);
  gain.gain.setValueAtTime(gainValue, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.start(now);
  oscillator.stop(now + duration);
}

function playNoiseBurst(duration = 0.12, gainValue = 0.02, highpass = 500) {
  if (!audioUnlocked) return;
  const audio = getAudioContext();
  const bufferSize = Math.floor(audio.sampleRate * duration);
  const buffer = audio.createBuffer(1, bufferSize, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i += 1) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
  }
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const gain = audio.createGain();
  source.buffer = buffer;
  filter.type = 'highpass';
  filter.frequency.setValueAtTime(highpass, audio.currentTime);
  gain.gain.setValueAtTime(gainValue, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
  source.connect(filter);
  filter.connect(gain);
  gain.connect(audio.destination);
  source.start();
}

function playAttackSound(frequency, duration) {
  if (!audioUnlocked) return;
  const audio = getAudioContext();
  const now = audio.currentTime;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = 'square';
  oscillator.frequency.setValueAtTime(frequency, now);
  oscillator.frequency.exponentialRampToValueAtTime(frequency * 0.58, now + duration);
  gain.gain.setValueAtTime(0.07, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.start(now);
  oscillator.stop(now + duration);
  playNoiseBurst(duration * 0.9, 0.015, 900);
}

function startBattleBgm() {
  battleBgmStarted = true;
  if (!audioUnlocked) return;
  battleAudio.loop = true;
  battleAudio.volume = 0.8;
  battleAudio.play().catch(() => {});
}

function playGameOverSound(victory) {
  if (!audioUnlocked) return;
  const now = getAudioContext().currentTime;
  if (victory) {
    playTone(523.25, 0.18, 'triangle', 0.05);
    setTimeout(() => playTone(659.25, 0.18, 'triangle', 0.05), 170);
    setTimeout(() => playTone(783.99, 0.28, 'triangle', 0.06), 340);
    return;
  }
  playTone(293.66, 0.2, 'sawtooth', 0.045);
  setTimeout(() => playTone(246.94, 0.2, 'sawtooth', 0.04), 190);
  setTimeout(() => playTone(196.0, 0.35, 'sawtooth', 0.04), 380);
}

function stopHomeBgm() {
  if (homeBgmStopped) return;
  try {
    window.dispatchEvent(new CustomEvent('sba-stop-home-bgm'));
  } catch (error) {
    return;
  }
  homeBgmStopped = true;
}

function loop(now) {
  if (!gameOver) {
    updateLatency(now);
  }
  draw(now);
  requestAnimationFrame(loop);
}

window.addEventListener('pointerdown', unlockAudio, { once: true });
closeInstructionButton.addEventListener('click', () => {
  unlockAudio().finally(() => {
    startBattleBgm();
    hideInstructions();
  });
});
showInstructions();
setMessage('Choose an action each round. Press Space before Attack to enable cheat double damage.');
setTurnInfo('Waiting for the battle to begin.');
requestAnimationFrame(loop);
