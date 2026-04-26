const resultTitle = document.getElementById('resultTitle');
const matchResult = document.getElementById('matchResult');
const statsBody = document.getElementById('statsBody');
const scoreboardBody = document.getElementById('scoreboardBody');
const p1Name = document.getElementById('p1Name');
const p2Name = document.getElementById('p2Name');
const playAgainButton = document.getElementById('playAgainButton');
const mainMenuButton = document.getElementById('mainMenuButton');

const stats = JSON.parse(sessionStorage.getItem('sba_gameover') || 'null');
const username = sessionStorage.getItem('sba_username');

if (!sessionStorage.getItem('sba_token')) {
  window.location.href = '/index.html';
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

  const rows = [
    ['Final HP', p1?.hp ?? 0, p2?.hp ?? 0],
    ['Damage Taken', p1?.stats.damageTaken ?? 0, p2?.stats.damageTaken ?? 0],
    ['Attacks Sent', p1?.stats.attacksSent ?? 0, p2?.stats.attacksSent ?? 0],
    ['Attacks Dodged', p1?.stats.attacksDodged ?? 0, p2?.stats.attacksDodged ?? 0],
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
  sessionStorage.removeItem('sba_room');
  sessionStorage.removeItem('sba_match');
  window.location.href = '/index.html';
});

mainMenuButton.addEventListener('click', () => {
  window.location.href = '/index.html';
});

renderStats();
renderScoreboard();
