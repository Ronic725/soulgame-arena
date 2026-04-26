const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcrypt');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { registerSocketHandlers } = require('./src/socketHandler');
const { users, scoreboard, ensureScoreboardEntry } = require('./src/gameState');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'soulbound-arena-dev-secret';
const TOKEN_TTL = '12h';
const USERS_FILE = path.join(__dirname, 'data', 'users.json');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: true,
    credentials: true
  }
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function ensureUsersFile() {
  const dir = path.dirname(USERS_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(USERS_FILE)) {
    fs.writeFileSync(USERS_FILE, '{}', 'utf8');
  }
}

function readUsersFile() {
  ensureUsersFile();
  try {
    const raw = fs.readFileSync(USERS_FILE, 'utf8');
    const data = raw.trim() ? JSON.parse(raw) : {};
    return data && typeof data === 'object' ? data : {};
  } catch (error) {
    console.error('Failed to read users.json:', error);
    return {};
  }
}

function writeUsersFile(usersObject) {
  ensureUsersFile();
  fs.writeFileSync(USERS_FILE, JSON.stringify(usersObject, null, 2), 'utf8');
}

function hydrateUsersMap() {
  const fileUsers = readUsersFile();
  users.clear();
  for (const [key, value] of Object.entries(fileUsers)) {
    if (!value || typeof value !== 'object') continue;
    if (!value.username || !value.passwordHash) continue;
    users.set(String(key).toLowerCase(), { username: String(value.username), passwordHash: String(value.passwordHash) });
  }
}

function signToken(username) {
  return jwt.sign({ username }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

function validateCredentials(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') {
    return 'Username and password are required.';
  }

  const cleanUsername = username.trim();
  if (!/^[a-zA-Z0-9_-]{3,16}$/.test(cleanUsername)) {
    return 'Username must be 3-16 characters using letters, numbers, _ or -.';
  }

  if (password.length < 4 || password.length > 64) {
    return 'Password must be 4-64 characters.';
  }

  return null;
}

app.post('/api/register', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const error = validateCredentials(username, password);

    if (error) {
      return res.status(400).json({ error });
    }

    hydrateUsersMap();
    const userKey = username.toLowerCase();
    if (users.has(userKey)) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const usersObject = readUsersFile();
    usersObject[userKey] = { username, passwordHash };
    writeUsersFile(usersObject);
    users.set(userKey, { username, passwordHash });
    ensureScoreboardEntry(username);

    return res.status(201).json({ username, token: signToken(username) });
  } catch (error) {
    console.error('Register failed:', error);
    return res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    hydrateUsersMap();
    const account = users.get(username.toLowerCase());

    if (!account) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    const ok = await bcrypt.compare(password, account.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    ensureScoreboardEntry(account.username);
    return res.json({ username: account.username, token: signToken(account.username) });
  } catch (error) {
    console.error('Login failed:', error);
    return res.status(500).json({ error: 'Login failed.' });
  }
});

app.get('/api/scoreboard', (req, res) => {
  const top = Array.from(scoreboard.values())
    .sort((a, b) => b.wins - a.wins || a.losses - b.losses || a.username.localeCompare(b.username))
    .slice(0, 10);

  res.json({ players: top });
});

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (!token) {
      return next(new Error('Missing auth token.'));
    }

    const payload = jwt.verify(token, JWT_SECRET);
    socket.username = payload.username;
    ensureScoreboardEntry(payload.username);
    return next();
  } catch (error) {
    return next(new Error('Invalid auth token.'));
  }
});

registerSocketHandlers(io);

server.listen(PORT, () => {
  console.log(`Soulbound Arena server listening on http://localhost:${PORT}`);
});
