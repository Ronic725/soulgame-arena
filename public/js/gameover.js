const resultTitle = document.getElementById('resultTitle');
const matchResult = document.getElementById('matchResult');
const statsBody = document.getElementById('statsBody');
const scoreboardBody = document.getElementById('scoreboardBody');
const p1Name = document.getElementById('p1Name');
const p2Name = document.getElementById('p2Name');
const playAgainButton = document.getElementById('playAgainButton');
const mainMenuButton = document.getElementById('mainMenuButton');
const socket = SBA.getSocket();

const stats = JSON.parse(sessionStorage.getItem('sba_gameover') || 'null');
const username = sessionStorage.getItem('sba_username');
const gameoverAudio = new Audio('/assets/audio/gameover-bgm.mp3');
let gameoverAudioUnlocked = false;
let rematchRequested = false;
let rematchReadyPlayers = [];
let rematchStatusMessage = '';

if (!sessionStorage.getItem('sba_token')) {
  window.location.href = '/index.html';
}

if (socket && !socket._sbaGameoverBound) {
  socket._sbaGameoverBound = true;

  socket.on('rematchStatus', ({ readyPlayers = [] }) => {
    rematchReadyPlayers = readyPlayers;
    updatePlayAgainState();
  });

  socket.on('matchFound', ({ roomId, playerIndex, players }) => {
    gameoverAudio.pause();
    gameoverAudio.currentTime = 0;
    sessionStorage.setItem('sba_room', roomId);
    sessionStorage.setItem('sba_playerIndex', String(playerIndex));
    sessionStorage.setItem('sba_match', JSON.stringify({ roomId, playerIndex, players }));
    sessionStorage.removeItem('sba_gameover');
    window.location.href = `/lobby.html?room=${encodeURIComponent(roomId)}`;
  });

  socket.on('rematchError', ({ error }) => {
    rematchRequested = false;
    rematchReadyPlayers = [];
    rematchStatusMessage = error || 'Unable to restart match.';
    playAgainButton.disabled = false;
    playAgainButton.textContent = 'Play Again';
    renderStats();
  });
}

function unlockGameoverAudio() {
  if (gameoverAudioUnlocked) return;
  gameoverAudioUnlocked = true;
  gameoverAudio.loop = true;
  gameoverAudio.volume = 0.9;
  gameoverAudio.play().catch(() => {});
}

function updatePlayAgainState() {
  if (!rematchRequested) {
    playAgainButton.textContent = 'Play Again';
    return;
  }

  const myPlayer = stats?.players?.find((player) => player.username === username);
  const myIndex = myPlayer?.playerIndex;
  const opponentReady = rematchReadyPlayers.some((playerIndex) => playerIndex !== myIndex);
  playAgainButton.disabled = true;
  playAgainButton.textContent = opponentReady ? 'Restarting...' : 'Waiting...';
  rematchStatusMessage = opponentReady
    ? 'Both players are ready. Restarting match...'
    : 'Waiting for your opponent to click Play Again...';
  renderStats();
}

function renderStats() {
  if (!stats || !Array.isArray(stats.players)) {
    matchResult.textContent = 'No recent match data found.';
    statsBody.innerHTML = '';
    return;
  }

  const p1 = stats.players.find((player) => player.playerIndex === 1);
  const p2 = stats.players.find((player) => player.playerIndex === 2);
  const winner = stats.players.find((player) => player.playerIndex === Number(stats.winner));
  const localWon = winner && winner.username === username;

  resultTitle.textContent = winner ? (localWon ? 'VICTORY!' : 'GAME OVER') : 'DRAW!';
  p1Name.textContent = p1 ? p1.username : 'Player 1';
  p2Name.textContent = p2 ? p2.username : 'Player 2';
  matchResult.innerHTML = winner
    ? `<p>Winner: <strong style="color:#ffd166">${winner.username}</strong></p><p>Reason: ${stats.reason}</p>`
    : `<p>The arena ends in a draw.</p><p>Reason: ${stats.reason}</p>`;

  if (rematchStatusMessage) {
    matchResult.innerHTML += `<p>${rematchStatusMessage}</p>`;
  }

  const rows = [
    ['Final HP', p1?.hp ?? 0, p2?.hp ?? 0],
    ['Damage Taken', p1?.stats.damageTaken ?? 0, p2?.stats.damageTaken ?? 0],
    ['Attacks Sent', p1?.stats.attacksSent ?? 0, p2?.stats.attacksSent ?? 0],
    ['Dodges / Avoids', p1?.stats.attacksDodged ?? 0, p2?.stats.attacksDodged ?? 0],
    ['Defends Used', p1?.stats.defendsUsed ?? 0, p2?.stats.defendsUsed ?? 0],
    ['Stayed Still', p1?.stats.staysUsed ?? 0, p2?.stats.staysUsed ?? 0],
    ['Cheat Used', cheatLabel(p1), cheatLabel(p2)]
  ];

  statsBody.innerHTML = rows
    .map(([label, one, two]) => `<tr><td>${label}</td><td>${one}</td><td>${two}</td></tr>`)
    .join('');
}

function cheatLabel(player) {
  return player && player.stats.cheatUsed ? 'Yes ⚠️' : 'No';
}

async function renderScoreboard() {
  try {
    const response = await fetch('/api/scoreboard');
    const data = await response.json();
    const players = data.players || [];
    scoreboardBody.innerHTML =
      players
        .map(
          (player, index) =>
            `<tr><td>${index + 1}</td><td>${player.username}</td><td>${player.wins}</td><td>${player.losses}</td></tr>`
        )
        .join('') || '<tr><td colspan="4">No games yet.</td></tr>';
  } catch (error) {
    scoreboardBody.innerHTML = '<tr><td colspan="4">Scoreboard unavailable.</td></tr>';
  }
}

playAgainButton.addEventListener('click', () => {
  if (!socket || !stats?.roomId || rematchRequested) return;
  rematchRequested = true;
  socket.emit('requestRematch', { roomId: stats.roomId });
  updatePlayAgainState();
});

mainMenuButton.addEventListener('click', () => {
  gameoverAudio.pause();
  gameoverAudio.currentTime = 0;
  sessionStorage.removeItem('sba_room');
  sessionStorage.removeItem('sba_match');
  sessionStorage.removeItem('sba_gameover');
  window.location.href = '/index.html';
});

window.addEventListener('pointerdown', unlockGameoverAudio, { once: true });
window.addEventListener('keydown', unlockGameoverAudio, { once: true });

renderStats();
renderScoreboard();
unlockGameoverAudio();
