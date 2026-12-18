const crypto = require('crypto');
const path = require('path');
const { DATA_DIR, getSharedInstallConfigPath, readJsonSafe, writeJsonSafe } = require('./utils');

const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const COOKIE_NAME = 'labsync_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// In-memory brute-force rate limiter per IP
const loginAttempts = new Map();
const MAX_ATTEMPTS = 6;
const WINDOW_MS = 15 * 60 * 1000;

function loadAuthData() {
  return readJsonSafe(AUTH_FILE, {});
}

function saveAuthData(data) {
  writeJsonSafe(AUTH_FILE, data);
}

function getInstallerSharedSecret() {
  const cfgPath = getSharedInstallConfigPath();
  if (!cfgPath) return null;
  const cfg = readJsonSafe(cfgPath, null);
  if (cfg && typeof cfg.agent_secret === 'string' && cfg.agent_secret.trim()) {
    return cfg.agent_secret.trim();
  }
  return null;
}

function ensureSecrets() {
  const data = loadAuthData();
  let changed = false;

  if (!data.sessionSecret) {
    data.sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
    changed = true;
  }
  if (!data.agentSecret) {
    data.agentSecret =
      process.env.AGENT_SECRET ||
      getInstallerSharedSecret() ||
      crypto.randomBytes(24).toString('hex');
    changed = true;
  }
  if (changed) {
    saveAuthData(data);
  }
  return data;
}

function getSessionSecret() {
  return process.env.SESSION_SECRET || ensureSecrets().sessionSecret;
}

function getAgentSecret() {
  return process.env.AGENT_SECRET || ensureSecrets().agentSecret;
}

function isAdminConfigured() {
  const data = loadAuthData();
  return Boolean(data.admin && data.admin.passwordHash && data.admin.salt);
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function normalizeRecoveryKey(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function generateRecoveryKey() {
  const hex = crypto.randomBytes(8).toString('hex').toUpperCase();
  return `LABS-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function setAdminPassword(username, password) {
  const data = ensureSecrets();
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(password, salt);
  const recoveryKey = generateRecoveryKey();
  const recoverySalt = crypto.randomBytes(16).toString('hex');
  const recoveryHash = hashPassword(normalizeRecoveryKey(recoveryKey), recoverySalt);

  data.admin = {
    username: String(username || 'admin').trim() || 'admin',
    salt,
    passwordHash,
    recoverySalt,
    recoveryHash,
    updatedAt: new Date().toISOString(),
  };
  saveAuthData(data);
  return { ...data.admin, recoveryKey };
}

function verifyAdminCredentials(username, password) {
  const data = loadAuthData();
  if (!data.admin || !data.admin.passwordHash || !data.admin.salt) return false;
  if (String(username || '').trim().toLowerCase() !== data.admin.username.toLowerCase()) {
    return false;
  }
  const derived = Buffer.from(hashPassword(String(password || ''), data.admin.salt), 'hex');
  const stored = Buffer.from(data.admin.passwordHash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function verifyRecoveryKey(providedKey) {
  const data = loadAuthData();
  if (!data.admin || !data.admin.recoveryHash || !data.admin.recoverySalt) return false;
  const normalized = normalizeRecoveryKey(providedKey);
  if (!normalized) return false;
  const derived = Buffer.from(hashPassword(normalized, data.admin.recoverySalt), 'hex');
  const stored = Buffer.from(data.admin.recoveryHash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function resetAdminPasswordWithRecovery(recoveryKey, labKey, newPassword) {
  const data = loadAuthData();
  if (!data.admin) return { ok: false, error: 'Admin is not configured yet.' };
  if (!verifyRecoveryKey(recoveryKey) || !verifyAgentSecret(String(labKey || '').trim())) {
    return { ok: false, error: 'Invalid Master Recovery Key or Institute Lab Key.' };
  }
  const updated = setAdminPassword(data.admin.username, newPassword);
  return { ok: true, username: updated.username, recoveryKey: updated.recoveryKey };
}

function verifyAgentSecret(providedSecret) {
  if (!providedSecret || typeof providedSecret !== 'string') return false;
  const expected = Buffer.from(getAgentSecret(), 'utf8');
  const actual = Buffer.from(providedSecret, 'utf8');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function rotateAgentSecret() {
  const data = ensureSecrets();
  data.agentSecret = crypto.randomBytes(24).toString('hex');
  saveAuthData(data);
  return data.agentSecret;
}

function createSessionToken(username) {
  const payload = Buffer.from(
    JSON.stringify({
      sub: username,
      role: 'admin',
      exp: Date.now() + SESSION_TTL_MS,
      nonce: crypto.randomBytes(8).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded || decoded.role !== 'admin' || decoded.exp < Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      cookies[key] = decodeURIComponent(val);
    }
  }
  return cookies;
}

function getAdminFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  return verifySessionToken(cookies[COOKIE_NAME]);
}

function requireAdmin(req, res, next) {
  const session = getAdminFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }
  req.admin = session;
  return next();
}

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.firstAttempt > WINDOW_MS) {
    return { allowed: true };
  }
  if (entry.count >= MAX_ATTEMPTS) {
    const retryAfterSec = Math.ceil((WINDOW_MS - (now - entry.firstAttempt)) / 1000);
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true };
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.firstAttempt > WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, firstAttempt: now });
  } else {
    entry.count += 1;
  }
}

function clearFailedLogins(ip) {
  loginAttempts.delete(ip);
}

function setSessionCookie(res, token, isHttps) {
  const flags = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttps) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0`);
}

module.exports = {
  COOKIE_NAME,
  ensureSecrets,
  getAgentSecret,
  rotateAgentSecret,
  isAdminConfigured,
  setAdminPassword,
  verifyAdminCredentials,
  verifyRecoveryKey,
  resetAdminPasswordWithRecovery,
  verifyAgentSecret,
  createSessionToken,
  verifySessionToken,
  parseCookies,
  getAdminFromRequest,
  requireAdmin,
  checkRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  setSessionCookie,
  clearSessionCookie,
};
