const crypto = require('crypto');
const {
  COOKIE_NAME,
  parseCookies,
  verifySessionToken,
  verifyAgentSecret,
} = require('./auth');

function generateTvPin() {
  return String(crypto.randomInt(100000, 1000000));
}

function setupSockets(io, settingsRef) {
  // Connected browser clients: socketId -> { id, name, deviceType, isAdmin, ip }
  const browserClients = new Map();

  // Active WebRTC screen broadcasters: socketId -> { socketId, broadcasterName, isAdmin, startedAt }
  const activeBroadcasters = new Map();

  // Connected Smart TV / Projector displays: tvSocketId -> { tvId, name, pin, ip, busyBySocketId, busyByName, pendingRequest }
  const tvDisplays = new Map();

  // Session-only approved 1-to-1 chat & help pairs: Set of 'idA|idB' (sorted)
  const approvedChatPairs = new Set();
  const pendingChatRequests = new Map();

  function makePairKey(a, b) {
    return [String(a || '').trim(), String(b || '').trim()].sort().join('|');
  }

  function isChatApproved(a, b) {
    if (!a || !b || a === b) return true;
    return approvedChatPairs.has(makePairKey(a, b));
  }

  function getApprovedPeersFor(deviceId) {
    const peers = [];
    for (const key of approvedChatPairs) {
      const [a, b] = key.split('|');
      if (a === deviceId) peers.push(b);
      else if (b === deviceId) peers.push(a);
    }
    return peers;
  }

  // Connected Lab PC Agents: agentId -> { agentId, socketId, hostname, os, ip, resolution, locked, appPolicy, lastThumbnail, connectedAt, violations }
  const labAgents = new Map();

  // Active remote-control sessions: adminSocketId -> agentId
  const activeRemoteSessions = new Map();

  function getPublicAgentsList() {
    return Array.from(labAgents.values()).map((a) => ({
      agentId: a.agentId,
      hostname: a.hostname,
      os: a.os,
      ip: a.ip,
      resolution: a.resolution,
      locked: a.locked,
      appPolicy: a.appPolicy,
      lastThumbnail: a.lastThumbnail,
      connectedAt: a.connectedAt,
      recentViolations: a.violations.slice(0, 5),
    }));
  }

  function getPublicTvsList() {
    return Array.from(tvDisplays.values()).map((tv) => ({
      tvId: tv.tvId,
      name: tv.name,
      ip: tv.ip,
      busy: Boolean(tv.busyBySocketId),
      busyByName: tv.busyByName || null,
      busyBySocketId: tv.busyBySocketId || null,
      hasPendingRequest: Boolean(tv.pendingRequest),
    }));
  }

  function broadcastTvsState() {
    io.emit('tv:list', getPublicTvsList());
  }

  function releaseTvSession(tv, reason = 'ended') {
    if (!tv) return;
    const prevPresenter = tv.busyBySocketId;
    tv.busyBySocketId = null;
    tv.busyByName = null;
    tv.pendingRequest = null;
    tv.pin = generateTvPin();
    io.to(tv.tvId).emit('tv:cast_ended', { pin: tv.pin, reason });
    if (prevPresenter) {
      io.to(prevPresenter).emit('tv:cast_stopped', { tvId: tv.tvId, reason });
    }
    broadcastTvsState();
  }

  function cleanIp(raw) {
    return String(raw || '').replace(/^::ffff:/, '') || 'LAN';
  }

  function broadcastAdminLabState() {
    io.to('admins').emit('lab:agents_list', getPublicAgentsList());
    broadcastClientsState();
  }

  function broadcastClientsState() {
    const browsers = Array.from(browserClients.values());
    const agents = Array.from(labAgents.values()).map((a) => ({
      id: a.socketId,
      deviceId: a.agentId,
      name: a.hostname,
      deviceType: 'lab-pc',
      os: a.os,
      isAdmin: false,
      isLabAgent: true,
      ip: cleanIp(a.ip),
    }));

    // Deduplicate browser tabs sharing the same persistent deviceId
    const seen = new Map();
    for (const c of browsers) {
      seen.set(c.deviceId, c);
    }
    const uniqueBrowsers = Array.from(seen.values());
    const allDevices = [...uniqueBrowsers, ...agents];

    io.emit('network:clients', {
      count: allDevices.length,
      clients: allDevices,
      broadcasters: Array.from(activeBroadcasters.values()),
      tvs: getPublicTvsList(),
    });
  }

  // =========================================================
  // 1. BROWSER CLIENTS (Students, Mobile, Desktop, TV & Admin)
  // =========================================================
  io.on('connection', (socket) => {
    const cookies = parseCookies(socket.handshake.headers.cookie);
    const adminSession = verifySessionToken(cookies[COOKIE_NAME]);
    const isAdmin = Boolean(adminSession);

    const clientInfo = {
      id: socket.id,
      deviceId: socket.id,
      name: isAdmin ? `${adminSession.sub} (Admin)` : 'LAN Device',
      deviceType: 'desktop',
      isAdmin,
      isLabAgent: false,
      ip: cleanIp(socket.handshake.address),
    };

    browserClients.set(socket.id, clientInfo);
    if (isAdmin) {
      socket.join('admins');
      socket.emit('lab:agents_list', getPublicAgentsList());
    }

    broadcastClientsState();

    socket.on('client:register', ({ deviceId, name, deviceType } = {}) => {
      const existing = browserClients.get(socket.id);
      if (!existing) return;
      if (deviceId && typeof deviceId === 'string') {
        const cleanId = deviceId.trim().slice(0, 64);
        if (cleanId) {
          if (existing.deviceId) socket.leave(`device:${existing.deviceId}`);
          existing.deviceId = cleanId;
          socket.join(`device:${cleanId}`);
          socket.emit('chat:approved_peers', getApprovedPeersFor(cleanId));
        }
      }
      if (name && typeof name === 'string') {
        existing.name = name.trim().slice(0, 40) || existing.name;
      }
      if (deviceType && typeof deviceType === 'string') {
        existing.deviceType = deviceType.trim().slice(0, 20);
      }
      broadcastClientsState();
    });

    // ----- Session-Only 1-to-1 Chat & Help Approval Flow -----
    socket.on('chat:request', ({ targetDeviceId } = {}, cb) => {
      const existing = browserClients.get(socket.id);
      if (!existing || !targetDeviceId) {
        if (cb) cb({ ok: false, error: 'Invalid device.' });
        return;
      }
      const fromId = existing.deviceId;
      const toId = String(targetDeviceId).trim().slice(0, 64);
      if (fromId === toId) {
        if (cb) cb({ ok: false, error: 'Cannot request yourself.' });
        return;
      }
      if (existing.isAdmin || isChatApproved(fromId, toId)) {
        if (cb) cb({ ok: true, approved: true });
        return;
      }
      const key = makePairKey(fromId, toId);
      const reqObj = {
        requestId: crypto.randomUUID(),
        fromDeviceId: fromId,
        fromName: existing.name,
        toDeviceId: toId,
      };
      pendingChatRequests.set(key, reqObj);
      io.to(`device:${toId}`).emit('chat:request_received', reqObj);
      if (cb) cb({ ok: true, pending: true });
    });

    socket.on('chat:respond', ({ fromDeviceId, accept } = {}) => {
      const existing = browserClients.get(socket.id);
      if (!existing || !fromDeviceId) return;
      const toId = existing.deviceId;
      const fromId = String(fromDeviceId).trim().slice(0, 64);
      const key = makePairKey(fromId, toId);
      pendingChatRequests.delete(key);
      if (accept) {
        approvedChatPairs.add(key);
        io.to(`device:${fromId}`).emit('chat:approved_peers', getApprovedPeersFor(fromId));
        io.to(`device:${toId}`).emit('chat:approved_peers', getApprovedPeersFor(toId));
        io.to(`device:${fromId}`).emit('chat:request_accepted', { peerDeviceId: toId, peerName: existing.name });
      } else {
        io.to(`device:${fromId}`).emit('chat:request_declined', { peerDeviceId: toId, peerName: existing.name });
      }
    });

    // ----- WebRTC Screen Share Signaling (1-to-Many Broadcast or Approved 1-to-1 Help) -----
    socket.on('screen:start_broadcast', ({ label, helpTargetDeviceId } = {}, cb) => {
      const existing = browserClients.get(socket.id);
      if (!existing) return;
      const isApprovedHelp = Boolean(
        helpTargetDeviceId && isChatApproved(existing.deviceId, helpTargetDeviceId)
      );
      if (!existing.isAdmin && !settingsRef.allowStudentScreenShare && !isApprovedHelp) {
        if (cb) cb({ ok: false, error: 'Only Admin or approved chat partners can share screen.' });
        return;
      }

      const info = {
        socketId: socket.id,
        broadcasterName: label || existing.name,
        isAdmin: existing.isAdmin,
        startedAt: new Date().toISOString(),
      };
      activeBroadcasters.set(socket.id, info);
      io.emit('screen:broadcasters', Array.from(activeBroadcasters.values()));
      if (cb) cb({ ok: true });
    });

    socket.on('screen:stop_broadcast', () => {
      if (activeBroadcasters.delete(socket.id)) {
        io.emit('screen:broadcast_ended', { broadcasterId: socket.id });
        io.emit('screen:broadcasters', Array.from(activeBroadcasters.values()));
      }
    });

    socket.on('screen:watch', ({ broadcasterId } = {}) => {
      if (!activeBroadcasters.has(broadcasterId)) return;
      io.to(broadcasterId).emit('screen:watcher_joined', { watcherId: socket.id });
    });

    socket.on('screen:offer', ({ targetId, sdp } = {}) => {
      if (!targetId || !sdp) return;
      io.to(targetId).emit('screen:offer', { broadcasterId: socket.id, sdp });
    });

    socket.on('screen:answer', ({ broadcasterId, sdp } = {}) => {
      if (!broadcasterId || !sdp) return;
      io.to(broadcasterId).emit('screen:answer', { watcherId: socket.id, sdp });
    });

    socket.on('screen:ice_candidate', ({ targetId, candidate } = {}) => {
      if (!targetId || !candidate) return;
      io.to(targetId).emit('screen:ice_candidate', { fromId: socket.id, candidate });
    });

    // ----- Smart TV / Projector Display Casting (PIN + Permission + Single Presenter Lock) -----
    socket.on('tv:register', ({ name } = {}, cb) => {
      browserClients.delete(socket.id);
      const tvRecord = {
        tvId: socket.id,
        name: String(name || 'Classroom TV').trim().slice(0, 40) || 'Classroom TV',
        pin: generateTvPin(),
        ip: cleanIp(socket.handshake.address),
        busyBySocketId: null,
        busyByName: null,
        pendingRequest: null,
      };
      tvDisplays.set(socket.id, tvRecord);
      broadcastClientsState();
      broadcastTvsState();
      if (cb) cb({ ok: true, tvId: tvRecord.tvId, name: tvRecord.name, pin: tvRecord.pin });
    });

    socket.on('tv:rename', ({ name } = {}) => {
      const tv = tvDisplays.get(socket.id);
      if (!tv || !name) return;
      tv.name = String(name).trim().slice(0, 40) || tv.name;
      broadcastTvsState();
    });

    socket.on('tv:request_cast', ({ tvId, pin, senderName } = {}, cb) => {
      const tv = tvDisplays.get(tvId);
      if (!tv) {
        if (cb) cb({ ok: false, error: 'TV is no longer online.' });
        return;
      }
      if (tv.busyBySocketId) {
        if (cb) {
          cb({
            ok: false,
            error: `TV is already in use by ${tv.busyByName}. Only one presenter can cast at a time.`,
          });
        }
        return;
      }
      if (tv.pendingRequest && tv.pendingRequest.requesterSocketId !== socket.id) {
        if (cb) cb({ ok: false, error: 'Another cast request is currently awaiting approval on this TV.' });
        return;
      }

      const client = browserClients.get(socket.id);
      const requesterName = String(senderName || client?.name || 'LAN Device').trim().slice(0, 40);

      // Admin (Teacher) can cast directly when TV is free
      if (isAdmin) {
        tv.busyBySocketId = socket.id;
        tv.busyByName = requesterName;
        tv.pendingRequest = null;
        io.to(tv.tvId).emit('tv:cast_starting', { presenterId: socket.id, presenterName: requesterName });
        broadcastTvsState();
        if (cb) cb({ ok: true, approved: true, tvId: tv.tvId, tvName: tv.name });
        return;
      }

      // Students must enter the 6-digit PIN visible on the TV screen AND get approval
      if (String(pin || '').replace(/\s+/g, '') !== tv.pin) {
        if (cb) cb({ ok: false, error: 'Incorrect 6-digit TV PIN. Check the PIN shown on the TV screen.' });
        return;
      }

      const requestId = crypto.randomUUID();
      tv.pendingRequest = { requestId, requesterSocketId: socket.id, requesterName };
      const reqPayload = {
        tvId: tv.tvId,
        tvName: tv.name,
        requestId,
        requesterName,
      };
      io.to(tv.tvId).emit('tv:permission_request', reqPayload);
      io.to('admins').emit('tv:permission_request', reqPayload);
      broadcastTvsState();
      if (cb) cb({ ok: true, approved: false, waiting: true, requestId });
    });

    socket.on('tv:respond_permission', ({ tvId, requestId, allow } = {}) => {
      const tv = tvDisplays.get(tvId);
      if (!tv || !tv.pendingRequest || tv.pendingRequest.requestId !== requestId) return;
      if (socket.id !== tv.tvId && !isAdmin) return;

      const pending = tv.pendingRequest;
      tv.pendingRequest = null;

      io.to(tv.tvId).emit('tv:permission_resolved', { requestId });
      io.to('admins').emit('tv:permission_resolved', { requestId });

      if (!allow) {
        io.to(pending.requesterSocketId).emit('tv:cast_denied', { tvId: tv.tvId, tvName: tv.name });
        broadcastTvsState();
        return;
      }

      tv.busyBySocketId = pending.requesterSocketId;
      tv.busyByName = pending.requesterName;
      io.to(tv.tvId).emit('tv:cast_starting', {
        presenterId: pending.requesterSocketId,
        presenterName: pending.requesterName,
      });
      io.to(pending.requesterSocketId).emit('tv:cast_approved', {
        tvId: tv.tvId,
        tvName: tv.name,
      });
      broadcastTvsState();
    });

    socket.on('tv:stop_cast', ({ tvId } = {}) => {
      const tv = tvDisplays.get(tvId || socket.id);
      if (!tv) return;
      if (socket.id !== tv.tvId && socket.id !== tv.busyBySocketId && !isAdmin) return;
      releaseTvSession(tv, isAdmin && socket.id !== tv.busyBySocketId ? 'stopped_by_admin' : 'stopped');
    });

    socket.on('tv:offer', ({ tvId, sdp } = {}) => {
      const tv = tvDisplays.get(tvId);
      if (!tv || tv.busyBySocketId !== socket.id || !sdp) return;
      io.to(tv.tvId).emit('tv:offer', { presenterId: socket.id, sdp });
    });

    socket.on('tv:answer', ({ presenterId, sdp } = {}) => {
      const tv = tvDisplays.get(socket.id);
      if (!tv || tv.busyBySocketId !== presenterId || !sdp) return;
      io.to(presenterId).emit('tv:answer', { tvId: socket.id, sdp });
    });

    socket.on('tv:ice_candidate', ({ targetId, candidate } = {}) => {
      if (!targetId || !candidate) return;
      io.to(targetId).emit('tv:ice_candidate', { fromId: socket.id, candidate });
    });

    // ----- Admin-Only Lab PC Control Commands -----
    socket.on('lab:request_stream', ({ agentId } = {}) => {
      if (!isAdmin) return;
      const agent = labAgents.get(agentId);
      if (!agent) return;

      const prevAgentId = activeRemoteSessions.get(socket.id);
      if (prevAgentId && prevAgentId !== agentId) {
        const prev = labAgents.get(prevAgentId);
        if (prev) io.of('/agent').to(prev.socketId).emit('cmd:stop_stream');
      }

      activeRemoteSessions.set(socket.id, agentId);
      io.of('/agent').to(agent.socketId).emit('cmd:start_stream', { fps: 12, quality: 65 });
    });

    socket.on('lab:stop_stream', ({ agentId } = {}) => {
      if (!isAdmin) return;
      const targetId = agentId || activeRemoteSessions.get(socket.id);
      activeRemoteSessions.delete(socket.id);
      if (!targetId) return;
      const stillWatched = Array.from(activeRemoteSessions.values()).includes(targetId);
      if (!stillWatched) {
        const agent = labAgents.get(targetId);
        if (agent) io.of('/agent').to(agent.socketId).emit('cmd:stop_stream');
      }
    });

    socket.on('lab:input', ({ agentId, event } = {}) => {
      if (!isAdmin || !agentId || !event) return;
      const agent = labAgents.get(agentId);
      if (!agent) return;
      io.of('/agent').to(agent.socketId).emit('cmd:input', event);
    });

    socket.on('lab:lock', ({ agentId, locked, message } = {}) => {
      if (!isAdmin) return;
      const targets = agentId === 'ALL'
        ? Array.from(labAgents.values())
        : [labAgents.get(agentId)].filter(Boolean);

      for (const agent of targets) {
        agent.locked = Boolean(locked);
        io.of('/agent').to(agent.socketId).emit('cmd:lock', {
          locked: agent.locked,
          message: String(message || 'Screen Locked by Institute Admin').slice(0, 200),
        });
      }
      broadcastAdminLabState();
    });

    socket.on('lab:app_policy', ({ agentId, enabled, allowedApps } = {}) => {
      if (!isAdmin) return;
      const cleanApps = Array.isArray(allowedApps)
        ? allowedApps
            .map((a) => String(a || '').trim())
            .filter(Boolean)
            .slice(0, 60)
        : [];

      const policy = {
        enabled: Boolean(enabled),
        allowedApps: cleanApps,
        updatedAt: new Date().toISOString(),
      };

      const targets = agentId === 'ALL'
        ? Array.from(labAgents.values())
        : [labAgents.get(agentId)].filter(Boolean);

      for (const agent of targets) {
        agent.appPolicy = policy;
        io.of('/agent').to(agent.socketId).emit('cmd:app_policy', policy);
      }
      broadcastAdminLabState();
    });

    socket.on('disconnect', () => {
      browserClients.delete(socket.id);
      if (tvDisplays.has(socket.id)) {
        const tv = tvDisplays.get(socket.id);
        if (tv.busyBySocketId) {
          io.to(tv.busyBySocketId).emit('tv:cast_stopped', { tvId: tv.tvId, reason: 'tv_offline' });
        }
        tvDisplays.delete(socket.id);
        broadcastTvsState();
      }
      for (const tv of tvDisplays.values()) {
        if (tv.busyBySocketId === socket.id) {
          releaseTvSession(tv, 'presenter_disconnected');
        } else if (tv.pendingRequest && tv.pendingRequest.requesterSocketId === socket.id) {
          const reqId = tv.pendingRequest.requestId;
          tv.pendingRequest = null;
          io.to(tv.tvId).emit('tv:permission_resolved', { requestId: reqId });
          io.to('admins').emit('tv:permission_resolved', { requestId: reqId });
          broadcastTvsState();
        }
      }
      if (activeBroadcasters.delete(socket.id)) {
        io.emit('screen:broadcast_ended', { broadcasterId: socket.id });
        io.emit('screen:broadcasters', Array.from(activeBroadcasters.values()));
      }
      const watchedAgentId = activeRemoteSessions.get(socket.id);
      if (watchedAgentId) {
        activeRemoteSessions.delete(socket.id);
        const stillWatched = Array.from(activeRemoteSessions.values()).includes(watchedAgentId);
        if (!stillWatched) {
          const agent = labAgents.get(watchedAgentId);
          if (agent) io.of('/agent').to(agent.socketId).emit('cmd:stop_stream');
        }
      }
      broadcastClientsState();
    });
  });

  // =========================================================
  // 2. LAB PC AGENTS (/agent namespace — authenticated via AGENT_SECRET)
  // =========================================================
  const agentNs = io.of('/agent');

  agentNs.use((socket, next) => {
    const token = socket.handshake.auth?.secret || socket.handshake.headers['x-agent-secret'];
    if (!verifyAgentSecret(token)) {
      return next(new Error('Unauthorized agent secret'));
    }
    return next();
  });

  agentNs.on('connection', (socket) => {
    const meta = socket.handshake.auth || {};
    const agentId = String(meta.agentId || socket.id).slice(0, 64);

    const agentRecord = {
      agentId,
      socketId: socket.id,
      hostname: String(meta.hostname || 'Lab-PC').slice(0, 60),
      os: String(meta.os || 'Unknown OS').slice(0, 40),
      ip: meta.ip || socket.handshake.address,
      resolution: meta.resolution || { width: 1920, height: 1080 },
      locked: false,
      appPolicy: { enabled: false, allowedApps: [] },
      lastThumbnail: null,
      connectedAt: new Date().toISOString(),
      violations: [],
    };

    labAgents.set(agentId, agentRecord);
    broadcastAdminLabState();

    socket.on('agent:thumbnail', ({ image } = {}) => {
      if (!image || typeof image !== 'string') return;
      agentRecord.lastThumbnail = image;
      io.to('admins').emit('lab:thumbnail', { agentId, image });
    });

    socket.on('agent:frame', ({ image, width, height } = {}) => {
      if (!image || typeof image !== 'string') return;
      if (width && height) agentRecord.resolution = { width, height };
      io.to('admins').emit('lab:frame', { agentId, image, width, height });
    });

    socket.on('agent:status', ({ locked, appPolicy } = {}) => {
      if (typeof locked === 'boolean') agentRecord.locked = locked;
      if (appPolicy && typeof appPolicy === 'object') agentRecord.appPolicy = appPolicy;
      broadcastAdminLabState();
    });

    socket.on('agent:policy_violation', ({ appName, timestamp } = {}) => {
      const entry = {
        appName: String(appName || 'unknown').slice(0, 80),
        timestamp: timestamp || new Date().toISOString(),
      };
      agentRecord.violations.unshift(entry);
      agentRecord.violations = agentRecord.violations.slice(0, 20);
      io.to('admins').emit('lab:policy_violation', {
        agentId,
        hostname: agentRecord.hostname,
        ...entry,
      });
    });

    socket.on('disconnect', () => {
      const current = labAgents.get(agentId);
      if (current && current.socketId === socket.id) {
        labAgents.delete(agentId);
        broadcastAdminLabState();
      }
    });
  });

  function notifyAgents({ title, body, url, targetDeviceId }) {
    const payload = {
      title: String(title || 'LabSync LAN — Admin Notice').slice(0, 80),
      body: String(body || '').slice(0, 220),
      url: String(url || '').slice(0, 200),
    };
    if (targetDeviceId && targetDeviceId !== 'ALL') {
      const targetAgent = labAgents.get(targetDeviceId);
      if (targetAgent) {
        agentNs.to(targetAgent.socketId).emit('cmd:notify', payload);
      }
      return;
    }
    agentNs.emit('cmd:notify', payload);
  }

  return {
    isChatApproved,
    notifyAgents,
    getStats: () => ({
      browserCount: browserClients.size,
      agentCount: labAgents.size,
      broadcasterCount: activeBroadcasters.size,
      tvCount: tvDisplays.size,
    }),
  };
}

module.exports = { setupSockets };
