(() => {
  const authSection = document.getElementById('auth-section');
  const dashSection = document.getElementById('dashboard-section');
  const loginBtn = document.getElementById('login-btn');
  const passInput = document.getElementById('admin-pass');
  const errorMsg = document.getElementById('admin-error');
  const roomList = document.getElementById('room-list');
  const activeCount = document.getElementById('active-count');
  const refreshBtn = document.getElementById('refresh-btn');
  
  let currentPass = '';

  loginBtn.addEventListener('click', doLogin);
  passInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  refreshBtn.addEventListener('click', loadStats);

  function doLogin() {
    currentPass = passInput.value;
    loadStats();
  }

  function loadStats() {
    fetch(`/api/admin?password=${currentPass}`)
      .then(res => {
        if (!res.ok) throw new Error('Unauthorized');
        return res.json();
      })
      .then(data => {
        authSection.hidden = true;
        dashSection.hidden = false;
        errorMsg.hidden = true;
        
        activeCount.textContent = data.activeRooms;
        roomList.innerHTML = '';
        
        data.rooms.forEach(room => {
          const tr = document.createElement('tr');
          const time = new Date(room.createdAt).toLocaleTimeString();
          const pNames = room.participants.map(p => p.name).join(', ') || 'Empty';
          
          tr.innerHTML = `
            <td><code>${room.id}</code></td>
            <td>${time}</td>
            <td>${room.participants.length} (${pNames})</td>
          `;
          roomList.appendChild(tr);
        });
      })
      .catch(err => {
        errorMsg.textContent = 'Incorrect password.';
        errorMsg.hidden = false;
      });
  }
})();
