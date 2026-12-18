(() => {
  function getOrCreateDeviceId() {
    let id = localStorage.getItem('labsync_device_id');
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
      localStorage.setItem('labsync_device_id', id);
    }
    return id;
  }

  function detectDefaultDeviceName() {
    const saved = localStorage.getItem('labsync_device_name');
    if (saved && saved.trim()) return saved.trim();
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Android/i.test(ua)) return 'Android Phone';
    if (/Macintosh|Mac OS/i.test(ua)) return 'Mac';
    if (/Windows/i.test(ua)) return 'Windows PC';
    if (/Linux/i.test(ua)) return 'Linux PC';
    return 'LAN Device';
  }

  const state = {
    myDeviceId: getOrCreateDeviceId(),
    myDeviceName: detectDefaultDeviceName(),
    isAdmin: false,
    adminConfigured: true,
    adminUsername: null,
    serverInfo: null,
    connectedClients: [],
    selectedRecipientId: 'ALL',
    files: [],
    messages: [],
    deferredInstallPrompt: null,
    stagedFile: null,
    stagedPreviewUrl: null,
    stagedThumbVisible: false,
    broadcasters: [],
    agents: [],
    activeRemoteAgentId: null,
    remoteControlEnabled: false,
    policyTargetAgentId: null,
    localStream: null,
    broadcasterPeers: new Map(),
    watcherPeer: null,
    watchingBroadcasterId: null,
    activeChatTargetId: 'ALL',
    approvedChatPeers: new Set(),
    pendingIncomingChatReq: null,
    pendingOutgoingChatPeers: new Set(),
  };

  let socket = null;
  const $ = (id) => document.getElementById(id);

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    $('toast-container').appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatTime(iso) {
    try {
      return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function getFileExt(name) {
    const m = String(name || '').match(/\.([a-zA-Z0-9]{1,5})$/);
    return m ? m[1].toUpperCase() : 'FILE';
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
    if (id === 'modal-remote' && state.activeRemoteAgentId) {
      socket?.emit('lab:stop_stream', { agentId: state.activeRemoteAgentId });
      state.activeRemoteAgentId = null;
    }
    if (id === 'modal-preview') {
      $('preview-content').innerHTML = '';
    }
  }

  document.addEventListener('click', (e) => {
    const closeId = e.target?.dataset?.close;
    if (closeId) closeModal(closeId);
  });

  // =========================================================
  // TABS
  // =========================================================
  function switchTab(tabName) {
    if (tabName === 'lab' && !state.isAdmin) {
      openAdminAuthModal();
      return;
    }
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // =========================================================
  // HIDDEN ADMIN ACCESS (#admin, Ctrl/Cmd+Shift+A, or triple-click footer)
  // =========================================================
  function showAuthFormView(mode) {
    $('auth-form').classList.toggle('hidden', mode !== 'login');
    $('recovery-form').classList.toggle('hidden', mode !== 'recovery');
    $('recovery-key-reveal').classList.toggle('hidden', mode !== 'reveal');
    $('auth-error').classList.add('hidden');
    $('recovery-error').classList.add('hidden');

    if (mode === 'login') {
      $('btn-show-recovery').classList.toggle('hidden', !state.adminConfigured);
      if (!state.adminConfigured) {
        $('auth-gate-title').textContent = 'First-Time Admin Setup';
        $('auth-gate-desc').textContent =
          'Create your Institute Admin password (minimum 8 characters). Only the Teacher should know this password.';
        $('auth-submit-btn').textContent = 'Create Admin Account';
      } else {
        $('auth-gate-title').textContent = 'Admin Login';
        $('auth-gate-desc').textContent =
          'Sign in as Institute Admin to unlock Lab Control and broadcast management.';
        $('auth-submit-btn').textContent = 'Login as Admin';
      }
    } else if (mode === 'recovery') {
      $('auth-gate-title').textContent = 'Teacher Password Reset';
      $('auth-gate-desc').textContent =
        'Enter BOTH your one-time Master Recovery Key and your Institute Lab Key to set a new Admin password.';
    } else if (mode === 'reveal') {
      $('auth-gate-title').textContent = 'Master Recovery Key';
      $('auth-gate-desc').textContent =
        'Keep this key private. Students cannot reset the Admin password without BOTH this key and your Institute Lab Key.';
    }
  }

  function openAdminAuthModal() {
    if (state.isAdmin) {
      switchTab('lab');
      return;
    }
    showAuthFormView('login');
    openModal('modal-admin-auth');
    setTimeout(() => $('auth-password').focus(), 60);
  }

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      openAdminAuthModal();
    }
  });

  function checkAdminHash() {
    if (location.hash.toLowerCase() === '#admin') {
      openAdminAuthModal();
    }
  }
  window.addEventListener('hashchange', checkAdminHash);

  let footerClicks = 0;
  let footerTimer = null;
  $('footer-credit').addEventListener('click', () => {
    footerClicks += 1;
    clearTimeout(footerTimer);
    if (footerClicks >= 3) {
      footerClicks = 0;
      openAdminAuthModal();
    } else {
      footerTimer = setTimeout(() => { footerClicks = 0; }, 700);
    }
  });

  // =========================================================
  // CONNECTED DEVICES & RECIPIENT SELECTION
  // =========================================================
  function registerDeviceWithServer() {
    if (!socket || !socket.connected) return;
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
    const name = $('sender-name-input').value.trim() || state.myDeviceName;
    state.myDeviceName = name;
    localStorage.setItem('labsync_device_name', name);
    socket.emit('client:register', {
      deviceId: state.myDeviceId,
      name,
      deviceType: isMobile ? 'mobile' : 'desktop',
    });
  }

  $('sender-name-input').value = state.myDeviceName;
  let nameSyncTimer = null;
  $('sender-name-input').addEventListener('input', () => {
    clearTimeout(nameSyncTimer);
    nameSyncTimer = setTimeout(registerDeviceWithServer, 400);
  });

  function updateBroadcastCheckboxVisibility() {
    const isAll = state.selectedRecipientId === 'ALL';
    $('broadcast-checkbox-wrap').classList.toggle('hidden', !state.isAdmin || !isAll);
  }

  function setSelectedRecipient(deviceId) {
    state.selectedRecipientId = deviceId || 'ALL';
    $('recipient-select').value = state.selectedRecipientId;
    updateBroadcastCheckboxVisibility();
    renderConnectedDevices();
  }

  $('recipient-select').addEventListener('change', (e) => {
    setSelectedRecipient(e.target.value);
  });

  function getDeviceTypeLabel(dev) {
    if (dev.isLabAgent || dev.deviceType === 'lab-pc') return 'Lab PC';
    if (dev.deviceType === 'mobile') return 'Mobile';
    return 'Desktop';
  }

  function renderConnectedDevices() {
    const list = $('connected-devices-list');
    const select = $('recipient-select');
    const clients = state.connectedClients || [];

    $('devices-count-pill').textContent = `${clients.length} online`;

    // Rebuild dropdown while keeping valid selection
    const stillExists =
      state.selectedRecipientId === 'ALL' ||
      clients.some((c) => c.deviceId === state.selectedRecipientId);
    if (!stillExists) {
      state.selectedRecipientId = 'ALL';
    }

    const textSelect = $('text-recipient-select');
    const prevTextTarget = textSelect ? textSelect.value : 'ALL';
    const screenSelect = $('screen-recipient-select');
    const prevScreenTarget = screenSelect ? screenSelect.value : 'ALL';

    select.innerHTML = '<option value="ALL">Send to: All Devices (सभी को)</option>';
    if (textSelect) textSelect.innerHTML = '<option value="ALL">Send to: All Devices (सभी को)</option>';
    if (screenSelect) screenSelect.innerHTML = '<option value="ALL">Share with: All Devices (सभी को)</option>';

    for (const c of clients) {
      if (c.deviceId === state.myDeviceId) continue;
      const label = `Send to: ${c.name} (${getDeviceTypeLabel(c)})`;
      const opt = document.createElement('option');
      opt.value = c.deviceId;
      opt.textContent = label;
      select.appendChild(opt);
      if (textSelect) {
        const opt2 = document.createElement('option');
        opt2.value = c.deviceId;
        opt2.textContent = label;
        textSelect.appendChild(opt2);
      }
      if (screenSelect) {
        const opt3 = document.createElement('option');
        opt3.value = c.deviceId;
        opt3.textContent = `Share ONLY with: ${c.name} (${getDeviceTypeLabel(c)})`;
        screenSelect.appendChild(opt3);
      }
    }
    select.value = state.selectedRecipientId;
    if (textSelect) {
      const textTargetStillExists = prevTextTarget === 'ALL' || clients.some((c) => c.deviceId === prevTextTarget);
      textSelect.value = textTargetStillExists ? prevTextTarget : 'ALL';
    }
    if (screenSelect) {
      const screenTargetStillExists = prevScreenTarget === 'ALL' || clients.some((c) => c.deviceId === prevScreenTarget);
      screenSelect.value = screenTargetStillExists ? prevScreenTarget : 'ALL';
    }
    updateBroadcastCheckboxVisibility();

    if (!clients.length) {
      list.innerHTML = '<p class="empty-state">No devices connected yet.</p>';
      return;
    }

    list.innerHTML = '';
    for (const c of clients) {
      const isSelf = c.deviceId === state.myDeviceId;
      const isSelected = !isSelf && state.selectedRecipientId === c.deviceId;

      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `device-chip${isSelf ? ' is-self' : ''}${isSelected ? ' selected' : ''}`;

      const dot = document.createElement('span');
      dot.className = 'online-dot';

      const info = document.createElement('span');
      const nameEl = document.createElement('span');
      nameEl.className = 'device-chip-name';
      nameEl.textContent = isSelf ? `${c.name} (You)` : c.name;

      const subEl = document.createElement('span');
      subEl.className = 'device-chip-sub';
      subEl.textContent = `${getDeviceTypeLabel(c)} · ${c.ip || 'LAN'}${isSelected ? ' · Selected' : ''}`;

      info.append(nameEl, subEl);
      chip.append(dot, info);

      if (!isSelf) {
        chip.onclick = () => {
          const next = state.selectedRecipientId === c.deviceId ? 'ALL' : c.deviceId;
          setSelectedRecipient(next);
          toast(next === 'ALL' ? 'Recipient set to: All Devices' : `Recipient selected: ${c.name}`);
        };
      }

      list.appendChild(chip);
    }
    if (typeof renderWaContacts === 'function') renderWaContacts();
  }

  // =========================================================
  // SERVER INFO & AUTH
  // =========================================================
  function applyBranding(instituteName, creatorName) {
    const inst = instituteName || 'LabSync LAN';
    const creator = creatorName || 'Manas Shukla';
    $('institute-title').textContent = inst;
    $('header-creator-pill').textContent = `by ${creator}`;
    $('footer-creator-name').textContent = creator;
  }

  async function loadServerInfo() {
    const res = await fetch('/api/info');
    const info = await res.json();
    state.serverInfo = info;

    applyBranding(info.instituteName, info.creatorName);
    const hostLabel = info.serverHostname ? `Server: ${info.serverHostname} · ` : '';
    $('lan-url-text').textContent = `${hostLabel}${info.url}`;
    $('qr-url-display').textContent = `${hostLabel}${info.url}`;
    if (info.qrDataUrl) $('qr-img').src = info.qrDataUrl;

    const isLocalhost = ['localhost', '127.0.0.1'].includes(location.hostname);
    const isHttpsNow = location.protocol === 'https:';
    const hasScreenApi = Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    $('https-warning').classList.toggle('hidden', isHttpsNow || isLocalhost || hasScreenApi);
    const switchLink = $('https-switch-link');
    if (switchLink && info.httpsUrl) {
      switchLink.href = info.httpsUrl;
    }
    updateScreenShareControls();
  }

  async function loadAuthStatus() {
    const res = await fetch('/api/auth/status');
    const data = await res.json();
    state.adminConfigured = data.configured;
    state.isAdmin = data.authenticated;
    state.adminUsername = data.username;
    updateAuthUI();
  }

  function updateScreenShareControls() {
    const canShare =
      state.isAdmin || Boolean(state.serverInfo?.allowStudentScreenShare);
    const isSharing = Boolean(state.localStream);
    $('btn-start-share')?.classList.toggle('hidden', !canShare || isSharing);
    $('btn-start-cam-share')?.classList.toggle('hidden', !canShare || isSharing);
    $('btn-stop-share')?.classList.toggle('hidden', !isSharing);
  }

  function updateAuthUI() {
    $('tab-btn-lab').classList.toggle('hidden', !state.isAdmin);
    $('btn-admin-logout').classList.toggle('hidden', !state.isAdmin);
    updateBroadcastCheckboxVisibility();
    if (!state.isAdmin && $('tab-lab').classList.contains('active')) {
      switchTab('files');
    }
    updateScreenShareControls();
    renderFiles();
    if (typeof renderWaContacts === 'function') renderWaContacts();
    if (typeof selectWaChat === 'function') selectWaChat(state.activeChatTargetId);
  }

  $('btn-admin-logout').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    state.isAdmin = false;
    state.adminUsername = null;
    state.agents = [];
    if (location.hash === '#admin') history.replaceState(null, '', location.pathname);
    reconnectSocket();
    updateAuthUI();
    loadFiles();
    toast('Logged out from Admin');
  });

  async function finishAdminSignIn(username) {
    await loadAuthStatus();
    reconnectSocket();
    loadFiles();
    switchTab('lab');
    toast(`Welcome, ${username}`);
  }

  $('btn-show-recovery').addEventListener('click', () => showAuthFormView('recovery'));
  $('btn-back-to-login').addEventListener('click', () => showAuthFormView('login'));

  $('btn-copy-recovery-key').addEventListener('click', async () => {
    const ok = await copyToClipboard($('recovery-key-display').textContent);
    toast(ok ? 'Master Recovery Key copied!' : 'Copy failed — please note it down manually');
  });

  $('btn-recovery-saved').addEventListener('click', async () => {
    $('recovery-key-display').textContent = '';
    closeModal('modal-admin-auth');
    await finishAdminSignIn(state.adminUsername || 'admin');
  });

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('auth-error');
    errEl.classList.add('hidden');

    const username = $('auth-username').value.trim();
    const password = $('auth-password').value;
    const endpoint = state.adminConfigured ? '/api/auth/login' : '/api/auth/setup';

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || 'Authentication failed';
      errEl.classList.remove('hidden');
      return;
    }

    $('auth-password').value = '';
    if (data.recoveryKey) {
      state.adminUsername = data.username;
      $('recovery-key-display').textContent = data.recoveryKey;
      showAuthFormView('reveal');
    } else {
      closeModal('modal-admin-auth');
      await finishAdminSignIn(data.username);
    }
  });

  $('recovery-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('recovery-error');
    errEl.classList.add('hidden');

    const recoveryKey = $('recovery-key-input').value.trim();
    const labKey = $('recovery-lab-key-input').value.trim();
    const newPassword = $('recovery-new-pass-input').value;

    const res = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recoveryKey, labKey, newPassword }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || 'Password reset failed';
      errEl.classList.remove('hidden');
      return;
    }

    $('recovery-key-input').value = '';
    $('recovery-lab-key-input').value = '';
    $('recovery-new-pass-input').value = '';
    state.adminUsername = data.username;
    $('recovery-key-display').textContent = data.recoveryKey;
    showAuthFormView('reveal');
    toast('Password reset! Save your new Master Recovery Key.');
  });

  $('btn-show-qr').addEventListener('click', () => openModal('modal-qr'));

  // =========================================================
  // FILE SHARING + ON-DEMAND THUMBNAIL PREVIEW
  // =========================================================
  async function loadFiles() {
    const res = await fetch(`/api/files?deviceId=${encodeURIComponent(state.myDeviceId)}`);
    const data = await res.json();
    state.files = data.files || [];
    if (data.maxFileSizeMB) $('max-size-label').textContent = data.maxFileSizeMB;
    renderFiles();
  }

  function openFilePreviewModal(file) {
    const q = `?deviceId=${encodeURIComponent(state.myDeviceId)}`;
    const previewUrl = `/api/files/${encodeURIComponent(file.id)}/preview${q}`;
    const downloadUrl = `/api/files/${encodeURIComponent(file.id)}/download${q}`;
    const mime = (file.mimeType || '').toLowerCase();

    $('preview-title').textContent = file.originalName;
    $('preview-meta').textContent = `${formatBytes(file.size)} · Shared by ${file.uploadedBy}`;
    $('preview-download-btn').href = downloadUrl;

    const container = $('preview-content');
    container.innerHTML = '';

    if (mime.startsWith('image/')) {
      const img = document.createElement('img');
      img.src = previewUrl;
      img.alt = file.originalName;
      img.onerror = () => {
        container.innerHTML = `
          <div class="preview-fallback">
            <strong>Preview load नहीं हो पाया</strong>
            <span class="muted small">कृपया टर्मिनल में सर्वर को रीस्टार्ट करें (<code>Ctrl+C</code> फिर <code>npm start</code>) और पेज रिफ्रेश करें।</span>
          </div>`;
      };
      container.appendChild(img);
    } else if (mime.startsWith('video/')) {
      const vid = document.createElement('video');
      vid.src = previewUrl;
      vid.controls = true;
      container.appendChild(vid);
    } else if (mime.startsWith('audio/')) {
      const aud = document.createElement('audio');
      aud.src = previewUrl;
      aud.controls = true;
      container.appendChild(aud);
    } else if (mime === 'application/pdf') {
      const frame = document.createElement('iframe');
      frame.src = previewUrl;
      container.appendChild(frame);
    } else {
      const box = document.createElement('div');
      box.className = 'preview-fallback';
      box.innerHTML = `
        <div class="file-type-chip" style="width:68px;height:60px;font-size:0.95rem;">${getFileExt(file.originalName)}</div>
        <strong>${file.originalName.replace(/</g, '&lt;')}</strong>
        <span class="muted small">Visual thumbnail preview is available for images, PDFs, audio, and video files.</span>
      `;
      container.appendChild(box);
    }

    openModal('modal-preview');
  }

  function renderFiles() {
    const broadcastList = $('broadcast-files-list');
    const sharedList = $('shared-files-list');
    const broadcasts = state.files.filter((f) => f.isBroadcast);
    const shared = state.files.filter((f) => !f.isBroadcast);

    renderFileGroup(broadcastList, broadcasts, 'No broadcast files yet.');
    renderFileGroup(sharedList, shared, 'No shared files yet. Select a file above to share across devices.');
  }

  function renderFileGroup(container, list, emptyMsg) {
    if (!list.length) {
      container.innerHTML = `<p class="empty-state">${emptyMsg}</p>`;
      return;
    }
    container.innerHTML = '';
    for (const f of list) {
      const row = document.createElement('div');
      row.className = 'file-item';

      const left = document.createElement('div');
      left.className = 'file-left';

      const chip = document.createElement('span');
      chip.className = 'file-type-chip';
      chip.textContent = getFileExt(f.originalName);

      const meta = document.createElement('div');
      meta.className = 'file-meta';

      const nameRow = document.createElement('div');
      nameRow.style.display = 'flex';
      nameRow.style.alignItems = 'center';
      nameRow.style.gap = '8px';
      nameRow.style.flexWrap = 'wrap';

      const nameEl = document.createElement('span');
      nameEl.className = 'file-name';
      nameEl.textContent = f.originalName;
      nameRow.appendChild(nameEl);

      if (f.targetDeviceId && f.targetDeviceId !== 'ALL') {
        const dirBadge = document.createElement('span');
        dirBadge.className = 'badge badge-direct';
        dirBadge.textContent =
          f.targetDeviceId === state.myDeviceId
            ? 'Direct for You'
            : `For: ${f.targetDeviceName || 'Selected Device'}`;
        nameRow.appendChild(dirBadge);
      }

      const subEl = document.createElement('span');
      subEl.className = 'muted small';
      subEl.textContent = `${formatBytes(f.size)} · From ${f.uploadedBy} · ${formatTime(f.uploadedAt)}`;

      meta.append(nameRow, subEl);
      left.append(chip, meta);

      const actions = document.createElement('div');
      actions.className = 'btn-group';

      const prevBtn = document.createElement('button');
      prevBtn.className = 'btn btn-outline btn-sm';
      prevBtn.textContent = 'Thumbnail';
      prevBtn.onclick = () => openFilePreviewModal(f);
      actions.appendChild(prevBtn);

      const dlBtn = document.createElement('a');
      dlBtn.href = `/api/files/${encodeURIComponent(f.id)}/download?deviceId=${encodeURIComponent(state.myDeviceId)}`;
      dlBtn.className = 'btn btn-primary btn-sm';
      dlBtn.textContent = 'Download';
      actions.appendChild(dlBtn);

      if (state.isAdmin && (!f.targetDeviceId || f.targetDeviceId === 'ALL')) {
        const pinBtn = document.createElement('button');
        pinBtn.className = 'btn btn-outline btn-sm';
        pinBtn.textContent = f.isBroadcast ? 'Unpin' : 'Pin';
        pinBtn.onclick = async () => {
          await fetch(`/api/files/${encodeURIComponent(f.id)}/broadcast`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isBroadcast: !f.isBroadcast }),
          });
        };
        actions.appendChild(pinBtn);
      }

      const canDelete = state.isAdmin || (f.senderDeviceId && f.senderDeviceId === state.myDeviceId);
      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.className = 'btn btn-danger-soft btn-sm';
        delBtn.textContent = 'Delete';
        delBtn.onclick = async () => {
          const res = await fetch(
            `/api/files/${encodeURIComponent(f.id)}?deviceId=${encodeURIComponent(state.myDeviceId)}`,
            { method: 'DELETE' }
          );
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            toast(err.error || 'Could not delete file');
          }
        };
        actions.appendChild(delBtn);
      }

      row.append(left, actions);
      container.appendChild(row);
    }
  }

  function clearStagedFile() {
    if (state.stagedPreviewUrl) {
      URL.revokeObjectURL(state.stagedPreviewUrl);
      state.stagedPreviewUrl = null;
    }
    state.stagedFile = null;
    state.stagedThumbVisible = false;
    $('file-input').value = '';
    $('staged-file-bar').classList.add('hidden');
    $('staged-thumb-box').classList.add('hidden');
    $('staged-thumb-box').innerHTML = '';
    $('btn-staged-preview').textContent = 'Show Thumbnail';
  }

  function stageFile(file) {
    clearStagedFile();
    if (!file) return;
    state.stagedFile = file;
    $('staged-file-ext').textContent = getFileExt(file.name);
    $('staged-file-name').textContent = file.name;
    $('staged-file-size').textContent = `${formatBytes(file.size)} · Ready to upload`;
    $('staged-file-bar').classList.remove('hidden');
  }

  $('btn-staged-preview').addEventListener('click', () => {
    const file = state.stagedFile;
    if (!file) return;
    const box = $('staged-thumb-box');
    if (state.stagedThumbVisible) {
      box.classList.add('hidden');
      box.innerHTML = '';
      state.stagedThumbVisible = false;
      $('btn-staged-preview').textContent = 'Show Thumbnail';
      return;
    }

    state.stagedThumbVisible = true;
    $('btn-staged-preview').textContent = 'Hide Thumbnail';
    box.innerHTML = '';
    if (file.type.startsWith('image/')) {
      state.stagedPreviewUrl = URL.createObjectURL(file);
      const img = document.createElement('img');
      img.src = state.stagedPreviewUrl;
      img.alt = file.name;
      box.appendChild(img);
    } else {
      const note = document.createElement('p');
      note.className = 'muted small';
      note.textContent = `${getFileExt(file.name)} file (${formatBytes(file.size)}) — image thumbnail is available for image files.`;
      box.appendChild(note);
    }
    box.classList.remove('hidden');
  });

  $('btn-clear-staged').addEventListener('click', clearStagedFile);
  $('btn-upload-staged').addEventListener('click', () => {
    if (state.stagedFile) uploadFile(state.stagedFile);
  });

  function uploadFile(file) {
    if (!file) return;
    const formData = new FormData();
    formData.append('file', file);
    const sender = $('sender-name-input').value.trim() || state.myDeviceName;
    formData.append('senderName', sender);
    formData.append('senderDeviceId', state.myDeviceId);

    const targetId = state.selectedRecipientId || 'ALL';
    const targetObj = state.connectedClients.find((c) => c.deviceId === targetId);
    formData.append('targetDeviceId', targetId);
    formData.append('targetDeviceName', targetId === 'ALL' ? 'All Devices' : (targetObj?.name || 'Selected Device'));

    if (state.isAdmin && targetId === 'ALL' && $('broadcast-checkbox').checked) {
      formData.append('isBroadcast', 'true');
    }

    const wrap = $('upload-progress-wrap');
    const bar = $('upload-progress-bar');
    const txt = $('upload-progress-text');
    wrap.classList.remove('hidden');
    bar.style.width = '0%';
    txt.textContent = '0%';

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/upload');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        const pct = Math.round((ev.loaded / ev.total) * 100);
        bar.style.width = `${pct}%`;
        txt.textContent = `${pct}%`;
      }
    };
    xhr.onload = () => {
      wrap.classList.add('hidden');
      if (xhr.status >= 200 && xhr.status < 300) {
        const destLabel = targetId === 'ALL' ? 'All Devices' : (targetObj?.name || 'selected device');
        toast(`Sent "${file.name}" to ${destLabel}`);
        clearStagedFile();
      } else {
        try {
          const err = JSON.parse(xhr.responseText);
          toast(err.error || 'Upload failed');
        } catch {
          toast('Upload failed');
        }
      }
    };
    xhr.onerror = () => {
      wrap.classList.add('hidden');
      toast('Network error while uploading');
    };
    xhr.send(formData);
  }

  $('btn-pick-file').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => stageFile(e.target.files[0]));

  const dropZone = $('drop-zone');
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files?.length) stageFile(e.dataTransfer.files[0]);
  });

  // =========================================================
  // WEBRTC SCREEN SHARING (1-TO-MANY LAN BROADCAST)
  // =========================================================
  const RTC_CONFIG = { iceServers: [] };

  function getSelectedScreenTarget(overrideTargetId = null) {
    const targetId =
      typeof overrideTargetId === 'string' && overrideTargetId
        ? overrideTargetId
        : ($('screen-recipient-select')?.value || 'ALL');
    if (targetId === 'ALL') return { targetDeviceId: 'ALL', targetDeviceName: 'All Devices' };
    const peer = state.connectedClients.find((c) => c.deviceId === targetId);
    return { targetDeviceId: targetId, targetDeviceName: peer?.name || 'Selected Device' };
  }

  async function startCameraShare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Camera sharing requires HTTPS mode over LAN — click "switch to HTTPS mode" above.');
      return;
    }
    const { targetDeviceId, targetDeviceName } = getSelectedScreenTarget();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: true,
      });
      state.localStream = stream;
      const baseLabel = $('sender-name-input').value.trim() || state.myDeviceName || 'Mobile Camera';
      const label = `${baseLabel} (Live Camera)`;
      socket.emit('screen:start_broadcast', { label, targetDeviceId, targetDeviceName }, (ack) => {
        if (!ack?.ok) {
          toast(ack?.error || 'Camera sharing not permitted');
          stopScreenShare();
          return;
        }
        updateScreenShareControls();
        toast(
          targetDeviceId === 'ALL'
            ? 'Live camera broadcast started for All Devices.'
            : `Live camera shared privately with ${targetDeviceName} only!`
        );
      });
      stream.getVideoTracks()[0].addEventListener('ended', () => stopScreenShare());
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        toast(`Camera share error: ${err.message}`);
      }
    }
  }

  async function startScreenShare(helpTargetDeviceId = null) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
      if (isMobile) {
        toast('Mobile browsers block full-screen capture — use "Share Camera (Mobile/PC)" on HTTPS mode instead.');
      } else {
        toast('Screen sharing over LAN requires HTTPS — click "switch to HTTPS mode" above (or open LabSync App).');
      }
      return;
    }
    const targetPeerId = typeof helpTargetDeviceId === 'string' && helpTargetDeviceId !== 'ALL' ? helpTargetDeviceId : null;
    const { targetDeviceId, targetDeviceName } = getSelectedScreenTarget(targetPeerId);

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: true,
      });

      state.localStream = stream;
      const baseLabel =
        $('sender-name-input').value.trim() ||
        (state.isAdmin ? `${state.adminUsername} (Host Screen)` : 'LAN Screen Share');
      const label = targetPeerId ? `${baseLabel} (Help Screen)` : baseLabel;

      socket.emit(
        'screen:start_broadcast',
        { label, targetDeviceId, targetDeviceName, helpTargetDeviceId: targetPeerId },
        (ack) => {
          if (!ack?.ok) {
            toast(ack?.error || 'Screen sharing not permitted');
            stopScreenShare();
            return;
          }
          updateScreenShareControls();
          toast(
            targetDeviceId === 'ALL'
              ? 'Screen broadcast started! Anyone on LAN can now watch.'
              : `Screen shared privately with ${targetDeviceName} only!`
          );
        }
      );

      stream.getVideoTracks()[0].addEventListener('ended', () => stopScreenShare());
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        toast(`Screen share error: ${err.message}`);
      }
    }
  }

  function stopScreenShare() {
    if (state.localStream) {
      state.localStream.getTracks().forEach((t) => t.stop());
      state.localStream = null;
    }
    for (const pc of state.broadcasterPeers.values()) {
      pc.close();
    }
    state.broadcasterPeers.clear();
    socket?.emit('screen:stop_broadcast');
    updateScreenShareControls();
  }

  async function handleWatcherJoined(watcherId) {
    if (!state.localStream) return;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    state.broadcasterPeers.set(watcherId, pc);

    state.localStream.getTracks().forEach((track) => pc.addTrack(track, state.localStream));

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        socket.emit('screen:ice_candidate', { targetId: watcherId, candidate: ev.candidate });
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('screen:offer', { targetId: watcherId, sdp: offer });
  }

  function watchBroadcast(broadcasterId, label) {
    closeVideoView();
    state.watchingBroadcasterId = broadcasterId;
    $('video-stage-title').textContent = `Watching: ${label}`;
    $('video-stage-card').classList.remove('hidden');
    socket.emit('screen:watch', { broadcasterId });
  }

  function closeVideoView() {
    if (state.watcherPeer) {
      state.watcherPeer.close();
      state.watcherPeer = null;
    }
    state.watchingBroadcasterId = null;
    $('remote-video').srcObject = null;
    $('video-stage-card').classList.add('hidden');
  }

  function renderBroadcasters() {
    const list = $('broadcasters-list');
    if (!state.broadcasters.length) {
      list.innerHTML = '<p class="empty-state">No active screen broadcasts right now.</p>';
      return;
    }
    list.innerHTML = '';
    for (const b of state.broadcasters) {
      const card = document.createElement('div');
      card.className = 'broadcaster-card';

      const info = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = b.broadcasterName;
      const meta = document.createElement('div');
      meta.className = 'muted small';
      const isPrivate = b.targetDeviceId && b.targetDeviceId !== 'ALL';
      if (isPrivate) {
        meta.textContent =
          b.targetDeviceId === state.myDeviceId
            ? 'Private Screen Share for You · Live'
            : `Private for: ${b.targetDeviceName || 'Selected Device'} · Live`;
      } else {
        meta.textContent = b.isAdmin ? 'Host Broadcast (All Devices) · Live' : 'LAN Broadcast (All Devices) · Live';
      }
      info.append(title, meta);

      const btn = document.createElement('button');
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = 'Watch Live';
      btn.onclick = () => watchBroadcast(b.socketId, b.broadcasterName);

      card.append(info, btn);
      list.appendChild(card);
    }
  }

  $('btn-start-share').addEventListener('click', () => startScreenShare(null));
  $('btn-start-cam-share')?.addEventListener('click', startCameraShare);
  $('btn-stop-share').addEventListener('click', stopScreenShare);
  $('btn-close-video').addEventListener('click', closeVideoView);


  $('btn-fullscreen-video').addEventListener('click', () => {
    const vid = $('remote-video');
    if (vid.requestFullscreen) vid.requestFullscreen();
  });

  // =========================================================
  // ADMIN LAB CONTROL
  // =========================================================
  function renderLabAgents() {
    $('lab-count-badge').textContent = state.agents.length;
    const grid = $('lab-agents-grid');

    if (!state.agents.length) {
      grid.innerHTML = `
        <div class="card empty-state-card">
          <h3>No Lab PC Agents Connected Yet</h3>
          <p class="muted">Run the one-time setup script (<code>agent/setup-windows.bat</code> or <code>agent/setup-macos.sh</code>) on your institute computers with your Agent Secret Key from <strong>Settings &amp; Agent Key</strong>.</p>
        </div>`;
      return;
    }

    grid.innerHTML = '';
    for (const agent of state.agents) {
      const card = document.createElement('div');
      card.className = 'agent-card';
      card.dataset.agentId = agent.agentId;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'agent-thumb-wrap';
      thumbWrap.onclick = () => openRemoteControl(agent.agentId, false);

      if (agent.lastThumbnail) {
        const img = document.createElement('img');
        img.id = `thumb-${agent.agentId}`;
        img.src = `data:image/jpeg;base64,${agent.lastThumbnail}`;
        img.alt = agent.hostname;
        thumbWrap.appendChild(img);
      } else {
        const ph = document.createElement('span');
        ph.className = 'agent-thumb-placeholder';
        ph.textContent = 'Waiting for preview...';
        thumbWrap.appendChild(ph);
      }

      const badges = document.createElement('div');
      badges.className = 'agent-badges';
      badges.innerHTML = `<span class="badge badge-success">Online</span>`;
      if (agent.locked) badges.innerHTML += `<span class="badge badge-danger">Locked</span>`;
      if (agent.appPolicy?.enabled) {
        badges.innerHTML += `<span class="badge badge-warn">App Restricted (${agent.appPolicy.allowedApps.length})</span>`;
      }
      thumbWrap.appendChild(badges);

      const body = document.createElement('div');
      body.className = 'agent-body';

      const titleRow = document.createElement('div');
      titleRow.className = 'agent-title-row';
      const h4 = document.createElement('strong');
      h4.textContent = agent.hostname;
      const osTag = document.createElement('span');
      osTag.className = 'muted small';
      osTag.textContent = `${agent.os} · ${agent.ip}`;
      titleRow.append(h4, osTag);
      body.appendChild(titleRow);

      if (agent.recentViolations?.length && agent.appPolicy?.enabled) {
        const v = agent.recentViolations[0];
        const vNote = document.createElement('div');
        vNote.className = 'violation-note';
        vNote.textContent = `Blocked app: ${v.appName} (${formatTime(v.timestamp)})`;
        body.appendChild(vNote);
      }

      const actions = document.createElement('div');
      actions.className = 'agent-actions';

      const viewBtn = document.createElement('button');
      viewBtn.className = 'btn btn-outline btn-sm';
      viewBtn.textContent = 'View Only';
      viewBtn.onclick = () => openRemoteControl(agent.agentId, false);

      const ctrlBtn = document.createElement('button');
      ctrlBtn.className = 'btn btn-primary btn-sm';
      ctrlBtn.textContent = 'Control';
      ctrlBtn.onclick = () => openRemoteControl(agent.agentId, true);

      const lockBtn = document.createElement('button');
      lockBtn.className = agent.locked ? 'btn btn-success btn-sm' : 'btn btn-danger btn-sm';
      lockBtn.textContent = agent.locked ? 'Unlock' : 'Lock';
      lockBtn.onclick = () => toggleLock(agent.agentId, !agent.locked);

      const policyBtn = document.createElement('button');
      policyBtn.className = 'btn btn-outline btn-sm';
      policyBtn.textContent = 'App Policy';
      policyBtn.onclick = () => openPolicyModal(agent.agentId);

      actions.append(viewBtn, ctrlBtn, lockBtn, policyBtn);

      if (agent.appPolicy?.enabled) {
        const unblockBtn = document.createElement('button');
        unblockBtn.className = 'btn btn-success btn-sm';
        unblockBtn.textContent = 'Unblock Apps';
        unblockBtn.onclick = () => {
          socket.emit('lab:app_policy', { agentId: agent.agentId, enabled: false, allowedApps: [] });
          toast(`All apps unblocked on ${agent.hostname}`);
        };
        actions.appendChild(unblockBtn);
      }
      body.appendChild(actions);

      card.append(thumbWrap, body);
      grid.appendChild(card);
    }
  }

  function toggleLock(agentId, locked) {
    let message = 'Screen Locked by Institute Admin';
    if (locked) {
      const custom = prompt('Lock screen message (optional):', message);
      if (custom === null) return;
      message = custom.trim() || message;
    }
    socket.emit('lab:lock', { agentId, locked, message });
    toast(locked ? 'Lock command sent' : 'Unlock command sent');
  }

  $('btn-lock-all').addEventListener('click', () => toggleLock('ALL', true));
  $('btn-unlock-all').addEventListener('click', () => toggleLock('ALL', false));

  const COMMON_LAB_APPS = [
    { label: 'Google Chrome', exe: 'chrome.exe' },
    { label: 'Microsoft Edge', exe: 'msedge.exe' },
    { label: 'Mozilla Firefox', exe: 'firefox.exe' },
    { label: 'VS Code', exe: 'code.exe' },
    { label: 'Notepad', exe: 'notepad.exe' },
    { label: 'Calculator', exe: 'calc.exe' },
    { label: 'MS Word', exe: 'winword.exe' },
    { label: 'MS Excel', exe: 'excel.exe' },
    { label: 'MS PowerPoint', exe: 'powerpnt.exe' },
    { label: 'Tally', exe: 'tally.exe' },
    { label: 'MS Paint', exe: 'mspaint.exe' },
    { label: 'Command Prompt', exe: 'cmd.exe' },
    { label: 'Python', exe: 'python.exe' },
  ];

  function normAppKey(name) {
    const s = String(name || '').trim().toLowerCase();
    return s.endsWith('.exe') ? s.slice(0, -4) : s;
  }

  function renderPolicyChecklist(agent, selectedList) {
    const container = $('policy-apps-checklist');
    if (!container) return;
    const selectedKeys = new Set((selectedList || []).map(normAppKey).filter(Boolean));
    const itemsMap = new Map();

    for (const app of COMMON_LAB_APPS) {
      itemsMap.set(normAppKey(app.exe), { label: app.label, exe: app.exe, running: false });
    }
    const liveApps = agent
      ? (agent.runningApps || [])
      : Array.from(new Set(state.agents.flatMap((a) => a.runningApps || [])));
    for (const exe of liveApps) {
      const k = normAppKey(exe);
      if (!k) continue;
      if (itemsMap.has(k)) {
        itemsMap.get(k).running = true;
      } else {
        itemsMap.set(k, { label: exe, exe, running: true });
      }
    }
    for (const raw of (selectedList || [])) {
      const k = normAppKey(raw);
      if (k && !itemsMap.has(k)) {
        itemsMap.set(k, { label: raw, exe: raw, running: false });
      }
    }

    container.innerHTML = '';
    const sorted = Array.from(itemsMap.values()).sort((a, b) => {
      if (a.running !== b.running) return a.running ? -1 : 1;
      return a.label.localeCompare(b.label);
    });

    for (const item of sorted) {
      const lbl = document.createElement('label');
      lbl.className = 'checkbox-label';
      lbl.style.padding = '6px 8px';
      lbl.style.borderRadius = '8px';
      lbl.style.background = item.running ? 'rgba(56,189,248,0.12)' : 'rgba(30,41,59,0.55)';
      lbl.style.border = item.running ? '1px solid rgba(56,189,248,0.35)' : '1px solid rgba(148,163,184,0.15)';
      lbl.style.fontSize = '0.82rem';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'policy-app-cb';
      cb.value = item.exe;
      cb.checked = selectedKeys.has(normAppKey(item.exe));

      const txt = document.createElement('span');
      txt.textContent = item.running ? `${item.label} (Open)` : item.label;
      txt.title = item.exe;

      lbl.append(cb, txt);
      container.appendChild(lbl);
    }
  }

  function openPolicyModal(agentId) {
    state.policyTargetAgentId = agentId;
    const agent = agentId === 'ALL' ? null : state.agents.find((a) => a.agentId === agentId);
    $('policy-modal-title').textContent =
      agentId === 'ALL'
        ? 'App Block / Unblock — ALL Lab PCs'
        : `App Block / Unblock — ${agent?.hostname || agentId}`;

    const policy = agent?.appPolicy || { enabled: false, allowedApps: [] };
    const statusEl = $('policy-status-text');
    if (statusEl) {
      if (agentId === 'ALL') {
        const restrictedCount = state.agents.filter((a) => a.appPolicy?.enabled).length;
        statusEl.innerHTML = restrictedCount
          ? `Status: <strong>${restrictedCount} PC(s) currently restricted</strong>`
          : 'Status: <strong style="color:#4ade80;">All Apps Allowed (Unblocked)</strong>';
      } else {
        statusEl.innerHTML = policy.enabled
          ? `Status: <strong style="color:#fbbf24;">Restricted (${(policy.allowedApps || []).length} apps allowed)</strong>`
          : 'Status: <strong style="color:#4ade80;">All Apps Allowed (Unblocked)</strong>';
      }
    }

    renderPolicyChecklist(agent, policy.allowedApps || []);
    $('policy-apps-input').value = '';
    openModal('modal-policy');
  }

  $('btn-policy-all').addEventListener('click', () => openPolicyModal('ALL'));

  $('btn-unblock-all-apps')?.addEventListener('click', () => {
    socket.emit('lab:app_policy', {
      agentId: state.policyTargetAgentId,
      enabled: false,
      allowedApps: [],
    });
    closeModal('modal-policy');
    toast(state.policyTargetAgentId === 'ALL' ? 'All apps unblocked on ALL Lab PCs!' : 'All apps unblocked on this PC!');
  });

  $('btn-policy-clear-selection')?.addEventListener('click', () => {
    document.querySelectorAll('.policy-app-cb').forEach((cb) => { cb.checked = false; });
    $('policy-apps-input').value = '';
  });

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const presetList = btn.dataset.preset.split(',').map((s) => s.trim()).filter(Boolean);
      const agent = state.policyTargetAgentId === 'ALL'
        ? null
        : state.agents.find((a) => a.agentId === state.policyTargetAgentId);
      renderPolicyChecklist(agent, presetList);
    });
  });

  $('btn-save-policy').addEventListener('click', () => {
    const checkedApps = Array.from(document.querySelectorAll('.policy-app-cb:checked')).map((cb) => cb.value);
    const customApps = $('policy-apps-input')
      .value.split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedApps = Array.from(new Set([...checkedApps, ...customApps]));

    if (!allowedApps.length) {
      toast('Select at least 1 app to keep open, or click "Allow All Apps (Unblock All)".');
      return;
    }

    socket.emit('lab:app_policy', {
      agentId: state.policyTargetAgentId,
      enabled: true,
      allowedApps,
    });
    closeModal('modal-policy');
    toast(`Only ${allowedApps.length} selected app(s) allowed — other apps blocked.`);
  });

  // ----- Remote View & Control Canvas -----
  const canvas = $('remote-canvas');
  const ctx = canvas.getContext('2d');
  const frameImg = new Image();

  function setRemoteControlMode(enabled) {
    state.remoteControlEnabled = Boolean(enabled);
    const agent = state.agents.find((a) => a.agentId === state.activeRemoteAgentId);
    const toggleBtn = $('btn-remote-mode-toggle');
    const keysWrap = $('remote-control-keys');
    const footerEl = $('remote-footer');

    if (state.remoteControlEnabled) {
      $('remote-title').textContent = `Remote Control — ${agent?.hostname || ''}`;
      $('remote-subtitle').textContent = `${agent?.os || ''} · ${agent?.ip || ''} · Control Active (mouse & keyboard enabled)`;
      if (toggleBtn) {
        toggleBtn.textContent = 'Control Active (Switch to View Only)';
        toggleBtn.className = 'btn btn-primary btn-sm';
      }
      keysWrap?.classList.remove('hidden');
      footerEl?.classList.remove('hidden');
      canvas.style.cursor = 'crosshair';
      canvas.focus();
    } else {
      $('remote-title').textContent = `View Screen — ${agent?.hostname || ''}`;
      $('remote-subtitle').textContent = `${agent?.os || ''} · ${agent?.ip || ''} · View Only (mouse & keyboard disabled)`;
      if (toggleBtn) {
        toggleBtn.textContent = 'View Only (Enable Control)';
        toggleBtn.className = 'btn btn-outline btn-sm';
      }
      keysWrap?.classList.add('hidden');
      footerEl?.classList.add('hidden');
      canvas.style.cursor = 'default';
    }
  }

  function openRemoteControl(agentId, allowControl = false) {
    const agent = state.agents.find((a) => a.agentId === agentId);
    if (!agent) return;
    state.activeRemoteAgentId = agentId;
    $('btn-remote-lock-toggle').textContent = agent.locked ? 'Unlock PC' : 'Lock PC';
    setRemoteControlMode(allowControl);

    openModal('modal-remote');
    socket.emit('lab:request_stream', { agentId });
  }

  $('btn-remote-mode-toggle')?.addEventListener('click', () => {
    setRemoteControlMode(!state.remoteControlEnabled);
    toast(state.remoteControlEnabled ? 'Remote Control enabled' : 'Switched to View Only mode');
  });

  $('btn-remote-lock-toggle').addEventListener('click', () => {
    const agent = state.agents.find((a) => a.agentId === state.activeRemoteAgentId);
    if (!agent) return;
    toggleLock(agent.agentId, !agent.locked);
    $('btn-remote-lock-toggle').textContent = !agent.locked ? 'Unlock PC' : 'Lock PC';
  });

  function getNormalizedCoords(ev) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
    };
  }

  let lastMoveSent = 0;
  canvas.addEventListener('mousemove', (ev) => {
    if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
    const now = Date.now();
    if (now - lastMoveSent < 60) return;
    lastMoveSent = now;
    const { x, y } = getNormalizedCoords(ev);
    socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'move', x, y } });
  });

  canvas.addEventListener('click', (ev) => {
    if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
    canvas.focus();
    const { x, y } = getNormalizedCoords(ev);
    socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'click', button: 'left', x, y } });
  });

  canvas.addEventListener('dblclick', (ev) => {
    if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
    const { x, y } = getNormalizedCoords(ev);
    socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'dblclick', x, y } });
  });

  canvas.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
    const { x, y } = getNormalizedCoords(ev);
    socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'click', button: 'right', x, y } });
  });

  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
    socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'scroll', dy: ev.deltaY > 0 ? -3 : 3 } });
  });

  canvas.addEventListener('keydown', (ev) => {
    if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
    ev.preventDefault();
    if ((ev.ctrlKey || ev.metaKey) && ev.key.length === 1) {
      socket.emit('lab:input', {
        agentId: state.activeRemoteAgentId,
        event: { type: 'hotkey', keys: ['ctrl', ev.key.toLowerCase()] },
      });
    } else if (ev.key.length === 1) {
      socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'type', text: ev.key } });
    } else {
      socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'key', key: ev.key } });
    }
  });

  document.querySelectorAll('[data-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
      socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'key', key: btn.dataset.key } });
    });
  });

  document.querySelectorAll('[data-hotkey]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.activeRemoteAgentId || !state.remoteControlEnabled) return;
      socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'hotkey', keys: btn.dataset.hotkey.split('+') } });
    });
  });

  function sendRemoteTextInput() {
    const val = $('remote-type-input').value;
    if (!val || !state.activeRemoteAgentId || !state.remoteControlEnabled) return;
    socket.emit('lab:input', { agentId: state.activeRemoteAgentId, event: { type: 'type', text: val } });
    $('remote-type-input').value = '';
  }

  $('btn-remote-send-text').addEventListener('click', sendRemoteTextInput);
  $('remote-type-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendRemoteTextInput();
  });

  // ----- Admin Settings -----
  $('btn-admin-settings').addEventListener('click', async () => {
    const res = await fetch('/api/admin/config');
    if (!res.ok) return toast('Admin session expired');
    const data = await res.json();
    $('agent-secret-display').textContent = data.agentSecret;
    $('setting-institute-name').value = data.settings.instituteName || 'LabSync LAN';
    $('setting-creator-name').value = data.settings.creatorName || 'Manas Shukla';
    $('setting-student-uploads').checked = Boolean(data.settings.allowStudentUploads);
    $('setting-student-screenshare').checked = Boolean(data.settings.allowStudentScreenShare);
    openModal('modal-settings');
  });

  $('btn-copy-secret').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('agent-secret-display').textContent);
      toast('Agent Secret Key copied');
    } catch {
      toast('Copy failed — select manually');
    }
  });

  $('btn-rotate-secret').addEventListener('click', async () => {
    if (!confirm('Generate a new Agent Secret Key? Existing lab PCs will need the updated key.')) return;
    const res = await fetch('/api/admin/rotate-agent-secret', { method: 'POST' });
    const data = await res.json();
    $('agent-secret-display').textContent = data.agentSecret;
    toast('New Agent Secret Key generated');
  });

  $('btn-save-settings').addEventListener('click', async () => {
    const res = await fetch('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instituteName: $('setting-institute-name').value.trim(),
        creatorName: $('setting-creator-name').value.trim(),
        allowStudentUploads: $('setting-student-uploads').checked,
        allowStudentScreenShare: $('setting-student-screenshare').checked,
      }),
    });
    if (res.ok) {
      closeModal('modal-settings');
      loadServerInfo();
      toast('Settings saved');
    }
  });

  // =========================================================
  // SOCKET.IO
  // =========================================================
  function connectSocket() {
    socket = io();

    socket.on('connect', () => {
      registerDeviceWithServer();
    });

    socket.on('network:clients', ({ count, clients, broadcasters }) => {
      $('connected-count').textContent = count;
      state.connectedClients = clients || [];
      state.broadcasters = broadcasters || [];
      renderConnectedDevices();
      renderBroadcasters();
    });

    socket.on('files:updated', () => loadFiles());

    socket.on('files:direct_received', ({ fileName, from }) => {
      toast(`New direct file from ${from}: "${fileName}"`);
      loadFiles();
    });

    socket.on('messages:updated', () => loadMessages());

    socket.on('messages:direct_received', ({ from, preview }) => {
      toast(`New message from ${from}: "${preview}"`);
      loadMessages();
    });

    socket.on('chat:approved_peers', (peers) => {
      state.approvedChatPeers = new Set(Array.isArray(peers) ? peers : []);
      for (const pid of state.approvedChatPeers) { state.pendingOutgoingChatPeers.delete(pid); }
      renderWaContacts();
      selectWaChat(state.activeChatTargetId);
    });

    socket.on('chat:request_received', (req) => {
      if (!req || !req.fromDeviceId) return;
      state.pendingIncomingChatReq = req;
      const banner = $('chat-request-banner');
      const txt = $('chat-req-text');
      if (txt) txt.textContent = `${req.fromName} wants to chat & share screen for help in this session.`;
      if (banner) banner.classList.remove('hidden');
      toast(`Chat & Help request from ${req.fromName}`);
    });

    socket.on('chat:request_accepted', ({ peerDeviceId, peerName }) => {
      state.approvedChatPeers.add(peerDeviceId);
      state.pendingOutgoingChatPeers.delete(peerDeviceId);
      toast(`${peerName} accepted your chat & help request!`);
      renderWaContacts();
      selectWaChat(state.activeChatTargetId);
    });

    socket.on('chat:request_declined', ({ peerDeviceId, peerName }) => {
      state.pendingOutgoingChatPeers.delete(peerDeviceId);
      toast(`${peerName} declined your chat request.`);
      selectWaChat(state.activeChatTargetId);
    });

    socket.on('admin:notification', ({ kind, title, body, targetDeviceId }) => {
      if (targetDeviceId && targetDeviceId !== 'ALL' && targetDeviceId !== state.myDeviceId) return;
      toast(`${title}: ${body}`);
      showBrowserAdminNotification(title, body, kind);
    });

    socket.on('settings:updated', (s) => {
      state.serverInfo = { ...(state.serverInfo || {}), ...s };
      applyBranding(s.instituteName, s.creatorName);
      updateScreenShareControls();
    });

    socket.on('screen:broadcasters', (list) => {
      state.broadcasters = list || [];
      renderBroadcasters();
    });

    socket.on('screen:direct_shared', ({ from }) => {
      toast(`${from} is sharing their screen privately with you! Open Screen Share tab to watch.`);
    });

    socket.on('screen:broadcast_ended', ({ broadcasterId }) => {
      if (state.watchingBroadcasterId === broadcasterId) {
        closeVideoView();
        toast('Screen broadcast ended');
      }
    });

    socket.on('screen:watcher_joined', ({ watcherId }) => handleWatcherJoined(watcherId));

    socket.on('screen:offer', async ({ broadcasterId, sdp }) => {
      if (state.watchingBroadcasterId !== broadcasterId) return;
      const pc = new RTCPeerConnection(RTC_CONFIG);
      state.watcherPeer = pc;

      pc.ontrack = (ev) => {
        $('remote-video').srcObject = ev.streams[0];
      };
      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          socket.emit('screen:ice_candidate', { targetId: broadcasterId, candidate: ev.candidate });
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('screen:answer', { broadcasterId, sdp: answer });
    });

    socket.on('screen:answer', async ({ watcherId, sdp }) => {
      const pc = state.broadcasterPeers.get(watcherId);
      if (pc) await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    });

    socket.on('screen:ice_candidate', async ({ fromId, candidate }) => {
      const pc = state.broadcasterPeers.get(fromId) || state.watcherPeer;
      if (pc && candidate) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch {
          // ignore
        }
      }
    });

    socket.on('lab:agents_list', (agents) => {
      state.agents = agents || [];
      renderLabAgents();
    });

    socket.on('lab:thumbnail', ({ agentId, image, runningApps }) => {
      const agent = state.agents.find((a) => a.agentId === agentId);
      if (agent) {
        agent.lastThumbnail = image;
        if (Array.isArray(runningApps)) agent.runningApps = runningApps;
      }
      const imgEl = document.getElementById(`thumb-${agentId}`);
      if (imgEl) {
        imgEl.src = `data:image/jpeg;base64,${image}`;
      } else {
        renderLabAgents();
      }
    });

    socket.on('lab:frame', ({ agentId, image }) => {
      if (state.activeRemoteAgentId !== agentId) return;
      frameImg.onload = () => {
        if (canvas.width !== frameImg.width || canvas.height !== frameImg.height) {
          canvas.width = frameImg.width;
          canvas.height = frameImg.height;
        }
        ctx.drawImage(frameImg, 0, 0);
      };
      frameImg.src = `data:image/jpeg;base64,${image}`;
    });

    socket.on('lab:policy_violation', ({ hostname, appName }) => {
      toast(`Policy blocked "${appName}" on ${hostname}`);
    });
  }

  function reconnectSocket() {
    if (socket) socket.disconnect();
    connectSocket();
  }

  // =========================================================
  // BROWSER NOTIFICATIONS FOR ADMIN MESSAGES & FILES
  // =========================================================
  let notifAsked = false;
  function requestNotificationPermissionOnce() {
    if (notifAsked || !('Notification' in window)) return;
    notifAsked = true;
    if (Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }
  document.addEventListener('click', requestNotificationPermissionOnce, { once: true });

  function showBrowserAdminNotification(title, body, kind) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title || 'LabSync Admin', {
        body: body || 'Open LabSync LAN to view.',
        icon: '/icon-192.png',
      });
      n.onclick = () => {
        window.focus();
        switchTab(kind === 'file' ? 'files' : 'text');
        n.close();
      };
    } catch {}
  }

  // =========================================================
  // WHATSAPP-STYLE LAN CHAT, APPROVAL & HELP SCREEN SHARE
  // =========================================================
  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fallback below
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }

  function getInitials(name) {
    const parts = String(name || 'U').trim().split(/\s+/);
    return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
  }

  function renderWaContacts() {
    const list = $('wa-contacts-list');
    if (!list) return;
    const clients = (state.connectedClients || []).filter((c) => c.deviceId !== state.myDeviceId);
    const countEl = $('wa-online-count');
    if (countEl) countEl.textContent = `${(state.connectedClients || []).length} online`;

    if (state.activeChatTargetId !== 'ALL' && !clients.some((c) => c.deviceId === state.activeChatTargetId)) {
      state.activeChatTargetId = 'ALL';
    }

    list.innerHTML = '';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `wa-contact${state.activeChatTargetId === 'ALL' ? ' active' : ''}`;
    allBtn.innerHTML = `
      <span class="wa-avatar">ALL</span>
      <span class="wa-contact-meta">
        <span class="wa-contact-name">All Devices (Broadcast)</span>
        <span class="wa-contact-sub">Everyone on Wi-Fi / LAN</span>
      </span>`;
    allBtn.onclick = () => selectWaChat('ALL');
    list.appendChild(allBtn);

    for (const c of clients) {
      const approved = state.isAdmin || state.approvedChatPeers.has(c.deviceId);
      const pending = state.pendingOutgoingChatPeers.has(c.deviceId);
      const statusLabel = state.isAdmin
        ? 'Direct (Admin)'
        : approved
          ? 'Approved · Chat & Help'
          : pending
            ? 'Request sent...'
            : 'Approval needed';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `wa-contact${state.activeChatTargetId === c.deviceId ? ' active' : ''}`;

      const av = document.createElement('span');
      av.className = 'wa-avatar';
      av.textContent = getInitials(c.name);

      const meta = document.createElement('span');
      meta.className = 'wa-contact-meta';
      const nm = document.createElement('span');
      nm.className = 'wa-contact-name';
      nm.textContent = c.name;
      const sub = document.createElement('span');
      sub.className = 'wa-contact-sub';
      sub.textContent = `${getDeviceTypeLabel(c)} · ${statusLabel}`;
      meta.append(nm, sub);

      btn.append(av, meta);
      btn.onclick = () => selectWaChat(c.deviceId);
      list.appendChild(btn);
    }
  }

  function selectWaChat(deviceId) {
    state.activeChatTargetId = deviceId || 'ALL';
    const textSelect = $('text-recipient-select');
    if (textSelect) textSelect.value = state.activeChatTargetId;

    const isAll = state.activeChatTargetId === 'ALL';
    const peer = !isAll ? state.connectedClients.find((c) => c.deviceId === state.activeChatTargetId) : null;

    const titleEl = $('wa-active-title');
    const subEl = $('wa-active-sub');
    const gateEl = $('wa-approval-gate');
    const listEl = $('messages-list');
    const composerEl = $('wa-composer');
    const helpBtn = $('btn-wa-help-share');
    const reqBtn = $('btn-send-chat-request');

    if (isAll) {
      if (titleEl) titleEl.textContent = 'All Devices (Broadcast)';
      if (subEl) subEl.textContent = 'Everyone on this Wi-Fi / LAN';
      if (gateEl) gateEl.classList.add('hidden');
      if (listEl) listEl.classList.remove('hidden');
      if (composerEl) composerEl.classList.remove('hidden');
      if (helpBtn) helpBtn.classList.add('hidden');
    } else {
      const peerName = peer?.name || 'Device';
      const isApproved = state.isAdmin || state.approvedChatPeers.has(state.activeChatTargetId);
      const isPending = state.pendingOutgoingChatPeers.has(state.activeChatTargetId);

      if (titleEl) titleEl.textContent = peerName;
      if (subEl) {
        subEl.textContent = isApproved
          ? `${getDeviceTypeLabel(peer || {})} · Approved for this session`
          : `${getDeviceTypeLabel(peer || {})} · Request approval to chat`;
      }
      if (gateEl) gateEl.classList.toggle('hidden', isApproved);
      if (listEl) listEl.classList.toggle('hidden', !isApproved);
      if (composerEl) composerEl.classList.toggle('hidden', !isApproved);
      if (helpBtn) helpBtn.classList.toggle('hidden', !isApproved);
      if (reqBtn) {
        reqBtn.disabled = isPending;
        reqBtn.textContent = isPending ? 'Waiting for Acceptance...' : 'Send Chat & Help Request';
      }
      const gateTitle = $('wa-gate-title');
      if (gateTitle) gateTitle.textContent = `Request Permission to Chat with ${peerName}`;
    }

    renderWaContacts();
    renderMessages();
  }

  async function loadMessages() {
    const res = await fetch(`/api/messages?deviceId=${encodeURIComponent(state.myDeviceId)}`);
    const data = await res.json();
    state.messages = data.messages || [];
    renderMessages();
  }

  function renderMessages() {
    const list = $('messages-list');
    if (!list) return;
    const activeId = state.activeChatTargetId || 'ALL';
    const filtered = state.messages.filter((m) => {
      const t = m.targetDeviceId || 'ALL';
      if (activeId === 'ALL') return t === 'ALL';
      return (
        (m.senderDeviceId === state.myDeviceId && t === activeId) ||
        (m.senderDeviceId === activeId && t === state.myDeviceId)
      );
    });

    if (!filtered.length) {
      list.innerHTML = '<p class="empty-state">No messages in this chat yet. Say hello or paste a snippet below.</p>';
      return;
    }

    const ordered = [...filtered].reverse();
    list.innerHTML = '';
    for (const m of ordered) {
      const isMe = m.senderDeviceId && m.senderDeviceId === state.myDeviceId;
      const row = document.createElement('div');
      row.className = `wa-bubble-row ${isMe ? 'me' : 'other'}`;

      const bubble = document.createElement('div');
      bubble.className = 'wa-bubble';

      if (!isMe) {
        const senderEl = document.createElement('div');
        senderEl.className = 'wa-bubble-sender';
        senderEl.textContent = m.senderName;
        bubble.appendChild(senderEl);
      }

      const body = document.createElement('pre');
      body.className = 'wa-bubble-text';
      body.textContent = m.text;
      bubble.appendChild(body);

      const foot = document.createElement('div');
      foot.className = 'wa-bubble-foot';

      const timeEl = document.createElement('span');
      timeEl.textContent = formatTime(m.createdAt);
      foot.appendChild(timeEl);

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'wa-mini-btn';
      copyBtn.textContent = 'Copy';
      copyBtn.onclick = async () => {
        const ok = await copyToClipboard(m.text);
        toast(ok ? 'Copied to clipboard!' : 'Copy failed — select text manually');
      };
      foot.appendChild(copyBtn);

      const canDelete = state.isAdmin || isMe;
      if (canDelete) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'wa-mini-btn';
        delBtn.textContent = 'Delete';
        delBtn.title = 'Delete for everyone';
        delBtn.onclick = async () => {
          const res = await fetch(
            `/api/messages/${encodeURIComponent(m.id)}?deviceId=${encodeURIComponent(state.myDeviceId)}`,
            { method: 'DELETE' }
          );
          if (!res.ok) toast('Only sender or Admin can delete for everyone');
        };
        foot.appendChild(delBtn);
      } else {
        const hideBtn = document.createElement('button');
        hideBtn.type = 'button';
        hideBtn.className = 'wa-mini-btn';
        hideBtn.textContent = 'Delete for Me';
        hideBtn.onclick = async () => {
          const res = await fetch(`/api/messages/${encodeURIComponent(m.id)}/hide`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: state.myDeviceId }),
          });
          if (res.ok) {
            state.messages = state.messages.filter((item) => item.id !== m.id);
            renderMessages();
            toast('Message removed from your screen');
          }
        };
        foot.appendChild(hideBtn);
      }

      bubble.appendChild(foot);
      row.appendChild(bubble);
      list.appendChild(row);
    }
    list.scrollTop = list.scrollHeight;
  }

  async function sendTextMessage() {
    const input = $('text-share-input');
    const text = input.value.trim();
    if (!text) return toast('Enter or paste some text first');

    const targetId = state.activeChatTargetId || 'ALL';
    const targetObj = state.connectedClients.find((c) => c.deviceId === targetId);
    const sender = $('sender-name-input').value.trim() || state.myDeviceName;

    const res = await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        senderName: sender,
        senderDeviceId: state.myDeviceId,
        targetDeviceId: targetId,
        targetDeviceName: targetId === 'ALL' ? 'All Devices' : (targetObj?.name || 'Selected Device'),
      }),
    });

    if (res.ok) {
      input.value = '';
    } else {
      const err = await res.json().catch(() => ({}));
      toast(err.error || 'Failed to send message');
    }
  }

  $('btn-send-chat-request')?.addEventListener('click', () => {
    const targetId = state.activeChatTargetId;
    if (!targetId || targetId === 'ALL') return;
    socket?.emit('chat:request', { targetDeviceId: targetId }, (ack) => {
      if (!ack?.ok) return toast(ack?.error || 'Could not send request');
      if (ack.approved) {
        state.approvedChatPeers.add(targetId);
      } else {
        state.pendingOutgoingChatPeers.add(targetId);
        toast('Chat & Help request sent! Waiting for acceptance.');
      }
      selectWaChat(targetId);
    });
  });

  $('btn-accept-chat-req')?.addEventListener('click', () => {
    const req = state.pendingIncomingChatReq;
    if (!req) return;
    socket?.emit('chat:respond', { fromDeviceId: req.fromDeviceId, accept: true });
    state.approvedChatPeers.add(req.fromDeviceId);
    state.pendingIncomingChatReq = null;
    $('chat-request-banner')?.classList.add('hidden');
    toast(`Accepted chat & help session with ${req.fromName}`);
    selectWaChat(req.fromDeviceId);
  });

  $('btn-decline-chat-req')?.addEventListener('click', () => {
    const req = state.pendingIncomingChatReq;
    if (!req) return;
    socket?.emit('chat:respond', { fromDeviceId: req.fromDeviceId, accept: false });
    state.pendingIncomingChatReq = null;
    $('chat-request-banner')?.classList.add('hidden');
    toast(`Declined chat request from ${req.fromName}`);
  });

  $('btn-wa-help-share')?.addEventListener('click', () => {
    if (state.activeChatTargetId && state.activeChatTargetId !== 'ALL') {
      startScreenShare(state.activeChatTargetId);
    }
  });

  $('btn-send-text')?.addEventListener('click', sendTextMessage);
  $('text-share-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendTextMessage();
    }
  });
  $('btn-paste-clipboard')?.addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        $('text-share-input').value = txt;
        toast('Pasted from clipboard');
      } else {
        toast('Clipboard is empty');
      }
    } catch {
      toast('Browser blocked clipboard read — paste with Ctrl+V / Cmd+V');
    }
  });

  // =========================================================
  // PWA DESKTOP / MOBILE INSTALL
  // =========================================================
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
  });

  $('btn-install-app')?.addEventListener('click', async () => {
    if (state.deferredInstallPrompt) {
      state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      if (choice.outcome === 'accepted') toast('LabSync LAN installed!');
    } else {
      openModal('modal-install');
    }
  });

  async function init() {
    await Promise.all([loadServerInfo(), loadAuthStatus(), loadFiles(), loadMessages()]);
    connectSocket();
    checkAdminHash();
  }

  init();
})();
