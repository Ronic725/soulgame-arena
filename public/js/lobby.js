if (!SBA.requireAuth()) {
  throw new Error('Auth required');
}

const canvas = document.getElementById('lobbyCanvas');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('lobbyStatus');
const socket = SBA.getSocket();
const roomId = SBA.getRoomId();
const match = JSON.parse(sessionStorage.getItem('sba_match') || '{}');

const ASSET_DEFS = {
  player1: { src: '/assets/sprites/player_red_sprite.png', transparentBlack: true },
  player2: { src: '/assets/sprites/player_blue_sprite.png', transparentBlack: true },
  lawn: { src: '/assets/tiles/lawn.png' },
  firebird: { src: '/assets/tiles/hkust_firebird.png', transparentBlack: true },
  shaw: { src: '/assets/tiles/hkust_shaw.png' }
};
const assets = loadAssets(ASSET_DEFS);
const WORLD = { width: 2000, height: 1400 };
const ARENA = { x: 900, y: 600, width: 200, height: 200 };
const keys = new Set();
const players = new Map();
const lobbyAudio = new Audio('/assets/audio/lobby-bgm.mp3');
let audioContext = null;
let audioUnlocked = false;
let localIndex = Number(sessionStorage.getItem('sba_playerIndex') || match.playerIndex || 1);
let localPlayer = {
  playerIndex: localIndex,
  username: SBA.getUsername(),
  x: localIndex === 1 ? 280 : 340,
  y: 320,
  direction: 'down',
  frame: 0,
  ready: false
};
let lastTime = performance.now();
let lastMoveEmit = 0;
let readySent = false;
let statusMessage = 'Entering lobby...';

players.set(localIndex, localPlayer);

if (!roomId) {
  window.location.href = '/index.html';
}

function setStatus(message) {
  statusMessage = message;
  statusEl.textContent = message;
}

function getAudioContext() {
  if (!audioContext) {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
  }
  return audioContext;
}

function unlockAudio() {
  const audio = getAudioContext();
  if (audio.state === 'suspended') {
    audio.resume();
  }
  audioUnlocked = true;
  startLobbyBgm();
}

function startLobbyBgm() {
  if (!audioUnlocked) return;
  lobbyAudio.loop = true;
  lobbyAudio.volume = 0.35;
  lobbyAudio.play().catch(() => {});
}

function playLobbyChime(freqA = 523.25, freqB = 659.25, duration = 0.4, gainValue = 0.03) {
  if (!audioUnlocked) return;
  const audio = getAudioContext();
  const now = audio.currentTime;
  const a = audio.createOscillator();
  const b = audio.createOscillator();
  const gain = audio.createGain();
  a.type = 'triangle';
  b.type = 'sine';
  a.frequency.setValueAtTime(freqA, now);
  b.frequency.setValueAtTime(freqB, now);
  gain.gain.setValueAtTime(gainValue, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  a.connect(gain);
  b.connect(gain);
  gain.connect(audio.destination);
  a.start(now);
  b.start(now);
  a.stop(now + duration);
  b.stop(now + duration);
}

function loadAssets(defs) {
  return Object.fromEntries(
    Object.entries(defs).map(([name, def]) => {
      const asset = { image: new Image(), ready: false };
      asset.image.onload = () => {
        asset.image = def.transparentBlack ? makeBlackTransparent(asset.image) : asset.image;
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

socket.emit('joinRoom', { roomId });

socket.on('roomState', ({ playerIndex, players: roomPlayers }) => {
  unlockAudio();
  localIndex = playerIndex;
  sessionStorage.setItem('sba_playerIndex', String(playerIndex));
  roomPlayers.forEach((player) => players.set(player.playerIndex, { ...player }));
  localPlayer = players.get(localIndex);
  setStatus('Find the glowing ARENA.');
});

socket.on('playerJoinedRoom', ({ players: roomPlayers }) => {
  roomPlayers.forEach((player) => {
    const current = players.get(player.playerIndex) || {};
    players.set(player.playerIndex, { ...current, ...player });
  });
  localPlayer = players.get(localIndex) || localPlayer;
});

socket.on('playerMove', (player) => {
  const current = players.get(player.playerIndex) || {};
  players.set(player.playerIndex, { ...current, ...player });
});

socket.on('readyState', ({ players: states }) => {
  states.forEach(({ playerIndex, ready }) => {
    const player = players.get(playerIndex);
    if (player) player.ready = ready;
  });
  const opponent = [...players.values()].find((player) => player.playerIndex !== localIndex);
  setStatus(opponent && opponent.ready ? 'Both souls are ready...' : 'Waiting for opponent...');
  if (opponent && opponent.ready) {
    playLobbyChime(659.25, 783.99, 0.5, 0.035);
  }
});

socket.on('battleStart', ({ roomId: nextRoomId, players: roomPlayers }) => {
  playLobbyChime(783.99, 987.77, 0.55, 0.05);
  lobbyAudio.pause();
  lobbyAudio.currentTime = 0;
  sessionStorage.setItem('sba_match', JSON.stringify({ roomId: nextRoomId, playerIndex: localIndex, players: roomPlayers }));
  window.location.href = `/battle.html?room=${encodeURIComponent(nextRoomId)}`;
});

socket.on('roomError', () => {
  setStatus('Room expired. Return to the main menu.');
});

window.addEventListener('keydown', (event) => {
  unlockAudio();
  keys.add(event.key.toLowerCase());
});
window.addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));
window.addEventListener('pointerdown', unlockAudio, { once: true });

function update(dt, now) {
  if (!localPlayer) return;

  const input = {
    x: Number(keys.has('arrowright') || keys.has('d')) - Number(keys.has('arrowleft') || keys.has('a')),
    y: Number(keys.has('arrowdown') || keys.has('s')) - Number(keys.has('arrowup') || keys.has('w'))
  };

  if (input.x || input.y) {
    const length = Math.hypot(input.x, input.y);
    const speed = 180;
    localPlayer.x = clamp(localPlayer.x + (input.x / length) * speed * dt, 8, WORLD.width - 8);
    localPlayer.y = clamp(localPlayer.y + (input.y / length) * speed * dt, 8, WORLD.height - 8);
    localPlayer.direction = Math.abs(input.x) > Math.abs(input.y) ? (input.x > 0 ? 'right' : 'left') : input.y > 0 ? 'down' : 'up';
    localPlayer.frame = Math.floor(now / 180) % 3;
  } else {
    localPlayer.frame = 0;
  }

  players.set(localIndex, localPlayer);

  if (now - lastMoveEmit > 50) {
    lastMoveEmit = now;
    socket.emit('playerMove', {
      roomId,
      x: localPlayer.x,
      y: localPlayer.y,
      direction: localPlayer.direction,
      frame: localPlayer.frame
    });
  }

  if (!readySent && intersects(localPlayer, ARENA)) {
    readySent = true;
    localPlayer.ready = true;
    socket.emit('playerReady', { roomId });
    setStatus('Waiting for opponent...');
  }
}

function draw(now) {
  const camera = {
    x: clamp(localPlayer.x - canvas.width / 2, 0, WORLD.width - canvas.width),
    y: clamp(localPlayer.y - canvas.height / 2, 0, WORLD.height - canvas.height)
  };

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(-camera.x, -camera.y);
  drawWorld(now);
  [...players.values()].forEach(drawPlayer);
  ctx.restore();

  if (statusMessage.includes('Waiting')) {
    ctx.font = '16px "Press Start 2P"';
    ctx.fillStyle = '#ffd166';
    ctx.textAlign = 'center';
    ctx.fillText('Waiting for opponent...', canvas.width / 2, 42);
  }
}

function drawWorld(now) {
  if (assets.lawn.ready) {
    const lawn = assets.lawn.image;
    ctx.drawImage(lawn, 180, 0, lawn.width - 180, 430, 0, 0, WORLD.width, WORLD.height);
  } else {
    ctx.fillStyle = '#4d9a4f';
    ctx.fillRect(0, 0, WORLD.width, WORLD.height);
  }

  drawBuilding(180, 190, 310, 130, 'Academic Building', '#635c8f');
  drawAssetOrBuilding(assets.shaw, 1280, 225, 360, 225, 'Shaw Auditorium', '#75648e');
  drawFirebird(580, 680);

  const treePositions = [[320, 760], [460, 1020], [720, 390], [1160, 940], [1530, 660], [1720, 1040], [1120, 220], [820, 1030]];
  treePositions.forEach(([x, y]) => drawTree(x, y));

  const glow = 0.5 + Math.sin(now / 180) * 0.5;
  ctx.fillStyle = 'rgba(79, 195, 247, 0.18)';
  ctx.fillRect(ARENA.x - 22, ARENA.y - 22, ARENA.width + 44, ARENA.height + 44);
  ctx.strokeStyle = `rgba(79, 195, 247, ${0.5 + glow * 0.5})`;
  ctx.lineWidth = 6;
  ctx.strokeRect(ARENA.x, ARENA.y, ARENA.width, ARENA.height);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fillRect(ARENA.x, ARENA.y, ARENA.width, ARENA.height);
  ctx.font = '16px "Press Start 2P"';
  ctx.textAlign = 'center';
  ctx.fillStyle = glow > 0.35 ? '#ffffff' : '#4fc3f7';
  ctx.fillText('ARENA', ARENA.x + ARENA.width / 2, ARENA.y + 110);
}

function drawBuilding(x, y, w, h, label, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#1a1a2e';
  for (let wx = x + 18; wx < x + w - 18; wx += 38) {
    for (let wy = y + 22; wy < y + h - 28; wy += 32) {
      ctx.fillRect(wx, wy, 16, 16);
    }
  }
  ctx.fillStyle = '#f7f7ff';
  ctx.font = '16px "Press Start 2P"';
  ctx.textAlign = 'center';
  ctx.fillText(label, x + w / 2, y + h + 32);
}

function drawAssetOrBuilding(asset, x, y, w, h, label, color) {
  if (asset.ready) {
    ctx.drawImage(asset.image, x, y, w, h);
    ctx.fillStyle = '#f7f7ff';
    ctx.font = '16px "Press Start 2P"';
    ctx.textAlign = 'center';
    ctx.fillText(label, x + w / 2, y + h + 32);
    return;
  }
  drawBuilding(x, y, w, h, label, color);
}

function drawTree(x, y) {
  ctx.fillStyle = '#633b22';
  ctx.fillRect(x + 13, y + 24, 8, 24);
  ctx.fillStyle = '#194d2f';
  ctx.fillRect(x + 4, y + 12, 24, 20);
  ctx.fillStyle = '#236d3c';
  ctx.fillRect(x, y + 22, 32, 18);
  ctx.fillStyle = '#2b8a46';
  ctx.fillRect(x + 8, y, 18, 18);
}

function drawFirebird(x, y) {
  if (assets.firebird.ready) {
    ctx.drawImage(assets.firebird.image, x - 34, y - 92, 132, 198);
    return;
  }
  ctx.fillStyle = '#5b4b3b';
  ctx.fillRect(x + 18, y + 46, 28, 18);
  ctx.fillStyle = '#ff9f1c';
  ctx.beginPath();
  ctx.moveTo(x + 32, y);
  ctx.lineTo(x + 62, y + 38);
  ctx.lineTo(x + 38, y + 30);
  ctx.lineTo(x + 30, y + 50);
  ctx.lineTo(x + 24, y + 28);
  ctx.lineTo(x, y + 36);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ff5e1a';
  ctx.fillRect(x + 29, y + 18, 8, 28);
}

function drawPlayer(player) {
  const color = player.playerIndex === 1 ? '#e94560' : '#4fc3f7';
  drawPlayerSprite(player, color);
  ctx.font = '16px "Press Start 2P"';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(player.username || `P${player.playerIndex}`, player.x, player.y - 26);
  ctx.fillStyle = player.ready ? '#6aff8f' : '#ffd166';
  ctx.fillText(player.ready ? 'READY' : 'WAITING', player.x, player.y - 48);
}

function drawPlayerSprite(player, color) {
  const asset = assets[player.playerIndex === 1 ? 'player1' : 'player2'];
  if (!asset.ready) {
    drawHeart(player.x, player.y, color, 1);
    return;
  }

  const directionRows = { down: 0, left: 1, right: 2, up: 3 };
  const cols = 3;
  const rows = 4;
  const frame = Math.max(0, Math.min(cols - 1, player.frame || 0));
  const row = directionRows[player.direction] || 0;
  const frameWidth = Math.round(asset.image.width / cols);
  const frameHeight = Math.round(asset.image.height / rows);
  const sx = frame * frameWidth;
  const sy = row * frameHeight;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    asset.image,
    sx,
    sy,
    frameWidth,
    frameHeight,
    player.x - 22,
    player.y - 24,
    44,
    44
  );
  ctx.restore();
}

function drawHeart(x, y, color, scale) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 7);
  ctx.bezierCurveTo(-20, -8, -8, -20, 0, -10);
  ctx.bezierCurveTo(8, -20, 20, -8, 0, 7);
  ctx.fill();
  ctx.restore();
}

function loop(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  update(dt, now);
  draw(now);
  requestAnimationFrame(loop);
}

function intersects(player, rect) {
  return player.x >= rect.x && player.x <= rect.x + rect.width && player.y >= rect.y && player.y <= rect.y + rect.height;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

setStatus('Connecting...');
requestAnimationFrame(loop);
