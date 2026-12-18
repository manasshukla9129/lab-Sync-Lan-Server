const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  DATA_DIR,
  UPLOADS_DIR,
  ensureDir,
  readJsonSafe,
  writeJsonSafe,
  sanitizeDisplayName,
} = require('./utils');
const { getAdminFromRequest, requireAdmin } = require('./auth');

const FILES_META_PATH = path.join(DATA_DIR, 'files.json');

function clearSessionFiles() {
  try {
    if (fs.existsSync(UPLOADS_DIR)) {
      for (const entry of fs.readdirSync(UPLOADS_DIR)) {
        const full = path.join(UPLOADS_DIR, entry);
        try {
          fs.rmSync(full, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
    if (fs.existsSync(FILES_META_PATH)) {
      fs.unlinkSync(FILES_META_PATH);
    }
  } catch {
    // ignore cleanup error
  }
}

function createFilesRouter(io, settingsRef, socketApi) {
  ensureDir(UPLOADS_DIR);
  ensureDir(DATA_DIR);
  // Always start fresh on every server start so previous session files are erased
  clearSessionFiles();

  const maxFileSizeMB = Number(process.env.MAX_FILE_SIZE_MB || 500);
  let filesIndex = [];

  function persistFiles() {
    // Ephemeral session only — kept in memory until server stops
  }

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: maxFileSizeMB * 1024 * 1024 },
  });

  const router = express.Router();

  function canAccessFile(record, req) {
    const targetId = record.targetDeviceId || 'ALL';
    if (targetId === 'ALL') return true;
    if (getAdminFromRequest(req)) return true;
    const requesterId = String(req.query.deviceId || '').trim();
    if (!requesterId) return false;
    return requesterId === targetId || requesterId === record.senderDeviceId;
  }

  // List shared files visible to this device (ALL + targeted to/from this device; Admin sees all)
  router.get('/', (req, res) => {
    const visible = filesIndex.filter((f) => canAccessFile(f, req));
    const sorted = [...visible].sort((a, b) => {
      if (a.isBroadcast !== b.isBroadcast) return a.isBroadcast ? -1 : 1;
      return new Date(b.uploadedAt) - new Date(a.uploadedAt);
    });
    res.json({
      files: sorted.map(({ storedName, ...pub }) => pub),
      allowStudentUploads: settingsRef.allowStudentUploads,
      maxFileSizeMB,
    });
  });

  // Upload a file (to ALL devices or a specific target device)
  router.post('/upload', (req, res, next) => {
    const admin = getAdminFromRequest(req);
    if (!admin && !settingsRef.allowStudentUploads) {
      return res.status(403).json({ error: 'File uploads are currently restricted to Admin only.' });
    }
    return next();
  }, upload.single('file'), (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded.' });
    }

    const admin = getAdminFromRequest(req);
    const targetDeviceId = String(req.body.targetDeviceId || 'ALL').trim().slice(0, 64) || 'ALL';
    const targetDeviceName = targetDeviceId === 'ALL'
      ? 'All Devices'
      : sanitizeDisplayName(req.body.targetDeviceName || 'Selected Device').slice(0, 40);
    const senderDeviceId = String(req.body.senderDeviceId || '').trim().slice(0, 64);

    // Broadcast pin only applies when sharing with ALL devices as Admin
    const requestedBroadcast = req.body.isBroadcast === 'true' || req.body.isBroadcast === true;
    const isBroadcast = Boolean(admin && requestedBroadcast && targetDeviceId === 'ALL');

    const senderName = sanitizeDisplayName(
      req.body.senderName || (admin ? `${admin.sub} (Admin)` : 'LAN Device')
    ).slice(0, 40);

    let decodedOriginal = req.file.originalname || 'file';
    try {
      decodedOriginal = Buffer.from(decodedOriginal, 'latin1').toString('utf8');
    } catch {
      // keep raw name
    }
    decodedOriginal = decodedOriginal.replace(/[\u00A0\u202F]/g, ' ');

    const record = {
      id: crypto.randomUUID(),
      originalName: sanitizeDisplayName(decodedOriginal),
      storedName: req.file.filename,
      size: req.file.size,
      mimeType: req.file.mimetype || 'application/octet-stream',
      uploadedBy: senderName,
      senderDeviceId,
      targetDeviceId,
      targetDeviceName,
      isBroadcast,
      uploadedAt: new Date().toISOString(),
    };

    filesIndex.unshift(record);
    persistFiles();

    const { storedName, ...publicRecord } = record;
    io.emit('files:updated', { action: 'added', file: publicRecord });
    if (targetDeviceId !== 'ALL') {
      io.to(`device:${targetDeviceId}`).emit('files:direct_received', {
        fileName: publicRecord.originalName,
        from: senderName,
        isAdmin: Boolean(admin),
      });
    }
    if (admin) {
      io.emit('admin:notification', {
        kind: 'file',
        title: `New File from Admin (${senderName})`,
        body: publicRecord.originalName,
        targetDeviceId,
      });
      if (socketApi && typeof socketApi.notifyAgents === 'function') {
        socketApi.notifyAgents({
          title: `New File from Admin — ${senderName}`,
          body: `File shared: ${publicRecord.originalName}`,
          targetDeviceId,
        });
      }
    }
    res.status(201).json({ file: publicRecord });
  });

  // Inline preview for on-demand thumbnails (images/PDF/media)
  router.get('/:id/preview', (req, res) => {
    const record = filesIndex.find((f) => f.id === req.params.id);
    if (!record) {
      return res.status(404).json({ error: 'File not found.' });
    }
    if (!canAccessFile(record, req)) {
      return res.status(403).json({ error: 'This file was shared with another device.' });
    }
    const fullPath = path.resolve(UPLOADS_DIR, record.storedName);
    if (!fullPath.startsWith(path.resolve(UPLOADS_DIR))) {
      return res.status(400).json({ error: 'Invalid file path.' });
    }
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'File missing on disk.' });
    }
    res.setHeader('Content-Type', record.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.sendFile(fullPath);
  });

  // Download a file safely by UUID
  router.get('/:id/download', (req, res) => {
    const record = filesIndex.find((f) => f.id === req.params.id);
    if (!record) {
      return res.status(404).json({ error: 'File not found.' });
    }
    if (!canAccessFile(record, req)) {
      return res.status(403).json({ error: 'This file was shared with another device.' });
    }
    const fullPath = path.resolve(UPLOADS_DIR, record.storedName);
    if (!fullPath.startsWith(path.resolve(UPLOADS_DIR))) {
      return res.status(400).json({ error: 'Invalid file path.' });
    }
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'File missing on disk.' });
    }
    return res.download(fullPath, record.originalName);
  });

  // Toggle broadcast pin (Admin only)
  router.patch('/:id/broadcast', requireAdmin, (req, res) => {
    const record = filesIndex.find((f) => f.id === req.params.id);
    if (!record) return res.status(404).json({ error: 'File not found.' });
    record.isBroadcast = Boolean(req.body.isBroadcast);
    persistFiles();
    const { storedName, ...publicRecord } = record;
    io.emit('files:updated', { action: 'updated', file: publicRecord });
    return res.json({ file: publicRecord });
  });

  // Delete a file (Sender OR Admin only)
  router.delete('/:id', (req, res) => {
    const idx = filesIndex.findIndex((f) => f.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'File not found.' });

    const record = filesIndex[idx];
    const isAdmin = Boolean(getAdminFromRequest(req));
    const requesterId = String(req.query.deviceId || '').trim();
    const isOwner = Boolean(record.senderDeviceId && requesterId && requesterId === record.senderDeviceId);

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: 'Only the sender or Admin can delete this file.' });
    }

    const [removed] = filesIndex.splice(idx, 1);
    persistFiles();
    const fullPath = path.join(UPLOADS_DIR, removed.storedName);
    if (fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // ignore disk cleanup error
      }
    }
    io.emit('files:updated', { action: 'deleted', id: removed.id });
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createFilesRouter, clearSessionFiles };
