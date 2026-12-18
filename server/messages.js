const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { DATA_DIR, ensureDir, readJsonSafe, writeJsonSafe, sanitizeDisplayName } = require('./utils');
const { getAdminFromRequest } = require('./auth');

const MESSAGES_PATH = path.join(DATA_DIR, 'messages.json');
const MAX_MESSAGES = 100;

function createMessagesRouter(io) {
  ensureDir(DATA_DIR);
  let messages = readJsonSafe(MESSAGES_PATH, []);

  function persist() {
    writeJsonSafe(MESSAGES_PATH, messages);
  }

  function canAccessMessage(msg, req) {
    const targetId = msg.targetDeviceId || 'ALL';
    if (targetId === 'ALL') return true;
    if (getAdminFromRequest(req)) return true;
    const requesterId = String(req.query.deviceId || '').trim();
    if (!requesterId) return false;
    return requesterId === targetId || requesterId === msg.senderDeviceId;
  }

  const router = express.Router();

  // List visible text messages / clipboard snippets
  router.get('/', (req, res) => {
    const visible = messages.filter((m) => canAccessMessage(m, req));
    res.json({ messages: visible });
  });

  // Share a text message / clipboard snippet (to ALL or a specific device)
  router.post('/', (req, res) => {
    const { text, senderName, senderDeviceId, targetDeviceId, targetDeviceName } = req.body || {};
    const cleanText = String(text || '').trim();
    if (!cleanText) {
      return res.status(400).json({ error: 'Message text cannot be empty.' });
    }
    if (cleanText.length > 20000) {
      return res.status(400).json({ error: 'Text is too long (max 20,000 characters).' });
    }

    const admin = getAdminFromRequest(req);
    const targetId = String(targetDeviceId || 'ALL').trim().slice(0, 64) || 'ALL';
    const targetName =
      targetId === 'ALL'
        ? 'All Devices'
        : sanitizeDisplayName(targetDeviceName || 'Selected Device').slice(0, 40);

    const record = {
      id: crypto.randomUUID(),
      text: cleanText,
      senderName: sanitizeDisplayName(
        senderName || (admin ? `${admin.sub} (Admin)` : 'LAN Device')
      ).slice(0, 40),
      senderDeviceId: String(senderDeviceId || '').trim().slice(0, 64),
      targetDeviceId: targetId,
      targetDeviceName: targetName,
      createdAt: new Date().toISOString(),
    };

    messages.unshift(record);
    if (messages.length > MAX_MESSAGES) {
      messages = messages.slice(0, MAX_MESSAGES);
    }
    persist();

    io.emit('messages:updated', { action: 'added', message: record });
    if (targetId !== 'ALL') {
      io.to(`device:${targetId}`).emit('messages:direct_received', {
        from: record.senderName,
        preview: cleanText.slice(0, 60),
      });
    }

    return res.status(201).json({ message: record });
  });

  // Delete a text message (Sender OR Admin only)
  router.delete('/:id', (req, res) => {
    const idx = messages.findIndex((m) => m.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Message not found.' });

    const record = messages[idx];
    const isAdmin = Boolean(getAdminFromRequest(req));
    const requesterId = String(req.query.deviceId || '').trim();
    const isOwner = Boolean(record.senderDeviceId && requesterId && requesterId === record.senderDeviceId);

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: 'Only the sender or Admin can delete this message.' });
    }

    const [removed] = messages.splice(idx, 1);
    persist();
    io.emit('messages:updated', { action: 'deleted', id: removed.id });
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createMessagesRouter };
