const registerTab = document.getElementById('registerTab');
const loginTab = document.getElementById('loginTab');
const registerForm = document.getElementById('registerForm');
const loginForm = document.getElementById('loginForm');
const authArea = document.getElementById('authArea');
const sessionArea = document.getElementById('sessionArea');
const welcomeText = document.getElementById('welcomeText');
const findMatchButton = document.getElementById('findMatchButton');
const logoutButton = document.getElementById('logoutButton');
const statusLine = document.getElementById('statusLine');
const homeAudio = new Audio('/assets/audio/lobby-bgm.mp3');

let socket;
let homeAudioUnlocked = false;

function setStatus(message) {
  statusLine.textContent = message || '';
}

function unlockHomeAudio() {
  homeAudioUnlocked = true;
  homeAudio.loop = true;
  homeAudio.volume = 0.35;
  homeAudio.play().catch(() => {});
}

function showTab(tab) {
  const registering = tab === 'register';
  registerTab.classList.toggle('active', registering);
  loginTab.classList.toggle('active', !registering);
  registerForm.classList.toggle('hidden', !registering);
  loginForm.classList.toggle('hidden', registering);
  setStatus('');
}

function refreshSession() {
  const username = SBA.getUsername();
  const loggedIn = Boolean(SBA.getToken() && username);
  authArea.classList.toggle('hidden', loggedIn);
  sessionArea.classList.toggle('hidden', !loggedIn);

  if (loggedIn) {
    welcomeText.textContent = `Welcome, ${username}!`;
    socket = SBA.getSocket();
    bindSocket();
  }
}

async function submitAuth(endpoint, body) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || 'Auth failed.');
  }

  SBA.storeSession(data.username, data.token);
  return data;
}

function bindSocket() {
  if (!socket || socket._sbaAuthBound) return;
  socket._sbaAuthBound = true;

  socket.on('queueJoined', () => setStatus('Searching for a worthy soul...(This game need two players. You are still waiting for another player to enter the lobby and battle)'));
  socket.on('matchFound', ({ roomId, playerIndex, players }) => {
    sessionStorage.setItem('sba_room', roomId);
    sessionStorage.setItem('sba_playerIndex', String(playerIndex));
    sessionStorage.setItem('sba_match', JSON.stringify({ roomId, playerIndex, players }));
    window.location.href = `/lobby.html?room=${encodeURIComponent(roomId)}`;
  });
}

registerTab.addEventListener('click', () => showTab('register'));
loginTab.addEventListener('click', () => showTab('login'));

registerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(registerForm);
  const username = form.get('username').trim();
  const password = form.get('password');
  const confirmPassword = form.get('confirmPassword');

  if (password !== confirmPassword) {
    setStatus('Passwords do not match.');
    return;
  }

  try {
    setStatus('Creating soul...');
    await submitAuth('/api/register', { username, password });
    refreshSession();
    setStatus('Registered. Ready to find a match.');
  } catch (error) {
    setStatus(error.message);
  }
});

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(loginForm);

  try {
    setStatus('Signing in...');
    await submitAuth('/api/login', {
      username: form.get('username').trim(),
      password: form.get('password')
    });
    refreshSession();
    setStatus('Signed in. Ready to find a match.');
  } catch (error) {
    setStatus(error.message);
  }
});

findMatchButton.addEventListener('click', () => {
  unlockHomeAudio();
  socket = SBA.getSocket();
  bindSocket();
  findMatchButton.disabled = true;
  setStatus('Joining matchmaking queue...');
  socket.emit('joinQueue');
});

logoutButton.addEventListener('click', () => {
  SBA.clearSession();
  window.location.reload();
});

window.addEventListener('pointerdown', () => {
  if (!homeAudioUnlocked) unlockHomeAudio();
}, { once: true });
window.addEventListener('keydown', () => {
  if (!homeAudioUnlocked) unlockHomeAudio();
}, { once: true });

refreshSession();
