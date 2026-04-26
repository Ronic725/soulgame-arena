(function () {
  const TOKEN_KEY = 'sba_token';
  const USERNAME_KEY = 'sba_username';

  function getToken() {
    return sessionStorage.getItem(TOKEN_KEY);
  }

  function getUsername() {
    return sessionStorage.getItem(USERNAME_KEY);
  }

  function requireAuth() {
    if (!getToken()) {
      window.location.href = '/index.html';
      return false;
    }

    return true;
  }

  function storeSession(username, token) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USERNAME_KEY, username);
  }

  function clearSession() {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USERNAME_KEY);
    sessionStorage.removeItem('sba_match');
  }

  let socket;
  function getSocket() {
    if (!getToken()) {
      return null;
    }

    if (!socket) {
      socket = io({
        auth: { token: getToken() },
        reconnectionAttempts: 5
      });

      socket.on('connect_error', (error) => {
        console.warn('Socket auth failed:', error.message);
        clearSession();
        window.location.href = '/index.html';
      });
    }

    return socket;
  }

  function getRoomId() {
    return new URLSearchParams(window.location.search).get('room') || sessionStorage.getItem('sba_room');
  }

  window.SBA = {
    TOKEN_KEY,
    USERNAME_KEY,
    getToken,
    getUsername,
    requireAuth,
    storeSession,
    clearSession,
    getSocket,
    getRoomId
  };
})();
