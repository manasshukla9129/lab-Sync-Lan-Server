const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR, sanitizeDisplayName } = require('./utils');
const { getAdminFromRequest } = require('./auth');

const LEGACY_MESSAGES_PATH = path.join(DATA_DIR, 'messages.json');
const MAX_MESSAGES = 100;

function createMessagesRouter(io, socketApi) {
  // Ephemeral in-memory session storage: always starts fresh when server restarts
  if (fs.existsSync(LEGACY_MESSAGES_PATH)) {
    try {
      fs.unlinkSync(LEGACY_MESSAGES_PATH);
    } catch {
      // ignore cleanup error
    }
  }
  let messages = [];

  function canAccessMessage(msg, req) {
    const requesterId = String(req.query.deviceId || '').trim();
    if (requesterId && Array.isArray(msg.hiddenFor) && msg.hiddenFor.includes(requesterId)) {
      return false;
    }
    const targetId = msg.targetDeviceId || 'ALL';
    if (targetId === 'ALL') return true;
    if (getAdminFromRequest(req)) return true;
    if (!requesterId) return false;
    return requesterId === targetId || requesterId === msg.senderDeviceId;
  }

  const router = express.Router();

  // List visible text messages / clipboard snippets for this device
  router.get('/', (req, res) => {
    const visible = messages
      .filter((m) => canAccessMessage(m, req))
      .map(({ hiddenFor, ...pub }) => pub);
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
    const cleanSenderId = String(senderDeviceId || '').trim().slice(0, 64);
    const targetId = String(targetDeviceId || 'ALL').trim().slice(0, 64) || 'ALL';

    // Enforce session approval for non-Admin 1-to-1 direct messages
    if (!admin && targetId !== 'ALL' && socketApi && typeof socketApi.isChatApproved === 'function') {
      if (!socketApi.isChatApproved(cleanSenderId, targetId)) {
        return res.status(403).json({
          error: 'Chat request must be accepted by this user first before sending direct messages.',
        });
      }
    }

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
      senderDeviceId: cleanSenderId,
      isAdminSender: Boolean(admin),
      targetDeviceId: targetId,
      targetDeviceName: targetName,
      hiddenFor: [],
      createdAt: new Date().toISOString(),
    };

    messages.unshift(record);
    if (messages.length > MAX_MESSAGES) {
      messages = messages.slice(0, MAX_MESSAGES);
    }

    const { hiddenFor, ...publicRecord } = record;
    io.emit('messages:updated', { action: 'added', message: publicRecord });
    if (targetId !== 'ALL') {
      io.to(`device:${targetId}`).emit('messages:direct_received', {
        from: record.senderName,
        preview: cleanText.slice(0, 60),
        isAdmin: Boolean(admin),
      });
    }
    if (admin) {
      io.emit('admin:notification', {
        kind: 'message',
        title: `Admin Message (${record.senderName})`,
        body: cleanText.slice(0, 140),
        targetDeviceId: targetId,
      });
      if (socketApi && typeof socketApi.notifyAgents === 'function') {
        socketApi.notifyAgents({
          title: `Admin Message — ${record.senderName}`,
          body: cleanText.slice(0, 160),
          targetDeviceId: targetId,
        });
      }
    }

    return res.status(201).json({ message: publicRecord });
  });

  // Hide / delete a message on the receiver's own side only
  router.post('/:id/hide', (req, res) => {
    const record = messages.find((m) => m.id === req.params.id);
    if (!record) return res.status(404).json({ error: 'Message not found.' });

    const deviceId = String(req.body?.deviceId || req.query.deviceId || '').trim().slice(0, 64);
    if (!deviceId) {
      return res.status(400).json({ error: 'Device ID is required.' });
    }

    if (!record.hiddenFor.includes(deviceId)) {
      record.hiddenFor.push(deviceId);
    }
    return res.json({ ok: true });
  });

  // Delete a text message for everyone (Sender OR Admin only)
  router.delete('/:id', (req, res) => {
    const idx = messages.findIndex((m) => m.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Message not found.' });

    const record = messages[idx];
    const isAdmin = Boolean(getAdminFromRequest(req));
    const requesterId = String(req.query.deviceId || '').trim();
    const isOwner = Boolean(record.senderDeviceId && requesterId && requesterId === record.senderDeviceId);

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: 'Only the sender or Admin can delete for everyone.' });
    }

    const [removed] = messages.splice(idx, 1);
    io.emit('messages:updated', { action: 'deleted', id: removed.id });
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createMessagesRouter };
