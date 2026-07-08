// lobby.js — the lobby only ever collects a name + room code, then hands
// off to call.html, which is a fully separate page that owns the socket
// connection, camera/mic, and the whole call UI. That keeps the "join a
// call" experience feeling like opening a dedicated app window/tab rather
// than swapping a panel inside the marketing page.

(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const nameInput = $('#name-input');
  const createRoomBtn = $('#create-room-btn');
  const roomCodeInput = $('#room-code-input');
  const joinRoomBtn = $('#join-room-btn');
  const lobbyError = $('#lobby-error');

  function setLobbyError(msg) {
    if (!msg) { lobbyError.hidden = true; lobbyError.textContent = ''; return; }
    lobbyError.hidden = false;
    lobbyError.textContent = msg;
  }

  function currentName() {
    return (nameInput.value || '').trim().slice(0, 40) || 'Guest';
  }

  // Prefill room code from an invite link (?room=CODE)
  const params = new URLSearchParams(window.location.search);
  if (params.get('room')) {
    roomCodeInput.value = params.get('room').toUpperCase();
  }
  const savedName = sessionStorage.getItem('iztalks-name');
  if (savedName) nameInput.value = savedName;

  // Avoid the mobile keyboard popping up immediately on load; only
  // autofocus on devices that have a real pointer (i.e. desktop).
  if (window.matchMedia('(pointer: fine)').matches) {
    nameInput.focus();
  }

  function openCallPage(url) {
    window.location.href = url;
  }

  function buildCallUrl(mode, extra) {
    const url = new URL('call.html', window.location.href);
    url.searchParams.set('mode', mode);
    url.searchParams.set('name', currentName());
    Object.entries(extra || {}).forEach(([k, v]) => url.searchParams.set(k, v));
    return url.toString();
  }

  function setLobbyBusy(busy) {
    createRoomBtn.disabled = busy;
    joinRoomBtn.disabled = busy;
  }

  createRoomBtn.addEventListener('click', () => {
    setLobbyError(null);
    sessionStorage.setItem('iztalks-name', currentName());
    setLobbyBusy(true);
    openCallPage(buildCallUrl('create'));
    setTimeout(() => setLobbyBusy(false), 600);
  });

  joinRoomBtn.addEventListener('click', doJoin);
  roomCodeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });

  function doJoin() {
    const code = roomCodeInput.value.trim();
    if (!code) return setLobbyError('Enter a room code to join.');
    setLobbyError(null);
    sessionStorage.setItem('iztalks-name', currentName());
    setLobbyBusy(true);
    openCallPage(buildCallUrl('join', { room: code }));
    setTimeout(() => setLobbyBusy(false), 600);
  }

  // Fetch live stats
  fetch('/api/stats')
    .then(r => r.json())
    .then(data => {
      if (data.rooms > 0) {
        const c = $('#live-stats-container');
        const s = $('#live-stats');
        if (c && s) {
          s.textContent = `🔴 ${data.rooms} video chat${data.rooms === 1 ? '' : 's'} going on live`;
          c.style.display = 'block';
        }
      }
    })
    .catch(() => {});
})();
