// call.js — the video call, as its own dedicated page.
// Signaling travels through Socket.io; audio/video/screen streams travel
// directly peer-to-peer over WebRTC (mesh topology — great for small rooms).
//
// This page is opened by lobby.js as a full, independent page (usually in
// a new tab). It owns its own socket connection and media devices from
// scratch — nothing is shared with the lobby page.

(() => {
  'use strict';

  // ---------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------
  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    // For reliable connections across restrictive corporate/mobile networks,
    // add a TURN server here, e.g.:
    // { urls: 'turn:your-turn-host:3478', username: '...', credential: '...' }
  ];
  const SPEAKING_THRESHOLD = 14; // 0-255 average volume level
  const MAX_CHAT_LEN = 1000;

  // ---------------------------------------------------------------------
  // DOM references
  // ---------------------------------------------------------------------
  const $ = (sel) => document.querySelector(sel);

  const statusScreen = $('#status-screen');
  const statusConnecting = $('#status-connecting');
  const statusConnectingTitle = $('#status-connecting-title');
  const statusError = $('#status-error');
  const statusErrorMsg = $('#status-error-msg');
  const statusRetryBtn = $('#status-retry-btn');
  const statusEnded = $('#status-ended');
  const statusCloseBtn = $('#status-close-btn');

  const callScreen = $('#call-screen');
  const roomIdChip = $('#room-id-chip');
  const roomIdText = $('#room-id-text');
  const avatarStack = $('#avatar-stack');
  const participantCountEl = $('#participant-count');
  const inviteBtn = $('#invite-btn');
  const leaveBtn = $('#leave-btn');
  const leaveDockBtn = $('#leave-dock-btn');
  const fullscreenBtn = $('#fullscreen-btn');
  const videoGrid = $('#video-grid');
  const tileTemplate = $('#tile-template');

  const micBtn = $('#mic-btn');
  const camBtn = $('#cam-btn');
  const screenBtn = $('#screen-btn');
  const reactionBtn = $('#reaction-btn');
  const reactionPicker = $('#reaction-picker');
  const reactionLayer = $('#reaction-layer');
  const chatToggleBtn = $('#chat-toggle-btn');
  const chatUnreadBadge = $('#chat-unread');
  const peopleToggleBtn = $('#people-toggle-btn');
  const sidePanel = $('#side-panel');
  const sidePanelBackdrop = $('#side-panel-backdrop');
  const sidePanelClose = $('#side-panel-close');
  const chatLog = $('#chat-log');
  const chatForm = $('#chat-form');
  const chatInput = $('#chat-input');
  const peopleList = $('#people-list');
  const toastEl = $('#toast');

  const prejoinScreen = $('#prejoin-screen');
  const prejoinVideo = $('#prejoin-video');
  const prejoinMicBtn = $('#prejoin-mic-btn');
  const prejoinCamBtn = $('#prejoin-cam-btn');
  const prejoinJoinBtn = $('#prejoin-join-btn');

  // ---------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------
  const state = {
    selfId: null,
    roomId: null,
    myName: 'Guest',
    hostId: null,
    localStream: null,
    screenStream: null,
    micOn: true,
    camOn: true,
    screenSharing: false,
    unread: 0,
    sidePanelOpen: false,
    wakeLock: null,
  };
  /** peerId -> { pc, name, isHost, tile, analyser, audioCtx, rafId, videoOn, micOn } */
  const peers = new Map();

  let socket = null;

  // ---------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------
  function hashHue(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return h % 360;
  }
  function colorFor(id) {
    return `hsl(${hashHue(id)}, 62%, 46%)`;
  }
  function initials(name) {
    return (name || '?').trim().slice(0, 2).toUpperCase();
  }
  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
  }
  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch {}
      document.body.removeChild(ta);
      return ok;
    }
  }
  function inviteLink(roomId) {
    // Send invitees to the lobby (not straight into this page) so they get
    // a chance to enter their name first, same as anyone else arriving fresh.
    const url = new URL('index.html', window.location.href);
    url.search = `?room=${encodeURIComponent(roomId)}`;
    return url.toString();
  }

  // ---------------------------------------------------------------------
  // Real viewport height on mobile (address bar show/hide, etc.)
  // ---------------------------------------------------------------------
  function setViewportHeightVar() {
    document.documentElement.style.setProperty('--app-vh', `${window.innerHeight * 0.01}px`);
  }
  setViewportHeightVar();
  window.addEventListener('resize', setViewportHeightVar);
  window.addEventListener('orientationchange', setViewportHeightVar);

  // ---------------------------------------------------------------------
  // Status screen (connecting / error / ended)
  // ---------------------------------------------------------------------
  function showStatus(which, opts = {}) {
    statusScreen.hidden = false;
    callScreen.hidden = true;
    statusConnecting.hidden = which !== 'connecting';
    statusError.hidden = which !== 'error';
    statusEnded.hidden = which !== 'ended';
    if (which === 'connecting' && opts.title) statusConnectingTitle.textContent = opts.title;
    if (which === 'error' && opts.message) statusErrorMsg.textContent = opts.message;
  }
  function showCallScreen() {
    statusScreen.hidden = true;
    prejoinScreen.hidden = true;
    callScreen.hidden = false;
    
    const url = new URL(window.location.href);
    url.searchParams.set('step', 'active');
    window.history.pushState({}, '', url.toString());
  }

  // ---------------------------------------------------------------------
  // Parse query params & kick off the join flow
  // ---------------------------------------------------------------------
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode'); // 'create' | 'join'
  const roomParam = (params.get('room') || '').trim();
  const nameParam = (params.get('name') || '').trim().slice(0, 40) || 'Guest';
  state.myName = nameParam;

  if (mode !== 'create' && mode !== 'join') {
    showStatus('error', { message: 'This link is missing a room to join. Head back to the lobby to start or join a call.' });
  } else if (mode === 'join' && !roomParam) {
    showStatus('error', { message: 'That invite link is missing a room code. Head back to the lobby and try again.' });
  } else {
    startJoinFlow();
  }

  statusRetryBtn.addEventListener('click', startJoinFlow);

  async function startJoinFlow() {
    showStatus('connecting', { title: 'Asking for camera & microphone…' });
    try {
      state.localStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      showStatus('error', {
        message: 'Camera/microphone access is needed to join a call. Please allow permissions in your browser settings and try again.',
      });
      return;
    }

    statusScreen.hidden = true;
    prejoinScreen.hidden = false;
    prejoinVideo.srcObject = state.localStream;
    prejoinJoinBtn.disabled = false;
    prejoinJoinBtn.textContent = 'Join Now';
    
    const url = new URL(window.location.href);
    url.searchParams.set('step', 'prejoin');
    window.history.replaceState({}, '', url.toString());
    
    prejoinMicBtn.onclick = () => {
      state.micOn = !state.micOn;
      state.localStream.getAudioTracks().forEach((t) => (t.enabled = state.micOn));
      prejoinMicBtn.dataset.active = String(state.micOn);
      prejoinMicBtn.setAttribute('aria-pressed', String(state.micOn));
    };
    
    prejoinCamBtn.onclick = () => {
      state.camOn = !state.camOn;
      state.localStream.getVideoTracks().forEach((t) => (t.enabled = state.camOn));
      prejoinCamBtn.dataset.active = String(state.camOn);
      prejoinCamBtn.setAttribute('aria-pressed', String(state.camOn));
      const preview = document.querySelector('.prejoin-preview');
      preview.classList.toggle('video-off', !state.camOn);
      const fallback = preview.querySelector('.prejoin-avatar-fallback span');
      fallback.textContent = initials(state.myName);
    };
    
    prejoinJoinBtn.onclick = () => {
      prejoinJoinBtn.disabled = true;
      prejoinJoinBtn.textContent = 'Joining...';
      connectSocket();
    };
  }

  function connectSocket() {
    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
    }
    peers.clear();
    socket = io();
    bindSocketEvents();

    socket.on('connect', () => {
      if (mode === 'create') {
        socket.emit('create-room', { name: state.myName }, (res) => handleJoinAck(res));
      } else {
        socket.emit('join-room', { roomId: roomParam, name: state.myName }, (res) => handleJoinAck(res));
      }
    });

    socket.on('connect_error', () => {
      showStatus('error', { message: 'Could not reach the server. Check your connection and try again.' });
      prejoinJoinBtn.disabled = false;
      prejoinJoinBtn.textContent = 'Join Now';
    });
  }

  function handleJoinAck(res) {
    if (!res || res.error) {
      showStatus('error', { message: res?.error || 'Could not join that room.' });
      return;
    }
    enterCall(res);
  }

  // ---------------------------------------------------------------------
  // Entering a call
  // ---------------------------------------------------------------------
  async function enterCall({ roomId, selfId, hostId, participants }) {
    state.roomId = roomId;
    state.selfId = selfId;
    state.hostId = hostId;

    prejoinScreen.hidden = true;
    
    micBtn.dataset.active = String(state.micOn);
    micBtn.setAttribute('aria-pressed', String(state.micOn));
    camBtn.dataset.active = String(state.camOn);
    camBtn.setAttribute('aria-pressed', String(state.camOn));

    document.title = `${roomId} - Iztalks`;
    showCallScreen();
    roomIdText.textContent = roomId;
    enterFullscreen();

    // Screen sharing isn't available on every device (notably most mobile
    // browsers) — hide the control rather than show something that fails.
    if (!navigator.mediaDevices.getDisplayMedia) {
      screenBtn.hidden = true;
    }

    requestWakeLock();

    addTile(selfId, state.myName, true, state.localStream);
    setupSpeakingMeter(selfId, state.localStream);
    updateParticipantsUI();

    // Call every peer already in the room; they will answer us.
    participants.forEach((p) => {
      peers.set(p.id, { name: p.name, isHost: p.isHost, videoOn: true, micOn: true });
      addTile(p.id, p.name, false, null);
      callPeer(p.id);
    });
    updateParticipantsUI();
  }

  function leaveCall(reason) {
    socket.emit('leave-room');
    stopAllMedia();
    releaseWakeLock();
    if (fsEl()) exitFullscreen();
    if (state.selfMeter) {
      cancelAnimationFrame(state.selfMeter.rafId);
      state.selfMeter.audioCtx.close().catch(() => {});
      state.selfMeter = null;
    }
    peers.forEach((p, id) => teardownPeer(id));
    videoGrid.innerHTML = '';
    chatLog.innerHTML = '<p class="chat-empty">No messages yet — say hi 👋</p>';
    state.roomId = null;
    state.selfTile = null;
    state.hostId = null;
    state.micOn = true;
    state.camOn = true;
    state.screenSharing = false;
    state.unread = 0;
    micBtn.dataset.active = 'true';
    camBtn.dataset.active = 'true';
    screenBtn.dataset.active = 'false';
    chatUnreadBadge.hidden = true;
    closeSidePanel();
    document.title = 'Iztalks — call in progress';
    showStatus('ended');
  }
  leaveBtn.addEventListener('click', () => leaveCall());
  leaveDockBtn.addEventListener('click', () => leaveCall());
  window.addEventListener('beforeunload', () => socket && socket.emit('leave-room'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestWakeLock();
  });

  statusCloseBtn.addEventListener('click', () => {
    // Only works if this page was opened via window.open (which lobby.js
    // does); browsers ignore window.close() on tabs the user opened
    // themselves, so we just fail silently in that case.
    window.close();
  });

  function stopAllMedia() {
    [state.localStream, state.screenStream].forEach((s) => s && s.getTracks().forEach((t) => t.stop()));
    state.localStream = null;
    state.screenStream = null;
  }

  // ---------------------------------------------------------------------
  // Full screen — make the call take over the entire screen, not just
  // the browser viewport (hides the address bar / browser chrome where
  // the platform supports it).
  // ---------------------------------------------------------------------
  function fsEl() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }
  function canFullscreen() {
    const el = document.documentElement;
    return !!(el.requestFullscreen || el.webkitRequestFullscreen);
  }
  async function enterFullscreen() {
    const el = document.documentElement;
    try {
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
    } catch {
      // Some browsers (notably iOS Safari) refuse this outside specific
      // gestures/contexts — fail quietly, the call still works fine.
    }
  }
  async function exitFullscreen() {
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
    } catch {}
  }
  function updateFullscreenBtn() {
    const active = !!fsEl();
    fullscreenBtn.dataset.active = String(active);
    fullscreenBtn.title = active ? 'Exit full screen' : 'Enter full screen';
  }
  if (canFullscreen()) {
    fullscreenBtn.hidden = false;
    fullscreenBtn.addEventListener('click', () => {
      if (fsEl()) exitFullscreen();
      else enterFullscreen();
    });
    document.addEventListener('fullscreenchange', updateFullscreenBtn);
    document.addEventListener('webkitfullscreenchange', updateFullscreenBtn);
  }

  // ---------------------------------------------------------------------
  // Screen Wake Lock — keep the phone/laptop screen on during a call
  // ---------------------------------------------------------------------
  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || callScreen.hidden) return;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
    } catch {
      // Not fatal — some browsers/situations (e.g. low battery) refuse this.
    }
  }
  function releaseWakeLock() {
    state.wakeLock?.release().catch(() => {});
    state.wakeLock = null;
  }

  // ---------------------------------------------------------------------
  // WebRTC peer management (mesh)
  // ---------------------------------------------------------------------
  function createPeerConnection(peerId) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    if (state.localStream) {
      state.localStream.getTracks().forEach((track) => pc.addTrack(track, state.localStream));
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit('signal', { to: peerId, data: { type: 'ice-candidate', candidate: e.candidate } });
      }
    };

    pc.ontrack = (e) => {
      const entry = peers.get(peerId);
      if (!entry) return;
      const stream = e.streams[0];
      entry.stream = stream;
      const video = entry.tile?.querySelector('video');
      if (video && video.srcObject !== stream) {
        video.srcObject = stream;
      }
      setupSpeakingMeter(peerId, stream);
    };

    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState)) {
        // Leave tile in place; disconnect handling on server will clean up
        // the participant if they actually dropped off the room.
      }
    };

    const entry = peers.get(peerId) || {};
    entry.pc = pc;
    peers.set(peerId, entry);
    return pc;
  }

  async function callPeer(peerId) {
    const pc = createPeerConnection(peerId);
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('signal', { to: peerId, data: { type: 'offer', sdp: pc.localDescription } });
    } catch (err) {
      console.error('Failed to call peer', peerId, err);
    }
  }

  function bindSocketEvents() {
    socket.on('signal', async ({ from, data }) => {
      let entry = peers.get(from);
      let pc = entry?.pc;

      if (data.type === 'offer') {
        if (!pc) pc = createPeerConnection(from);
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('signal', { to: from, data: { type: 'answer', sdp: pc.localDescription } });
        } catch (err) { console.error('offer handling failed', err); }
      } else if (data.type === 'answer') {
        if (pc) {
          try { await pc.setRemoteDescription(new RTCSessionDescription(data.sdp)); }
          catch (err) { console.error('answer handling failed', err); }
        }
      } else if (data.type === 'ice-candidate') {
        if (pc && data.candidate) {
          try { await pc.addIceCandidate(new RTCIceCandidate(data.candidate)); }
          catch (err) { console.error('ice candidate failed', err); }
        }
      }
    });

    socket.on('user-joined', ({ id, name, isHost }) => {
      const entry = peers.get(id) || {};
      entry.name = name;
      entry.isHost = isHost;
      entry.videoOn = true;
      entry.micOn = true;
      peers.set(id, entry);
      addTile(id, name, false, null);
      updateParticipantsUI();
      toast(`${name} joined the room`);
      // The joining peer initiates the offer to us — nothing to send here.
    });

    socket.on('user-left', ({ id }) => {
      const entry = peers.get(id);
      const name = entry?.name || 'Someone';
      teardownPeer(id);
      updateParticipantsUI();
      toast(`${name} left the room`);
    });

    socket.on('host-changed', ({ hostId }) => {
      state.hostId = hostId;
      updateParticipantsUI();
    });

    socket.on('media-state', ({ id, kind, enabled }) => {
      const entry = peers.get(id);
      if (!entry) return;
      if (kind === 'audio') entry.micOn = enabled;
      if (kind === 'video') entry.videoOn = enabled;
      if (entry.tile) {
        entry.tile.classList.toggle('video-off', kind === 'video' ? !enabled : entry.videoOn === false);
        const micIcon = entry.tile.querySelector('.tile-mic-off');
        if (kind === 'audio' && micIcon) micIcon.hidden = enabled;
      }
      updateParticipantsUI();
    });

    socket.on('chat-message', (msg) => {
      renderChatMessage(msg);
      if (!(state.sidePanelOpen && document.querySelector('.tab-btn.active')?.dataset.tab === 'chat') && msg.from !== state.selfId) {
        state.unread += 1;
        chatUnreadBadge.hidden = false;
        chatUnreadBadge.textContent = state.unread > 9 ? '9+' : String(state.unread);
      }
    });

    socket.on('reaction', ({ emoji, from }) => {
      if (from === state.selfId) return; // already shown locally
      spawnFloatingEmoji(emoji);
    });

    socket.on('disconnect', () => {
      if (!callScreen.hidden) toast('Connection lost — trying to reconnect…');
    });
    socket.on('connect', () => {
      if (state.roomId) toast('Reconnected.');
    });
  }

  function teardownPeer(peerId) {
    const entry = peers.get(peerId);
    if (!entry) return;
    if (entry.pc) entry.pc.close();
    if (entry.rafId) cancelAnimationFrame(entry.rafId);
    if (entry.audioCtx) entry.audioCtx.close().catch(() => {});
    entry.tile?.remove();
    peers.delete(peerId);
  }

  // ---------------------------------------------------------------------
  // Video tiles
  // ---------------------------------------------------------------------
  function addTile(peerId, name, isSelf, stream) {
    const node = tileTemplate.content.firstElementChild.cloneNode(true);
    node.dataset.peerId = peerId;
    if (isSelf) node.classList.add('self', 'mirror');

    const video = node.querySelector('video');
    video.muted = isSelf; // never echo our own audio back
    if (stream) video.srcObject = stream;

    node.querySelector('.tile-name').textContent = name;
    node.querySelector('.tile-avatar-fallback span').textContent = initials(name);
    node.querySelector('.tile-avatar-fallback span').style.background = colorFor(peerId);

    const hostBadge = node.querySelector('.tile-host-badge');
    if (peerId === state.hostId) hostBadge.hidden = false;

    videoGrid.appendChild(node);

    if (isSelf) {
      // stash reference for self so future toggles can find it quickly
      state.selfTile = node;
    } else {
      const entry = peers.get(peerId) || {};
      entry.tile = node;
      peers.set(peerId, entry);
      if (entry.stream && !stream) {
        const video = node.querySelector('video');
        video.srcObject = entry.stream;
        setupSpeakingMeter(peerId, entry.stream);
      }
    }
    return node;
  }

  function updateParticipantsUI() {
    const total = peers.size + 1;
    participantCountEl.textContent = `${total} in room`;

    // host badges
    document.querySelectorAll('.tile-host-badge').forEach((b) => (b.hidden = true));
    const selfHostBadge = state.selfTile?.querySelector('.tile-host-badge');
    if (selfHostBadge) selfHostBadge.hidden = state.hostId !== state.selfId;
    peers.forEach((p, id) => {
      const b = p.tile?.querySelector('.tile-host-badge');
      if (b) b.hidden = state.hostId !== id;
    });

    // avatar stack (self + up to 4 others)
    avatarStack.innerHTML = '';
    const ids = [state.selfId, ...peers.keys()].slice(0, 5);
    ids.forEach((id) => {
      const name = id === state.selfId ? state.myName : peers.get(id)?.name || '?';
      const chip = document.createElement('span');
      chip.className = 'avatar-chip';
      chip.style.background = colorFor(id);
      chip.textContent = initials(name);
      chip.title = name;
      avatarStack.appendChild(chip);
    });

    // people panel
    peopleList.innerHTML = '';
    const addRow = (id, name, isHostFlag) => {
      const li = document.createElement('li');
      li.className = 'people-row';
      const isSelf = id === state.selfId;
      li.innerHTML = `
        <span class="people-avatar" style="background:${colorFor(id)}">${initials(name)}</span>
        <span class="people-name">${escapeHtml(name)}${isSelf ? ' (you)' : ''}</span>
        ${isHostFlag ? '<span class="people-tag">Host</span>' : ''}
      `;
      peopleList.appendChild(li);
    };
    addRow(state.selfId, state.myName, state.hostId === state.selfId);
    peers.forEach((p, id) => addRow(id, p.name, state.hostId === id));
  }

  // ---------------------------------------------------------------------
  // Mic / camera / screen share controls
  // ---------------------------------------------------------------------
  micBtn.addEventListener('click', () => {
    if (!state.localStream) return;
    state.micOn = !state.micOn;
    state.localStream.getAudioTracks().forEach((t) => (t.enabled = state.micOn));
    micBtn.dataset.active = String(state.micOn);
    micBtn.setAttribute('aria-pressed', String(state.micOn));
    micBtn.title = state.micOn ? 'Mute microphone' : 'Unmute microphone';
    socket.emit('media-state', { kind: 'audio', enabled: state.micOn });
    const micIcon = state.selfTile?.querySelector('.tile-mic-off');
    if (micIcon) micIcon.hidden = state.micOn;
  });

  camBtn.addEventListener('click', () => {
    if (!state.localStream) return;
    state.camOn = !state.camOn;
    state.localStream.getVideoTracks().forEach((t) => (t.enabled = state.camOn));
    camBtn.dataset.active = String(state.camOn);
    camBtn.setAttribute('aria-pressed', String(state.camOn));
    camBtn.title = state.camOn ? 'Turn off camera' : 'Turn on camera';
    state.selfTile?.classList.toggle('video-off', !state.camOn);
    socket.emit('media-state', { kind: 'video', enabled: state.camOn });
  });

  screenBtn.addEventListener('click', async () => {
    if (state.screenSharing) {
      stopScreenShare();
      return;
    }
    try {
      state.screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch {
      return; // user cancelled the share picker
    }
    const screenTrack = state.screenStream.getVideoTracks()[0];
    state.screenSharing = true;
    screenBtn.dataset.active = 'true';
    screenBtn.title = 'Stop sharing your screen';

    // Swap outgoing video track on every peer connection
    peers.forEach((entry) => {
      const sender = entry.pc?.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (sender) sender.replaceTrack(screenTrack);
    });
    // Preview locally too
    const selfVideo = state.selfTile?.querySelector('video');
    if (selfVideo) selfVideo.srcObject = state.screenStream;
    state.selfTile?.classList.remove('mirror');

    screenTrack.addEventListener('ended', stopScreenShare);
  });

  function stopScreenShare() {
    if (!state.screenSharing) return;
    state.screenStream?.getTracks().forEach((t) => t.stop());
    state.screenStream = null;
    state.screenSharing = false;
    screenBtn.dataset.active = 'false';
    screenBtn.title = 'Share your screen';

    const camTrack = state.localStream?.getVideoTracks()[0];
    peers.forEach((entry) => {
      const sender = entry.pc?.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (sender && camTrack) sender.replaceTrack(camTrack);
    });
    const selfVideo = state.selfTile?.querySelector('video');
    if (selfVideo && state.localStream) selfVideo.srcObject = state.localStream;
    state.selfTile?.classList.add('mirror');
  }

  // ---------------------------------------------------------------------
  // Invite link
  // ---------------------------------------------------------------------
  async function doInvite() {
    const link = inviteLink(state.roomId);
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Join my Iztalks call', text: `Join my video call — room ${state.roomId}`, url: link });
        return;
      } catch { /* fall through to clipboard */ }
    }
    const ok = await copyToClipboard(link);
    toast(ok ? 'Invite link copied to clipboard!' : link);
  }
  roomIdChip.addEventListener('click', doInvite);
  inviteBtn.addEventListener('click', doInvite);

  // ---------------------------------------------------------------------
  // Side panel: chat + people
  // ---------------------------------------------------------------------
  function openSidePanel(tab) {
    sidePanel.hidden = false;
    sidePanelBackdrop.hidden = false;
    state.sidePanelOpen = true;
    if (tab) selectTab(tab);
    if (tab === 'chat') {
      state.unread = 0;
      chatUnreadBadge.hidden = true;
      chatInput.focus();
    }
  }
  function closeSidePanel() {
    sidePanel.hidden = true;
    sidePanelBackdrop.hidden = true;
    state.sidePanelOpen = false;
  }
  sidePanelBackdrop.addEventListener('click', closeSidePanel);
  function selectTab(tab) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.toggle('active', c.id === `tab-${tab}`));
  }
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectTab(btn.dataset.tab);
      if (btn.dataset.tab === 'chat') { state.unread = 0; chatUnreadBadge.hidden = true; }
    });
  });
  sidePanelClose.addEventListener('click', closeSidePanel);
  chatToggleBtn.addEventListener('click', () => {
    if (state.sidePanelOpen && document.querySelector('.tab-btn.active')?.dataset.tab === 'chat') closeSidePanel();
    else openSidePanel('chat');
  });
  peopleToggleBtn.addEventListener('click', () => {
    if (state.sidePanelOpen && document.querySelector('.tab-btn.active')?.dataset.tab === 'people') closeSidePanel();
    else openSidePanel('people');
  });

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = chatInput.value.trim().slice(0, MAX_CHAT_LEN);
    if (!text) return;
    socket.emit('chat-message', { text });
    chatInput.value = '';
  });

  function renderChatMessage(msg) {
    document.querySelector('.chat-empty')?.remove();
    const isSelf = msg.from === state.selfId;
    const row = document.createElement('div');
    row.className = `chat-msg${isSelf ? ' self' : ''}`;
    const time = new Date(msg.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `
      <div class="chat-msg-meta">
        <span class="chat-msg-name">${escapeHtml(isSelf ? 'You' : msg.name)}</span>
        <span class="chat-msg-time">${time}</span>
      </div>
      <div class="chat-msg-text"></div>
    `;
    row.querySelector('.chat-msg-text').textContent = msg.text;
    chatLog.appendChild(row);
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  // ---------------------------------------------------------------------
  // Reactions
  // ---------------------------------------------------------------------
  reactionBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    reactionPicker.hidden = !reactionPicker.hidden;
  });
  document.addEventListener('click', (e) => {
    if (!reactionPicker.hidden && !reactionPicker.contains(e.target) && e.target !== reactionBtn) {
      reactionPicker.hidden = true;
    }
  });
  reactionPicker.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emoji = btn.dataset.emoji;
      socket.emit('reaction', { emoji });
      spawnFloatingEmoji(emoji);
      reactionPicker.hidden = true;
    });
  });
  function spawnFloatingEmoji(emoji) {
    const el = document.createElement('span');
    el.className = 'floating-emoji';
    el.textContent = emoji;
    el.style.left = `${10 + Math.random() * 80}%`;
    reactionLayer.appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  // ---------------------------------------------------------------------
  // Speaking indicator (real mic-level detection via Web Audio API)
  // ---------------------------------------------------------------------
  function setupSpeakingMeter(peerId, stream) {
    if (!stream || stream.getAudioTracks().length === 0) return;
    const isSelf = peerId === state.selfId;
    const tile = isSelf ? state.selfTile : peers.get(peerId)?.tile;
    if (!tile) return;

    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      let rafId;
      const tick = () => {
        analyser.getByteFrequencyData(data);
        const avg = data.reduce((a, b) => a + b, 0) / data.length;
        tile.classList.toggle('speaking', avg > SPEAKING_THRESHOLD);
        rafId = requestAnimationFrame(tick);
      };
      tick();

      const entry = isSelf ? (state.selfMeter = { audioCtx, rafId }) : peers.get(peerId);
      if (entry) { entry.audioCtx = audioCtx; entry.rafId = rafId; }
    } catch (err) {
      console.warn('Speaking meter unavailable', err);
    }
  }

  // ---------------------------------------------------------------------
  // Keyboard niceties
  // ---------------------------------------------------------------------
  document.addEventListener('keydown', (e) => {
    if (callScreen.hidden) return;
    if (document.activeElement === chatInput) return;
    if (e.key.toLowerCase() === 'm') micBtn.click();
    if (e.key.toLowerCase() === 'e') camBtn.click();
  });
})();
