'use strict';

const {
  getDb,
  sendJson,
  readBody,
  requireAuth,
  sanitizeText,
  normalizeCode,
  shortId
} = require('./_lib/firebase');

const CHAT_COOLDOWN_MS = 1200;
const MAX_CHAT_LEN = 160;

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const user = await requireAuth(req, res);
  if (!user) return;

  try {
    const body = await readBody(req);
    const code = normalizeCode(body.code || '');
    const text = sanitizeText(body.text || '', MAX_CHAT_LEN);

    if (!code) return sendJson(res, 400, { error: 'Lobby code is required.' });
    if (!text) return sendJson(res, 400, { error: 'Message cannot be empty.' });

    const db = getDb();
    const playerRef = db.ref(`lobbies/${code}/players/${user.uid}`);
    const pSnap = await playerRef.once('value');
    if (!pSnap.exists()) {
      return sendJson(res, 403, { error: 'You are not in this lobby.' });
    }

    const player = pSnap.val();
    const now = Date.now();
    if (now - (player.lastChatAt || 0) < CHAT_COOLDOWN_MS) {
      return sendJson(res, 429, { error: 'Sending too fast. Please wait a moment.' });
    }

    const msg = {
      id: shortId(),
      senderUid: user.uid,
      sender: player.displayName || user.name,
      text,
      ts: now
    };

    // Overwrite single lastChat object — zero chat history stored in DB!
    await db.ref().update({
      [`lobbies/${code}/lastChat`]: msg,
      [`lobbies/${code}/players/${user.uid}/lastChatAt`]: now,
      [`lobbies/${code}/lastActivityAt`]: now
    });

    return sendJson(res, 200, { ok: true, message: msg });
  } catch (err) {
    return sendJson(res, 500, { error: 'Failed to send chat message.' });
  }
};
