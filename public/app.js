// app.js — client logic for the Roomly lobby.
// The lobby's only job is to collect a name and either create or join a
// room, then hand off to call.html — a dedicated, full-page view that
// opens in its own tab/window so the call always gets the whole viewport
// (and survives independently of this lobby tab).

(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const nameInput = $('#name-input');
  const createRoomBtn = $('#create-room-btn');
  const roomCodeInput = $('#room-code-input');
  const joinRoomBtn = $('#join-room-btn');
  const lobbyError = $('#lobby-error');
  const toastEl = $('#toast');

  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
  }

  // Surface a message left behind by the call tab (e.g. after leaving).
  try {
    const leftoverMsg = sessionStorage.getItem('roomly-leave-message');
    if (leftoverMsg) {
      sessionStorage.removeItem('roomly-leave-message');
      toast(leftoverMsg);
    }
  } catch {}

  // Prefill room code from an old-style `?room=` link, for backward compatibility
  // with links generated before the call moved to its own page.
  const params = new URLSearchParams(window.location.search);
  if (params.get('room')) {
    roomCodeInput.value = params.get('room').toUpperCase();
  }
  let savedName = '';
  try { savedName = sessionStorage.getItem('roomly-name') || ''; } catch {}
  if (savedName) nameInput.value = savedName;
  nameInput.focus();

  function currentName() {
    return (nameInput.value || '').trim().slice(0, 40);
  }
  function setLobbyError(msg) {
    if (!msg) { lobbyError.hidden = true; lobbyError.textContent = ''; return; }
    lobbyError.hidden = false;
    lobbyError.textContent = msg;
  }
  function rememberName(name) {
    try { sessionStorage.setItem('roomly-name', name); } catch {}
  }

  // Open the call as its own full page. A plain, user-triggered window.open
  // call (synchronous, in direct response to a click) is not blocked by
  // popup blockers, so this reliably opens a real new tab/window on both
  // desktop and mobile browsers.
  function openCallTab(url) {
    const win = window.open(url, '_blank');
    if (!win) {
      // Extremely rare fallback if a popup blocker still intervenes.
      window.location.href = url;
    }
  }

  createRoomBtn.addEventListener('click', () => {
    setLobbyError(null);
    const name = currentName();
    rememberName(name);
    const url = `/room/new?action=create${name ? `&name=${encodeURIComponent(name)}` : ''}`;
    openCallTab(url);
  });

  joinRoomBtn.addEventListener('click', doJoin);
  roomCodeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });

  function doJoin() {
    const code = roomCodeInput.value.trim();
    if (!code) return setLobbyError('Enter a room code to join.');
    setLobbyError(null);
    const name = currentName();
    rememberName(name);
    const url = `/room/${encodeURIComponent(code.toUpperCase())}?action=join${name ? `&name=${encodeURIComponent(name)}` : ''}`;
    openCallTab(url);
  }
})();
