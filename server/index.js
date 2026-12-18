require('dotenv').config();

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const helmet = require('helmet');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const {
  ROOT_DIR,
  CERTS_DIR,
  DATA_DIR,
  ensureDir,
  getPrimaryLanIP,
  getLocalIPv4Addresses,
  readJsonSafe,
  writeJsonSafe,
} = require('./utils');
const {
  ensureSecrets,
  getAgentSecret,
  rotateAgentSecret,
  isAdminConfigured,
  setAdminPassword,
  verifyAdminCredentials,
  resetAdminPasswordWithRecovery,
  createSessionToken,
  getAdminFromRequest,
  requireAdmin,
  checkRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  setSessionCookie,
  clearSessionCookie,
} = require('./auth');
const { createFilesRouter, clearSessionFiles } = require('./files');
const { createMessagesRouter } = require('./messages');
const { setupSockets } = require('./sockets');
const { createZipBuffer } = require('./zip');
const { checkExistingLanServer, startDiscoveryBeacon } = require('./discovery');
const { ensureHttpsCerts } = require('./selfcert');

ensureDir(DATA_DIR);
ensureSecrets();

const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
const settings = Object.assign(
  {
    instituteName: 'LabSync LAN',
    creatorName: 'Manas Shukla',
    allowStudentUploads: true,
    allowStudentScreenShare: true,
  },
  readJsonSafe(SETTINGS_PATH, {})
);

function saveSettings() {
  writeJsonSafe(SETTINGS_PATH, settings);
}

const PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const HOST = process.env.HOST || '0.0.0.0';

let keyPath = path.join(CERTS_DIR, 'key.pem');
let certPath = path.join(CERTS_DIR, 'cert.pem');
if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
  try {
    const autoCerts = ensureHttpsCerts(path.join(DATA_DIR, 'certs'));
    keyPath = autoCerts.keyPath;
    certPath = autoCerts.certPath;
  } catch (err) {
    console.warn('Could not auto-generate HTTPS certs:', err.message);
  }
}
const hasCerts = fs.existsSync(keyPath) && fs.existsSync(certPath);

const app = express();

// Security headers (disable upgradeInsecureRequests so plain HTTP LAN works cleanly on mobile)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        frameSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        upgradeInsecureRequests: null,
      },
    },
    hsts: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
  })
);
app.use(express.json({ limit: '2mb' }));

// Primary HTTP server (zero "Not Secure" blocks on Android/iOS/PC over LAN)
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 10 * 1024 * 1024,
  cors: { origin: false },
});

// Optional companion HTTPS server (for LAN browser-to-browser WebRTC screen share)
let httpsServer = null;
if (hasCerts) {
  try {
    httpsServer = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      app
    );
    io.attach(httpsServer);
  } catch (err) {
    console.warn('Could not start companion HTTPS server:', err.message);
    httpsServer = null;
  }
}

const socketStats = setupSockets(io, settings);

// =========================================================
// API ROUTES
// =========================================================

// Public server info & QR code (uses plain HTTP LAN URL so mobile opens instantly)
app.get('/api/info', async (_req, res) => {
  const lanIp = getPrimaryLanIP();
  const httpUrl = `http://${lanIp}:${PORT}`;
  const httpsUrl = httpsServer ? `https://${lanIp}:${HTTPS_PORT}` : null;
  let qrDataUrl = null;
  try {
    qrDataUrl = await QRCode.toDataURL(httpUrl, { margin: 1, width: 220 });
  } catch {
    qrDataUrl = null;
  }

  res.json({
    instituteName: settings.instituteName,
    creatorName: settings.creatorName || 'Manas Shukla',
    serverHostname: os.hostname(),
    protocol: 'http',
    port: PORT,
    httpsPort: httpsServer ? HTTPS_PORT : null,
    lanIp,
    url: httpUrl,
    httpsUrl,
    allIps: getLocalIPv4Addresses(),
    httpsEnabled: Boolean(httpsServer),
    qrDataUrl,
    allowStudentUploads: settings.allowStudentUploads,
    allowStudentScreenShare: settings.allowStudentScreenShare,
    stats: socketStats.getStats(),
  });
});

// Auth status
app.get('/api/auth/status', (req, res) => {
  const admin = getAdminFromRequest(req);
  res.json({
    configured: isAdminConfigured(),
    authenticated: Boolean(admin),
    username: admin ? admin.sub : null,
  });
});

// First-run Admin Setup
app.post('/api/auth/setup', (req, res) => {
  if (isAdminConfigured()) {
    return res.status(403).json({ error: 'Admin is already configured. Please log in.' });
  }
  const { username, password } = req.body || {};
  if (!password || String(password).length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
  }
  const created = setAdminPassword(username || 'admin', String(password));
  const token = createSessionToken(created.username);
  setSessionCookie(res, token, Boolean(req.secure));
  return res.status(201).json({
    ok: true,
    username: created.username,
    recoveryKey: created.recoveryKey,
  });
});

// Teacher-Only Password Reset (requires BOTH Master Recovery Key + Institute Lab Key, rate-limited)
app.post('/api/auth/reset-password', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const limit = checkRateLimit(ip);
  if (!limit.allowed) {
    return res.status(429).json({
      error: `Too many reset attempts. Try again in ${limit.retryAfterSec}s.`,
    });
  }
  const { recoveryKey, labKey, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters long.' });
  }
  const result = resetAdminPasswordWithRecovery(recoveryKey, labKey, String(newPassword));
  if (!result.ok) {
    recordFailedLogin(ip);
    return res.status(401).json({ error: result.error });
  }
  clearFailedLogins(ip);
  const token = createSessionToken(result.username);
  setSessionCookie(res, token, Boolean(req.secure));
  return res.json({
    ok: true,
    username: result.username,
    recoveryKey: result.recoveryKey,
  });
});

// Admin Login (rate-limited)
app.post('/api/auth/login', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const limit = checkRateLimit(ip);
  if (!limit.allowed) {
    return res.status(429).json({
      error: `Too many login attempts. Try again in ${limit.retryAfterSec}s.`,
    });
  }

  const { username, password } = req.body || {};
  if (!verifyAdminCredentials(username, password)) {
    recordFailedLogin(ip);
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  clearFailedLogins(ip);
  const token = createSessionToken(String(username).trim());
  setSessionCookie(res, token, Boolean(req.secure));
  return res.json({ ok: true, username: String(username).trim() });
});

// Admin Logout
app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Admin Settings & Agent Secret Key
app.get('/api/admin/config', requireAdmin, (_req, res) => {
  res.json({
    agentSecret: getAgentSecret(),
    settings,
  });
});

app.post('/api/admin/rotate-agent-secret', requireAdmin, (_req, res) => {
  const newSecret = rotateAgentSecret();
  res.json({ agentSecret: newSecret });
});

app.patch('/api/admin/settings', requireAdmin, (req, res) => {
  const { instituteName, creatorName, allowStudentUploads, allowStudentScreenShare } = req.body || {};
  if (typeof instituteName === 'string' && instituteName.trim()) {
    settings.instituteName = instituteName.trim().slice(0, 60);
  }
  if (typeof creatorName === 'string' && creatorName.trim()) {
    settings.creatorName = creatorName.trim().slice(0, 60);
  }
  if (typeof allowStudentUploads === 'boolean') {
    settings.allowStudentUploads = allowStudentUploads;
  }
  if (typeof allowStudentScreenShare === 'boolean') {
    settings.allowStudentScreenShare = allowStudentScreenShare;
  }
  saveSettings();
  io.emit('settings:updated', settings);
  res.json({ settings });
});

// Download pre-configured Lab PC Agent bundle (.zip) — Admin only
app.get('/api/admin/download-agent', requireAdmin, (_req, res) => {
  const agentDir = path.join(ROOT_DIR, 'agent');
  const lanIp = getPrimaryLanIP();
  const serverUrl = `http://${lanIp}:${PORT}`;

  const preconfiguredConfig = JSON.stringify(
    {
      server_url: 'auto',
      fallback_server_url: serverUrl,
      agent_secret: getAgentSecret(),
      pc_name: '',
      verify_ssl: false,
      emergency_unlock_pin: '246810',
      thumbnail_interval_sec: 4,
    },
    null,
    2
  );

  const fileNames = [
    'lab_agent.py',
    'requirements.txt',
    'Install-LabSync-Windows10.bat',
    'Uninstall-LabSync-Windows10.bat',
    'build-windows-exe.bat',
    'setup-windows.bat',
    'setup-macos.sh',
    'README.md',
  ];

  const entries = [];
  for (const name of fileNames) {
    const full = path.join(agentDir, name);
    if (fs.existsSync(full)) {
      entries.push({ name: `LabSync-Agent/${name}`, data: fs.readFileSync(full) });
    }
  }
  entries.push({ name: 'LabSync-Agent/config.json', data: preconfiguredConfig });

  const zipBuf = createZipBuffer(entries);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="LabSync-Agent.zip"');
  return res.send(zipBuf);
});

// Localhost-only graceful server shutdown (used by LabSync Server Launcher 'Stop Server' button)
app.post('/api/server/shutdown', (req, res) => {
  const remote = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (remote !== '127.0.0.1' && remote !== '::1') {
    return res.status(403).json({ error: 'Shutdown allowed only from the server PC itself.' });
  }
  res.json({ ok: true });
  setTimeout(() => cleanupAndExit(), 150);
});

// File Sharing & Text/Clipboard Routes
app.use('/api/files', createFilesRouter(io, settings, socketStats));
app.use('/api/messages', createMessagesRouter(io, socketStats));

// Static Frontend
app.use(express.static(path.join(__dirname, '..', 'public')));

// Fallback error handler
app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'File exceeds maximum upload size limit.' });
  }
  console.error('Server error:', err);
  return res.status(500).json({ error: 'Internal server error.' });
});

async function startServer() {
  if (process.env.ALLOW_MULTIPLE_SERVERS !== '1') {
    const existing = await checkExistingLanServer(1500);
    if (existing) {
      console.log('\n================================================');
      console.log('  LabSync LAN — Another Active Server Detected!');
      console.log('================================================');
      console.log(`  Active Server PC : ${existing.hostname}`);
      console.log(`  Active Server URL: http://${existing.host}:${existing.port}`);
      console.log('  Skipping duplicate server startup on this PC.');
      console.log('================================================\n');
      process.exit(0);
    }
  }

  httpServer.listen(PORT, HOST, () => {
    const lanIp = getPrimaryLanIP();
    console.log('\n================================================');
    console.log('  LabSync LAN Server Running');
    console.log('================================================');
    console.log(`  Server PC   : ${os.hostname()}`);
    console.log(`  Local URL   : http://localhost:${PORT}`);
    console.log(`  Mobile/LAN  : http://${lanIp}:${PORT}  (Scan QR — No SSL warning!)`);
    if (httpsServer) {
      httpsServer.listen(HTTPS_PORT, HOST, () => {
        console.log(`  HTTPS (WebRTC Screen Share): https://${lanIp}:${HTTPS_PORT}`);
      });
    }
    startDiscoveryBeacon({
      httpPort: PORT,
      httpsPort: httpsServer ? HTTPS_PORT : null,
    });
    if (!isAdminConfigured()) {
      console.log('  [*] First-run mode: Open /#admin (or press Ctrl/Cmd+Shift+A) to set Admin password.');
    }
    console.log('================================================\n');
  });
}

let shuttingDown = false;
function cleanupAndExit() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    if (socketStats && typeof socketStats.resetAllAgentsToNormal === 'function') {
      socketStats.resetAllAgentsToNormal();
    }
  } catch (err) {
    console.warn('Could not notify agents to reset:', err.message);
  }
  clearSessionFiles();
  setTimeout(() => process.exit(0), 250);
}

process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);

startServer();
