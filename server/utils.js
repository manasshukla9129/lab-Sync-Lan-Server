const os = require('os');
const fs = require('fs');
const path = require('path');

const IS_PKG = Boolean(process.pkg);
const ROOT_DIR = IS_PKG ? path.dirname(process.execPath) : path.resolve(__dirname, '..');

function resolveDataRoot() {
  if (process.env.LABSYNC_DATA_DIR) {
    return path.resolve(process.env.LABSYNC_DATA_DIR);
  }
  if (IS_PKG) {
    if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Application Support', 'LabSyncLAN');
    }
    const base =
      process.env.LOCALAPPDATA ||
      (process.platform === 'win32'
        ? path.join(os.homedir(), 'AppData', 'Local')
        : path.join(os.homedir(), '.labsync-lan'));
    return path.join(base, 'LabSyncLAN');
  }
  return ROOT_DIR;
}

const DATA_ROOT = resolveDataRoot();
const DATA_DIR = IS_PKG ? path.join(DATA_ROOT, 'data') : path.join(ROOT_DIR, 'data');
const UPLOADS_DIR = IS_PKG ? path.join(DATA_ROOT, 'uploads') : path.join(ROOT_DIR, 'uploads');
const CERTS_DIR = IS_PKG ? path.join(DATA_ROOT, 'certs') : path.join(ROOT_DIR, 'certs');

function getSharedInstallConfigPath() {
  const candidates = [];
  if (process.env.LABSYNC_CONFIG_PATH) {
    candidates.push(process.env.LABSYNC_CONFIG_PATH);
  }
  if (process.env.PROGRAMDATA) {
    candidates.push(path.join(process.env.PROGRAMDATA, 'LabSyncLAN', 'config.json'));
  }
  candidates.push(path.join(DATA_ROOT, 'config.json'));
  candidates.push(path.join(ROOT_DIR, 'config.json'));
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function getLocalIPv4Addresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isIPv4 = net.family === 'IPv4' || net.family === 4;
      if (isIPv4 && !net.internal) {
        addresses.push({ interface: name, address: net.address });
      }
    }
  }
  return addresses;
}

function getPrimaryLanIP() {
  const addrs = getLocalIPv4Addresses();
  // Prefer standard private LAN subnets (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
  const preferred = addrs.find(
    (a) => a.address.startsWith('192.168.') || a.address.startsWith('10.')
  );
  return (preferred || addrs[0] || { address: '127.0.0.1' }).address;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function sanitizeDisplayName(name) {
  return (
    String(name || 'file')
      .replace(/[\r\n<>:"/\\|?*\x00-\x1f]/g, '_')
      .slice(0, 180)
      .trim() || 'file'
  );
}

module.exports = {
  IS_PKG,
  ROOT_DIR,
  DATA_ROOT,
  DATA_DIR,
  UPLOADS_DIR,
  CERTS_DIR,
  getSharedInstallConfigPath,
  ensureDir,
  getLocalIPv4Addresses,
  getPrimaryLanIP,
  readJsonSafe,
  writeJsonSafe,
  sanitizeDisplayName,
};
