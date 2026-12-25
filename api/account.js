'use strict';

const {
  getDb,
  sendJson,
  readBody,
  requireAuth,
  sanitizeName,
  sanitizeUrl,
  normalizeCode
} = require('./_lib/firebase');

module.exports = async (req, res) => {
  const user = await requireAuth(req, res);
  if (!user) return;

  const db = getDb();
  const ref = db.ref(`accounts/${user.uid}`);

  if (req.method === 'GET') {
    try {
      const snap = await ref.once('value');
      const now = Date.now();
      let account = snap.val();

      if (!account) {
        account = {
          uid: user.uid,
          displayName: user.name,
          photoURL: user.picture,
          activeLobbyId: null,
          updatedAt: now
        };
        await ref.set(account);
      } else {
        // Keep photoURL synced if Google updated it; verify activeLobbyId still exists
        const updates = {};
        if (user.picture && account.photoURL !== user.picture) {
          account.photoURL = user.picture;
          updates.photoURL = user.picture;
        }
        if (account.activeLobbyId) {
          const code = normalizeCode(account.activeLobbyId);
          const lSnap = await db.ref(`lobbies/${code}/players/${user.uid}`).once('value');
          if (!lSnap.exists()) {
            account.activeLobbyId = null;
            updates.activeLobbyId = null;
          }
        }
        if (Object.keys(updates).length > 0) {
          updates.updatedAt = now;
          account.updatedAt = now;
          await ref.update(updates);
        }
      }
      return sendJson(res, 200, { account });
    } catch (err) {
      return sendJson(res, 500, { error: 'Failed to load account.' });
    }
  }

  if (req.method === 'POST') {
    try {
      const body = await readBody(req);
      const displayName = sanitizeName(body.displayName);
      if (!displayName) {
        return sendJson(res, 400, { error: 'Display name cannot be empty.' });
      }
      const now = Date.now();
      const snap = await ref.once('value');
      const existing = snap.val() || {};

      const account = {
        uid: user.uid,
        displayName,
        photoURL: user.picture || existing.photoURL || '',
        activeLobbyId: existing.activeLobbyId || null,
        updatedAt: now
      };
      await ref.set(account);

      // If user is currently in a lobby, update their name live there too
      if (account.activeLobbyId) {
        const code = normalizeCode(account.activeLobbyId);
        const playerRef = db.ref(`lobbies/${code}/players/${user.uid}`);
        const pSnap = await playerRef.once('value');
        if (pSnap.exists()) {
          await db.ref().update({
            [`lobbies/${code}/players/${user.uid}/displayName`]: displayName,
            [`lobbies/${code}/lastActivityAt`]: now
          });
        }
      }

      return sendJson(res, 200, { account });
    } catch (err) {
      return sendJson(res, 500, { error: 'Failed to update account.' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return sendJson(res, 405, { error: 'Method not allowed.' });
};
