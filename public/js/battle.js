if (!SBA.requireAuth()) {
  throw new Error('Auth required');
}

const canvas = document.getElementById('battleCanvas');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('battleStatus');
const messageEl = document.getElementById('battleMessage');
const socket = SBA.getSocket();
const roomId = SBA.getRoomId();
const match = JSON.parse(sessionStorage.getItem('sba_match') || '{}');

const ASSET_DEFS = {
  player1: { src: '/assets/sprites/player_red_sprite.png', transparentBlack: true },
  player2: { src: '/assets/sprites/player_blue_sprite.png', transparentBlack: true },
  boss: { src: '/assets/sprites/npcboss_sprite.png', transparentBlack: true },
  bone: { src: '/assets/attacks/bone_projectile_sprite.png', transparentBlack: true, frames: computeBoneSpriteFrames },
  blaster: { src: '/assets/attacks/gaster_blaster_sprite.png', transparentBlack: true },
  projectile: { src: '/assets/attacks/attack_projectiles_sprite.png', transparentBlack: true, frames: computeProjectileSpriteFrames },
  platform: { src: '/assets/sprites/platform_bar_sprite.png', transparentBlack: true }
};
const assets = loadAssets(ASSET_DEFS);
const BOX_SIZE = 300;
const SOUL_SIZE = 16;
const GRAVITY_ACCELERATION = 360;
/** Extra gravity while moving upward so the apex does not linger (no “float” at jump peak). */
const GRAVITY_ASCENT_MULTIPLIER = 2.15;
const GRAVITY_JUMP_VELOCITY = -210;
const GRAVITY_MIN_FALL_VELOCITY = 220;
const GRAVITY_FLOATY_START_MS = 500;
const boxes = {
  1: { x: 70, y: 190, width: BOX_SIZE, height: BOX_SIZE },
  2: { x: 430, y: 190, width: BOX_SIZE, height: BOX_SIZE }
};

const keys = new Set();
const hp = { 1: 100, 2: 100 };
const souls = {
  1: { x: 142, y: 142, vx: 0, vy: 0 },
  2: { x: 142, y: 142, vx: 0, vy: 0 }
};

let playerIndex = Number(sessionStorage.getItem('sba_playerIndex') || match.playerIndex || 1);
let opponentIndex = playerIndex === 1 ? 2 : 1;
let players = match.players || [];
let activeAttack = null;
let incomingHazards = [];
let lastTime = performance.now();
let lastMoveEmit = 0;
let lastShot = 0;
let lastDamageAt = 0;
let lastBottomDamageAt = 0;
let cheatActive = false;
let cheatLogged = false;
let gameOver = false;
let battleStartAt = Date.now();
let latency = 0;
let npcMood = 'idle';

if (!roomId) {
  window.location.href = '/index.html';
}

function setMessage(message) {
  messageEl.textContent = message || '';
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
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const spriteCtx = canvas.getContext('2d');
  spriteCtx.drawImage(image, 0, 0);
  const pixels = spriteCtx.getImageData(0, 0, canvas.width, canvas.height);

  return Array.from({ length: rows }, (_, row) =>
    Array.from({ length: cols }, (_, col) => findColoredFrameBounds(pixels, row, col, rows, cols))
  );
}

function computeBoneSpriteFrames(image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const spriteCtx = canvas.getContext('2d');
  spriteCtx.drawImage(image, 0, 0);
  const pixels = spriteCtx.getImageData(0, 0, canvas.width, canvas.height);
  const components = findVisibleSpriteComponents(pixels)
    .filter((component) => component.area > 1000 && component.sw > 30 && component.sh > 30);

  const horizontal = chooseBoneComponent(components, 'horizontal');
  const vertical = chooseBoneComponent(components, 'vertical');

  return {
    horizontal: horizontal ? padSpriteFrame(horizontal, pixels, { x: 4, y: 2 }) : { sx: 35, sy: 70, sw: 620, sh: 130 },
    vertical: vertical ? padSpriteFrame(vertical, pixels, { x: 3, y: 4 }) : { sx: 40, sy: 300, sw: 175, sh: 430 }
  };
}

function findVisibleSpriteComponents(pixels) {
  const { width, height, data } = pixels;
  const visited = new Uint8Array(width * height);
  const components = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const start = y * width + x;
      if (visited[start]) continue;
      visited[start] = 1;
      if (!isVisibleSpritePixel(data, start)) continue;

      const stack = [start];
      let minX = x;
      let minY = y;
      let maxX = x;
      let maxY = y;
      let area = 0;

      while (stack.length > 0) {
        const current = stack.pop();
        const cx = current % width;
        const cy = Math.floor(current / width);
        area += 1;
        minX = Math.min(minX, cx);
        minY = Math.min(minY, cy);
        maxX = Math.max(maxX, cx);
        maxY = Math.max(maxY, cy);

        for (let ny = cy - 1; ny <= cy + 1; ny += 1) {
          for (let nx = cx - 1; nx <= cx + 1; nx += 1) {
            if (nx < 0 || nx >= width || ny < 0 || ny >= height || (nx === cx && ny === cy)) continue;
            const next = ny * width + nx;
            if (visited[next]) continue;
            visited[next] = 1;
            if (isVisibleSpritePixel(data, next)) stack.push(next);
          }
        }
      }

      components.push({ sx: minX, sy: minY, sw: maxX - minX + 1, sh: maxY - minY + 1, area });
    }
  }

  return components;
}

function isVisibleSpritePixel(data, pixelIndex) {
  const index = pixelIndex * 4;
  const alpha = data[index + 3];
  if (alpha <= 0) return false;

  const red = data[index];
  const green = data[index + 1];
  const blue = data[index + 2];
  return red + green + blue > 30;
}

function chooseBoneComponent(components, orientation) {
  const oriented = components.filter((component) => {
    const ratio = component.sw / component.sh;
    return orientation === 'horizontal' ? ratio > 2 : ratio < 0.6;
  });

  return oriented.sort((a, b) => a.sx - b.sx || b.area - a.area)[0];
}

function padSpriteFrame(frame, pixels, padding) {
  const sx = clamp(frame.sx - padding.x, 0, pixels.width);
  const sy = clamp(frame.sy - padding.y, 0, pixels.height);
  const right = clamp(frame.sx + frame.sw + padding.x, 0, pixels.width);
  const bottom = clamp(frame.sy + frame.sh + padding.y, 0, pixels.height);
  return { sx, sy, sw: right - sx, sh: bottom - sy };
}

function findColoredFrameBounds(pixels, row, col, rows, cols) {
  const { width, height, data } = pixels;
  const cellX0 = Math.round((col * width) / cols);
  const cellX1 = Math.round(((col + 1) * width) / cols);
  const cellY0 = Math.round((row * height) / rows);
  const cellY1 = Math.round(((row + 1) * height) / rows);
  let minX = cellX1;
  let minY = cellY1;
  let maxX = cellX0;
  let maxY = cellY0;

  for (let y = cellY0; y < cellY1; y += 1) {
    for (let x = cellX0; x < cellX1; x += 1) {
      const index = (y * width + x) * 4;
      const red = data[index];
      const green = data[index + 1];
      const blue = data[index + 2];
      const alpha = data[index + 3];
      const hasColor = alpha > 0 && Math.max(red, green, blue) > 35 && Math.max(red, green, blue) - Math.min(red, green, blue) > 20;
      if (!hasColor) continue;

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }

  if (maxX < minX || maxY < minY) {
    return { sx: cellX0, sy: cellY0, sw: cellX1 - cellX0, sh: cellY1 - cellY0 };
  }

  const padding = 6;
  const sx = clamp(minX - padding, cellX0, cellX1);
  const sy = clamp(minY - padding, cellY0, cellY1);
  const right = clamp(maxX + padding + 1, cellX0, cellX1);
  const bottom = clamp(maxY + padding + 1, cellY0, cellY1);
  return { sx, sy, sw: right - sx, sh: bottom - sy };
}

socket.emit('joinRoom', { roomId });

socket.on('roomState', (state) => {
  playerIndex = state.playerIndex;
  opponentIndex = playerIndex === 1 ? 2 : 1;
  players = state.players || players;
  players.forEach((player) => {
    hp[player.playerIndex] = player.hp;
  });
  if (state.startedAt) {
    battleStartAt = state.startedAt;
  }
  if (state.phase !== 'battle') {
    setMessage('Waiting for the void to open...');
  }
});

socket.on('battleStart', ({ players: roomPlayers, startedAt }) => {
  players = roomPlayers || players;
  battleStartAt = startedAt || Date.now();
  setMessage('Battle started!');
});

socket.on('opponentMove', (move) => {
  souls[move.playerIndex] = {
    x: move.x,
    y: move.y,
    vx: move.vx,
    vy: move.vy
  };
});

socket.on('npcAttack', (payload) => {
  activeAttack = {
    ...payload,
    receivedAt: Date.now(),
    damageTaken: 0,
    dodgedSent: false
  };
  npcMood = 'attack';
  setTimeout(() => {
    npcMood = 'idle';
  }, 900);
});

socket.on('attackIncoming', (hazard) => {
  incomingHazards.push({
    ...hazard,
    width: hazard.width || 12,
    height: hazard.height || 12,
    age: 0,
    hit: false
  });
});

socket.on('playerHit', ({ playerId, newHP }) => {
  hp[playerId] = newHP;
  if (playerId === playerIndex) {
    lastDamageAt = performance.now();
  }
});

socket.on('opponentDisconnected', ({ message }) => {
  setMessage(`${message} Auto-win in 3 seconds...`);
});

socket.on('gameOver', (stats) => {
  gameOver = true;
  sessionStorage.setItem('sba_gameover', JSON.stringify(stats));
  const winner = stats.winner || 'draw';
  window.location.href = `/gameover.html?room=${encodeURIComponent(stats.roomId)}&winner=${encodeURIComponent(winner)}`;
});

window.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  keys.add(key);

  if (key === 'c') {
    cheatActive = !cheatActive;
    if (cheatActive && !cheatLogged) {
      cheatLogged = true;
    }
    socket.emit('cheatUsed', { roomId, active: cheatActive });
  }

  if (event.code === 'Space') {
    event.preventDefault();
    if (isGravityMode()) {
      jumpInGravityMode();
      return;
    }
    shoot();
  }
});

window.addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));

function shoot() {
  const now = performance.now();
  if (now - lastShot < 1000 || gameOver) return;

  lastShot = now;
  socket.emit('sendAttack', { roomId, fromPlayer: playerIndex, cheatActive });
}

function update(dt, now) {
  const soul = souls[playerIndex];
  const gravityMode = isGravityMode();
  const input = {
    x: Number(keys.has('arrowright') || keys.has('d')) - Number(keys.has('arrowleft') || keys.has('a')),
    y: gravityMode ? 0 : Number(keys.has('arrowdown') || keys.has('s')) - Number(keys.has('arrowup') || keys.has('w'))
  };

  const speed = 240;
  let vx = 0;
  let vy = 0;

  if (gravityMode) {
    vx = input.x * speed;
    const gBase = activeAttack.gravity || GRAVITY_ACCELERATION;
    const g = soul.vy < 0 ? gBase * GRAVITY_ASCENT_MULTIPLIER : gBase;
    vy = soul.vy + g * dt;
  } else if (input.x || input.y) {
    const len = Math.hypot(input.x, input.y);
    vx = (input.x / len) * speed;
    vy = (input.y / len) * speed;
  }

  const nextX = clamp(soul.x + vx * dt, 0, BOX_SIZE - SOUL_SIZE);
  if (gravityMode && shouldApplyMinimumFallSpeed(soul, nextX, vy)) {
    vy = Math.max(vy, GRAVITY_MIN_FALL_VELOCITY);
  }

  const previousY = soul.y;
  soul.x = nextX;
  soul.y = clamp(soul.y + vy * dt, 0, BOX_SIZE - SOUL_SIZE);
  soul.vx = vx;
  soul.vy = vy;
  if (gravityMode) {
    if (soul.y >= BOX_SIZE - SOUL_SIZE && soul.vy > 0) {
      soul.vy = 0;
    }
    resolvePlatforms(soul, previousY);
  }

  if (now - lastMoveEmit > 50) {
    lastMoveEmit = now;
    socket.emit('soulMove', { roomId, playerId: playerIndex, ...soul });
  }

  updateIncomingHazards(dt);
  checkNpcCollision(now);
  updateLatency(now);
}

function isGravityMode() {
  return activeAttack && activeAttack.pattern === 'blueGravity' && attackElapsed(activeAttack) < activeAttack.duration;
}

function jumpInGravityMode() {
  const soul = souls[playerIndex];
  if (canGravityJump(soul)) {
    soul.vy = GRAVITY_JUMP_VELOCITY;
  }
}

function shouldApplyMinimumFallSpeed(soul, nextX, vy) {
  if (attackElapsed(activeAttack) < GRAVITY_FLOATY_START_MS || vy < 0) return false;
  return !isStandingOnGravitySurface(soul, nextX);
}

function canGravityJump(soul) {
  if (soul.y >= BOX_SIZE - SOUL_SIZE - 1) return true;
  if (!activeAttack || !activeAttack.platforms) return false;

  const elapsed = attackElapsed(activeAttack) / 1000;
  return activeAttack.platforms.some((platform) => {
    const py = getGravityPlatformY(platform, elapsed);
    if (!isGravityPlatformVisible(py)) return false;

    const overlapsX = soul.x + SOUL_SIZE > platform.x && soul.x < platform.x + platform.width;
    return overlapsX && Math.abs(soul.y + SOUL_SIZE - py) <= 4;
  });
}

function resolvePlatforms(soul, previousY) {
  if (!activeAttack || !activeAttack.platforms) return;
  const elapsed = attackElapsed(activeAttack) / 1000;
  activeAttack.platforms.forEach((platform) => {
    const py = getGravityPlatformY(platform, elapsed);
    if (!isGravityPlatformVisible(py)) return;

    const fallingOntoPlatform = soul.vy >= 0 && previousY + SOUL_SIZE <= py + 10 && soul.y + SOUL_SIZE >= py;
    const overlapsX = soul.x + SOUL_SIZE > platform.x && soul.x < platform.x + platform.width;
    if (fallingOntoPlatform && overlapsX) {
      soul.y = py - SOUL_SIZE;
      soul.vy = 0;
    }
  });
}

function getGravityPlatformY(platform, elapsedSeconds) {
  return platform.y - platform.speed * elapsedSeconds;
}

function isGravityPlatformVisible(platformY) {
  return platformY > 0 && platformY < BOX_SIZE;
}

function isStandingOnGravitySurface(soul, x = soul.x) {
  if (soul.y >= BOX_SIZE - SOUL_SIZE - 1) return true;
  if (!activeAttack || !activeAttack.platforms) return false;

  const elapsed = attackElapsed(activeAttack) / 1000;
  return activeAttack.platforms.some((platform) => {
    const py = getGravityPlatformY(platform, elapsed);
    if (!isGravityPlatformVisible(py)) return false;

    const overlapsX = x + SOUL_SIZE > platform.x && x < platform.x + platform.width;
    return overlapsX && Math.abs(soul.y + SOUL_SIZE - py) <= 4;
  });
}

function updateIncomingHazards(dt) {
  incomingHazards.forEach((hazard) => {
    hazard.age += dt;
    hazard.x += hazard.vx * dt;
    hazard.y += hazard.vy * dt;

    if (!hazard.hit && hazard.targetId === playerIndex && rectsOverlap(getSoulWorldRect(playerIndex), hazard)) {
      hazard.hit = true;
      dealDamage(hazard.damage || 8, 'soul-shard');
    }
  });

  incomingHazards = incomingHazards.filter((hazard) => hazard.age < 4 && !hazard.hit);
}

function checkNpcCollision(now) {
  if (!activeAttack) return;

  const elapsed = attackElapsed(activeAttack);
  if (activeAttack.pattern === 'boneRain' && elapsed <= activeAttack.duration) {
    activeAttack.bones.forEach((bone) => {
      const localElapsed = elapsed - bone.delay;
      if (localElapsed < 0) return;
      const hazard = {
        x: bone.x,
        y: bone.y + (localElapsed / 1000) * bone.speed,
        width: bone.width,
        height: bone.height
      };
      if (rectsOverlap(souls[playerIndex], hazard)) {
        dealDamage(10, 'bone-rain');
      }
    });
  }

  if (activeAttack.pattern === 'gasterBlaster') {
    if (elapsed > activeAttack.warningMs && elapsed < activeAttack.warningMs + activeAttack.fireMs) {
      const soul = souls[playerIndex];
      const soulCenterX = soul.x + SOUL_SIZE / 2;
      const soulCenterY = soul.y + SOUL_SIZE / 2;
      const laserHalfThickness = ((activeAttack.laserThickness || 34) / 2);
      const hit = activeAttack.beams.some((beam) => isGasterBeamHorizontal(beam)
        ? Math.abs(soulCenterY - getGasterBeamY(beam)) <= laserHalfThickness
        : Math.abs(soulCenterX - getGasterBeamX(beam)) <= laserHalfThickness);
      if (hit && activeAttack.damageTaken < 20) {
        activeAttack.damageTaken += 15;
        dealDamage(Math.min(15, 20 - activeAttack.damageTaken + 15), 'gaster-blaster');
      }
    }
  }

  if (activeAttack.pattern === 'blueGravity') {
    if (elapsed < activeAttack.duration && souls[playerIndex].y >= BOX_SIZE - SOUL_SIZE - 1 && now - lastBottomDamageAt > 1000) {
      lastBottomDamageAt = now;
      dealDamage(5, 'gravity-bottom');
    }
  }

  const done =
    (activeAttack.pattern === 'boneRain' && elapsed > activeAttack.duration + 800) ||
    (activeAttack.pattern === 'gasterBlaster' && elapsed > activeAttack.warningMs + activeAttack.fireMs + 600) ||
    (activeAttack.pattern === 'blueGravity' && elapsed > activeAttack.duration + 600);

  if (done) {
    if (!activeAttack.dodgedSent) {
      socket.emit('attackDodged', { roomId });
    }
    activeAttack = null;
  }
}

function dealDamage(amount, source) {
  const now = performance.now();
  if (now - lastDamageAt < 500) return;

  lastDamageAt = now;
  socket.emit('takeDamage', {
    roomId,
    playerId: playerIndex,
    amount,
    source,
    cheatActive
  });
}

function draw(now) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawNpc(now);
  drawBattleBoxes(now);
  drawHud();
}

function drawNpc(now) {
  if (assets.boss.ready) {
    drawBossSprite(now);
  } else {
    drawFallbackNpc(now);
  }

  ctx.font = '16px "Press Start 2P"';
  ctx.fillStyle = '#f7f7ff';
  ctx.textAlign = 'center';
  ctx.fillText('??? / THE VOID', canvas.width / 2, 160);
}

function drawBossSprite(now) {
  const cols = 3;
  const rows = 4;
  const frameWidth = assets.boss.image.width / cols;
  const frameHeight = assets.boss.image.height / rows;
  const frame = Math.floor(now / 180) % cols;
  const row = npcMood === 'attack' ? 1 + (Math.floor(now / 360) % 2) : 0;

  ctx.save();
  ctx.translate(canvas.width / 2, 88 + Math.sin(now / 400) * 5);
  if (npcMood === 'attack') {
    ctx.translate(Math.sin(now / 28) * 4, 0);
  }
  ctx.drawImage(assets.boss.image, frame * frameWidth, row * frameHeight, frameWidth, frameHeight, -60, -70, 120, 132);
  ctx.restore();
}

function drawFallbackNpc(now) {
  ctx.save();
  ctx.translate(canvas.width / 2, 88 + Math.sin(now / 400) * 5);
  if (npcMood === 'attack') {
    ctx.translate(Math.sin(now / 28) * 4, 0);
  }
  ctx.fillStyle = '#151522';
  ctx.beginPath();
  ctx.moveTo(0, -48);
  ctx.lineTo(54, 46);
  ctx.lineTo(-54, 46);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#050509';
  ctx.beginPath();
  ctx.arc(0, -22, 30, Math.PI, 0);
  ctx.lineTo(30, 18);
  ctx.lineTo(-30, 18);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#e94560';
  ctx.fillRect(-18, -16, 8, 8);
  ctx.fillStyle = '#4fc3f7';
  ctx.fillRect(10, -16, 8, 8);
  ctx.restore();
}

function drawBattleBoxes(now) {
  [1, 2].forEach((index) => {
    const box = boxes[index];
    ctx.fillStyle = '#000';
    ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    drawNpcHazards(box, now);
  });

  drawSharedGasterBlasters(now);

  [1, 2].forEach((index) => {
    const box = boxes[index];
    drawSoul(box, souls[index], index === 1 ? '#e94560' : '#4fc3f7', index === playerIndex && now - lastDamageAt < 500);

    ctx.font = '16px "Press Start 2P"';
    ctx.fillStyle = '#f7f7ff';
    ctx.textAlign = 'center';
    ctx.fillText(`PLAYER ${index}`, box.x + box.width / 2, box.y - 14);
  });

  drawIncomingHazards();
}

function drawNpcHazards(box) {
  if (!activeAttack) return;
  const elapsed = attackElapsed(activeAttack);

  if (activeAttack.pattern === 'boneRain') {
    activeAttack.bones.forEach((bone) => {
      const localElapsed = elapsed - bone.delay;
      if (localElapsed < 0 || localElapsed > activeAttack.duration) return;
      drawBone(box.x + bone.x, box.y + bone.y + (localElapsed / 1000) * bone.speed, bone.width, bone.height);
    });
  }

  if (activeAttack.pattern === 'gasterBlaster') {
    activeAttack.beams.forEach((beam) => {
      const drawWidth = 116;
      const drawHeight = 82;
      const laserThickness = activeAttack.laserThickness || 34;
      if (isGasterBeamHorizontal(beam)) {
        return;
      }

      const laserX = box.x + getGasterBeamX(beam);
      const skullX = Math.round(laserX - drawWidth / 2);
      const skullY = beam.side === 'top' ? box.y - drawHeight + 14 : box.y + box.height - 14;
      drawSkull(skullX, skullY, beam.side, elapsed);

      if (elapsed < activeAttack.warningMs) {
        drawGasterWarning(laserX - laserThickness / 2, beam.side === 'top' ? box.y : box.y + box.height - 40, laserThickness, 40, elapsed);
        return;
      }

      const startY = beam.side === 'top' ? box.y - 34 : box.y;
      const endY = beam.side === 'top' ? box.y + box.height : box.y + box.height + 34;
      drawGasterLaser(laserX, startY, laserX, endY, laserThickness);
    });
  }

  if (activeAttack.pattern === 'blueGravity' && elapsed < activeAttack.duration) {
    const seconds = elapsed / 1000;
    activeAttack.platforms.forEach((platform) => {
      const py = getGravityPlatformY(platform, seconds);
      if (!isGravityPlatformVisible(py)) return;

      drawPlatform(box.x + platform.x, box.y + py, platform.width, platform.height);
    });
  }
}

function drawSharedGasterBlasters(now) {
  if (!activeAttack || activeAttack.pattern !== 'gasterBlaster') return;

  const elapsed = attackElapsed(activeAttack);
  const horizontalBeams = activeAttack.beams.filter(isGasterBeamHorizontal);
  const arenaLeft = boxes[1].x;
  const arenaRight = boxes[2].x + boxes[2].width;
  const arenaTop = boxes[1].y;
  const drawWidth = 116;
  const mouthOffsetX = 92;
  const mouthOffsetY = 44;
  const laserThickness = activeAttack.laserThickness || 34;

  horizontalBeams.forEach((beam) => {
    const laserY = arenaTop + getGasterBeamY(beam);
    const skullY = Math.round(laserY - mouthOffsetY);
    const skullX = beam.side === 'left' ? arenaLeft - drawWidth + 14 : arenaRight - 14;
    drawSkull(skullX, skullY, beam.side, elapsed);

    if (elapsed < activeAttack.warningMs) {
      drawGasterWarning(beam.side === 'left' ? arenaLeft : arenaRight - 40, laserY - laserThickness / 2, 40, laserThickness, elapsed);
      return;
    }

    const mouthWorldX = beam.side === 'left' ? skullX + mouthOffsetX : skullX + (drawWidth - mouthOffsetX);
    const startX = beam.side === 'left' ? mouthWorldX : arenaLeft;
    const endX = beam.side === 'left' ? arenaRight : mouthWorldX;
    drawGasterLaser(startX, laserY, endX, laserY, laserThickness);
  });
}

function isGasterBeamHorizontal(beam) {
  return beam.axis ? beam.axis === 'horizontal' : beam.side === 'left' || beam.side === 'right';
}

function getGasterBeamY(beam) {
  if (Number.isFinite(beam.laserY)) return beam.laserY;
  return (beam.gapY || 0) + (beam.gapHeight || 0) / 2;
}

function getGasterBeamX(beam) {
  if (Number.isFinite(beam.laserX)) return beam.laserX;
  return (beam.gapX || 0) + (beam.gapWidth || 0) / 2;
}

function drawGasterWarning(x, y, width, height, elapsed) {
  ctx.fillStyle = elapsed % 250 < 125 ? 'rgba(255, 56, 100, 0.75)' : 'rgba(255, 56, 100, 0.3)';
  ctx.fillRect(x, y, width, height);
}

function drawGasterLaser(startX, startY, endX, endY, thickness) {
  const horizontal = Math.abs(endX - startX) >= Math.abs(endY - startY);
  const x = Math.min(startX, endX);
  const y = Math.min(startY, endY);
  const width = horizontal ? Math.abs(endX - startX) : thickness;
  const height = horizontal ? thickness : Math.abs(endY - startY);

  ctx.save();
  const gradient = horizontal ? ctx.createLinearGradient(startX, 0, endX, 0) : ctx.createLinearGradient(0, startY, 0, endY);
  gradient.addColorStop(0, 'rgba(79, 195, 247, 0.95)');
  gradient.addColorStop(1, 'rgba(79, 195, 247, 0.55)');
  ctx.fillStyle = gradient;
  ctx.fillRect(horizontal ? x : startX - thickness / 2, horizontal ? startY - thickness / 2 : y, width, height);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.fillRect(
    horizontal ? x : startX - thickness / 6,
    horizontal ? startY - thickness / 6 : y,
    horizontal ? width : thickness / 3,
    horizontal ? thickness / 3 : height
  );
  ctx.restore();
}

function drawIncomingHazards() {
  incomingHazards.forEach((hazard) => {
    if (drawProjectileSprite(hazard)) return;

    ctx.save();
    ctx.translate(hazard.x + hazard.width / 2, hazard.y + hazard.height / 2);
    ctx.rotate(performance.now() / 120);
    ctx.fillStyle = hazard.shooterId === 1 ? '#e94560' : '#4fc3f7';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(8, 0);
    ctx.lineTo(0, 8);
    ctx.lineTo(-8, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  });
}

function drawProjectileSprite(hazard) {
  if (!assets.projectile.ready) return false;

  const cols = 3;
  const row = hazard.shooterId === 1 ? 0 : 1;
  const frame = Math.floor(hazard.age * 8) % cols;
  const frameRect = assets.projectile.frames && assets.projectile.frames[row] && assets.projectile.frames[row][frame];
  const source = frameRect || {
    sx: Math.round((frame * assets.projectile.image.width) / cols),
    sy: Math.round((row * assets.projectile.image.height) / 2),
    sw: Math.round(assets.projectile.image.width / cols),
    sh: Math.round(assets.projectile.image.height / 2)
  };
  const maxSize = 34;
  const scale = maxSize / Math.max(source.sw, source.sh);
  const drawWidth = source.sw * scale;
  const drawHeight = source.sh * scale;

  ctx.save();
  ctx.translate(hazard.x + hazard.width / 2, hazard.y + hazard.height / 2);
  ctx.rotate(Math.atan2(hazard.vy || 0, hazard.vx || 1));
  ctx.drawImage(
    assets.projectile.image,
    source.sx,
    source.sy,
    source.sw,
    source.sh,
    -drawWidth / 2,
    -drawHeight / 2,
    drawWidth,
    drawHeight
  );
  ctx.restore();
  return true;
}

function drawSoul(box, soul, color, flashing) {
  const asset = assets[color === '#e94560' ? 'player1' : 'player2'];
  if (asset.ready) {
    const frame = Math.floor(performance.now() / 180) % 3;
    const frameWidth = asset.image.width / 3;
    const frameHeight = asset.image.height / 4;
    ctx.save();
    ctx.filter = flashing ? 'brightness(2) grayscale(1)' : cheatActive && box === boxes[playerIndex] ? 'sepia(1) saturate(2)' : 'none';
    ctx.drawImage(
      asset.image,
      frame * frameWidth,
      0,
      frameWidth,
      frameHeight,
      box.x + soul.x - 6,
      box.y + soul.y - 8,
      28,
      28
    );
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.translate(box.x + soul.x + SOUL_SIZE / 2, box.y + soul.y + SOUL_SIZE / 2);
  ctx.fillStyle = flashing ? '#ffffff' : cheatActive && box === boxes[playerIndex] ? '#ffd166' : color;
  ctx.beginPath();
  ctx.moveTo(0, 8);
  ctx.bezierCurveTo(-18, -6, -7, -18, 0, -8);
  ctx.bezierCurveTo(7, -18, 18, -6, 0, 8);
  ctx.fill();
  ctx.restore();
}

function drawBone(x, y, w, h) {
  if (assets.bone.ready) {
    const vertical = h > w;
    const source = (assets.bone.frames && assets.bone.frames[vertical ? 'vertical' : 'horizontal']) || {
      sx: vertical ? 40 : 35,
      sy: vertical ? 300 : 70,
      sw: vertical ? 175 : 620,
      sh: vertical ? 430 : 130
    };
    const drawRect = getBoneDrawRect(x, y, w, h, source, vertical);
    ctx.drawImage(
      assets.bone.image,
      source.sx,
      source.sy,
      source.sw,
      source.sh,
      drawRect.x,
      drawRect.y,
      drawRect.width,
      drawRect.height
    );
    return;
  }

  ctx.fillStyle = '#f7f7ff';
  ctx.fillRect(x, y, w, h);
  ctx.beginPath();
  ctx.arc(x + w / 2, y, Math.min(w, h) + 2, 0, Math.PI * 2);
  ctx.arc(x + w / 2, y + h, Math.min(w, h) + 2, 0, Math.PI * 2);
  ctx.fill();
}

function getBoneDrawRect(x, y, width, height, source, vertical) {
  const minLength = 48;
  const lengthPadding = 8;
  const sourceRatio = source.sw / source.sh;
  const drawLength = Math.max((vertical ? height : width) + lengthPadding, minLength);
  const drawWidth = vertical ? Math.round(drawLength * sourceRatio) : drawLength;
  const drawHeight = vertical ? drawLength : Math.round(drawLength / sourceRatio);

  return {
    x: x + width / 2 - drawWidth / 2,
    y: y + height / 2 - drawHeight / 2,
    width: drawWidth,
    height: drawHeight
  };
}

function drawSkull(x, y, side = 'left', elapsed = 0) {
  if (assets.blaster.ready) {
    const cols = 3;
    const frameWidth = assets.blaster.image.width / cols;
    const frame = Math.floor(elapsed / 180) % cols;
    const drawWidth = 116;
    const drawHeight = 82;
    const frameHeight = assets.blaster.image.height;

    ctx.save();
    if (side === 'top' || side === 'bottom') {
      ctx.translate(x + drawWidth / 2, y + drawHeight / 2);
      ctx.rotate(side === 'top' ? Math.PI / 2 : -Math.PI / 2);
      ctx.drawImage(assets.blaster.image, frame * frameWidth, 0, frameWidth, frameHeight, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    } else if (side === 'right') {
      ctx.translate(x + drawWidth, y);
      ctx.scale(-1, 1);
      ctx.drawImage(assets.blaster.image, frame * frameWidth, 0, frameWidth, frameHeight, 0, 0, drawWidth, drawHeight);
    } else {
      ctx.drawImage(assets.blaster.image, frame * frameWidth, 0, frameWidth, frameHeight, x, y, drawWidth, drawHeight);
    }
    ctx.restore();
    return;
  }

  ctx.fillStyle = '#f7f7ff';
  ctx.beginPath();
  ctx.arc(x + 32, y + 16, 24, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#000';
  ctx.fillRect(x + 20, y + 10, 8, 8);
  ctx.fillRect(x + 38, y + 10, 8, 8);
  ctx.fillRect(x + 26, y + 28, 14, 5);
}

function drawPlatform(x, y, width, height) {
  if (assets.platform.ready) {
    ctx.drawImage(assets.platform.image, 0, 188, assets.platform.image.width, 190, x, y, width, height);
    return;
  }

  ctx.fillStyle = '#6aff8f';
  ctx.fillRect(x, y, width, height);
}

function drawHud() {
  ctx.font = '16px "Press Start 2P"';
  ctx.textAlign = 'left';
  drawHpBar(70, 530, 1);
  drawHpBar(430, 530, 2);
  const remaining = Math.max(0, 60 - Math.floor((Date.now() - battleStartAt) / 1000));
  ctx.fillStyle = '#f7f7ff';
  ctx.fillText(`Timer: ${remaining}s`, 70, 575);
  ctx.fillText(`Cheat: ${cheatActive ? 'ON' : 'OFF'}`, 290, 575);
  ctx.fillText(`Ping: ${latency}ms`, 530, 575);
  statusEl.textContent = `P${playerIndex} HP ${hp[playerIndex]} | ${cheatActive ? 'CHEAT ON' : 'CHEAT OFF'}`;
}

function drawHpBar(x, y, index) {
  ctx.fillStyle = '#f7f7ff';
  ctx.fillText(`P${index} HP`, x, y - 10);
  ctx.strokeStyle = '#fff';
  ctx.strokeRect(x + 88, y - 26, 160, 18);
  ctx.fillStyle = index === 1 ? '#e94560' : '#4fc3f7';
  ctx.fillRect(x + 90, y - 24, Math.max(0, hp[index]) * 1.56, 14);
}

function updateLatency(now) {
  if (updateLatency.next && now < updateLatency.next) return;
  updateLatency.next = now + 2000;
  const sent = Date.now();
  socket.emit('pingCheck', sent, (echo) => {
    latency = Math.max(0, Date.now() - echo);
  });
}

function attackElapsed(attack) {
  return Date.now() - (attack.timestamp || attack.receivedAt);
}

function getSoulWorldRect(index) {
  const box = boxes[index];
  const soul = souls[index];
  return {
    x: box.x + soul.x,
    y: box.y + soul.y,
    width: SOUL_SIZE,
    height: SOUL_SIZE
  };
}

function rectsOverlap(a, b) {
  return (
    a.x < b.x + (b.width || SOUL_SIZE) &&
    a.x + (a.width || SOUL_SIZE) > b.x &&
    a.y < b.y + (b.height || SOUL_SIZE) &&
    a.y + (a.height || SOUL_SIZE) > b.y
  );
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function loop(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  if (!gameOver) {
    update(dt, now);
  }
  draw(now);
  requestAnimationFrame(loop);
}

setMessage('Dodge, shoot with SPACE, toggle cheat with C.');
requestAnimationFrame(loop);
