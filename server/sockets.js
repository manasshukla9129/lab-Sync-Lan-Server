const {
  COOKIE_NAME,
  parseCookies,
  verifySessionToken,
  verifyAgentSecret,
} = require('./auth');

function setupSockets(io, settingsRef) {
  // Connected browser clients: socketId -> { id, name, deviceType, isAdmin, ip }
  const browserClients = new Map();

  // Active WebRTC screen broadcasters: socketId -> { socketId, broadcasterName, isAdmin, startedAt }
  const activeBroadcasters = new Map();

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
    });
  }

  // =========================================================
  // 1. BROWSER CLIENTS (Students, Mobile, Desktop & Admin)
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

    // ----- WebRTC Screen Share Signaling (1-to-Many Broadcast) -----
    socket.on('screen:start_broadcast', ({ label } = {}, cb) => {
      const existing = browserClients.get(socket.id);
      if (!existing) return;
      if (!existing.isAdmin && !settingsRef.allowStudentScreenShare) {
        if (cb) cb({ ok: false, error: 'Only Admin is allowed to share screen right now.' });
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

    // ----- Admin-Only Lab PC Control Commands -----
    socket.on('lab:request_stream', ({ agentId } = {}) => {
      if (!isAdmin) return;
      const agent = labAgents.get(agentId);
      if (!agent) return;

      // Stop any previous stream this admin was watching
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

  return {
    getStats: () => ({
      browserCount: browserClients.size,
      agentCount: labAgents.size,
      broadcasterCount: activeBroadcasters.size,
    }),
  };
}

module.exports = { setupSockets };
