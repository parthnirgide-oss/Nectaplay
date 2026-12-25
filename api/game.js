'use strict';

const {
  getDb,
  sendJson,
  readBody,
  requireAuth,
  normalizeCode,
  checkHostFailover
} = require('./_lib/firebase');
const {
  initializeGame,
  applyPlayCard,
  applySwapTarget,
  applyDraw,
  applyPass,
  applyCallUno,
  applyCatchUno,
  executeAutoTurn
} = require('./_lib/gameEngine');

function buildClientMeta(lobby) {
  const players = {};
  Object.values(lobby.players || {}).forEach((p) => {
    if (!p) return;
    players[p.uid] = {
      uid: p.uid,
      displayName: p.displayName,
      photoURL: p.photoURL || '',
      isBot: !!p.isBot,
      botIcon: p.botIcon || '',
      team: Number(p.team || 0),
      seat: Number(p.seat || 0),
      cardCount: Number(p.cardCount || 0),
      calledUno: !!p.calledUno,
      connected: p.isBot ? true : p.connected !== false,
      lastHeartbeat: p.lastHeartbeat || 0,
      status: p.status || 'waiting'
    };
  });
  return {
    code: lobby.code,
    isPublic: !!lobby.isPublic,
    status: lobby.status || 'waiting',
    hosts: Array.isArray(lobby.hosts) ? lobby.hosts : [],
    settings: lobby.settings || {},
    teams: lobby.teams || {},
    players,
    lastChat: lobby.lastChat || null,
    lastActivityAt: lobby.lastActivityAt || 0
  };
}

module.exports = async (req, res) => {
  const user = await requireAuth(req, res);
  if (!user) return;
  const db = getDb();

  if (req.method === 'GET') {
    try {
      const code = normalizeCode(req.query?.code || '');
      if (!code) return sendJson(res, 400, { error: 'Lobby code is required.' });

      const snap = await db.ref(`lobbies/${code}`).once('value');
      if (!snap.exists()) return sendJson(res, 404, { error: 'Lobby not found or expired.' });

      const lobby = snap.val();
      if (!lobby.players || !lobby.players[user.uid]) {
        return sendJson(res, 403, { error: 'You are not seated in this lobby.' });
      }

      // Mark player reconnected seamlessly
      const now = Date.now();
      await db.ref(`lobbies/${code}/players/${user.uid}`).update({
        connected: true,
        lastHeartbeat: now
      }).catch(() => {});

      const pub = lobby.gameState?.public || null;
      const myView = lobby.gameState?.playerViews?.[user.uid] || null;

      return sendJson(res, 200, {
        lobby: buildClientMeta(lobby),
        publicState: pub,
        myView
      });
    } catch (err) {
      return sendJson(res, 500, { error: 'Failed to sync game state.' });
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  try {
    const body = await readBody(req);
    const code = normalizeCode(body.code || '');
    const action = String(body.action || '');
    if (!code) return sendJson(res, 400, { error: 'Lobby code is required.' });

    const now = Date.now();
    const lobbyRef = db.ref(`lobbies/${code}`);
    let actionErr = null;
    let extra = {};

    const tx = await lobbyRef.transaction((lobby) => {
      actionErr = null;
      extra = {};
      if (lobby === null) {
        return null; // Let RTDB fetch real server value on cold cache
      }
      if (!lobby.players || !lobby.players[user.uid]) {
        actionErr = { status: 403, msg: 'You are not seated in this lobby.' };
        return;
      }

      // Keep caller heartbeat fresh on any interaction
      lobby.players[user.uid].lastHeartbeat = now;
      lobby.players[user.uid].connected = true;

      if (action === 'heartbeat') {
        const fo = checkHostFailover(lobby, now);
        if (fo.changed) lobby.hosts = fo.hosts;
        return lobby;
      }

      if (action === 'rematch') {
        const hosts = Array.isArray(lobby.hosts) ? lobby.hosts : [];
        if (!hosts.includes(user.uid)) {
          actionErr = { status: 403, msg: 'Only a host can start a rematch.' };
          return;
        }
        if (Object.keys(lobby.players).length < 2) {
          actionErr = { status: 400, msg: 'Need at least 2 players to start a rematch.' };
          return;
        }
        initializeGame(lobby, now);
        return lobby;
      }

      if (!lobby.gameState || !lobby.gameState.public) {
        actionErr = { status: 409, msg: 'Game has not started yet.' };
        return;
      }

      const pub = lobby.gameState.public;

      if (action === 'play') {
        const card = String(body.card || '');
        const chosenColor = body.color ? String(body.color) : null;
        const result = applyPlayCard(lobby, user.uid, card, chosenColor, { now });
        if (result.error) {
          actionErr = { status: 400, msg: result.error };
          return;
        }
        extra = result;
        return lobby;
      }

      if (action === 'swapTarget') {
        const targetUid = String(body.targetUid || '');
        const result = applySwapTarget(lobby, user.uid, targetUid, now);
        if (result.error) {
          actionErr = { status: 400, msg: result.error };
          return;
        }
        extra = result;
        return lobby;
      }

      if (action === 'draw') {
        const result = applyDraw(lobby, user.uid, now);
        if (result.error) {
          actionErr = { status: 400, msg: result.error };
          return;
        }
        extra = result;
        return lobby;
      }

      if (action === 'pass') {
        const result = applyPass(lobby, user.uid, now);
        if (result.error) {
          actionErr = { status: 400, msg: result.error };
          return;
        }
        extra = result;
        return lobby;
      }

      if (action === 'callUno') {
        const result = applyCallUno(lobby, user.uid, now);
        if (result.error) {
          actionErr = { status: 400, msg: result.error };
          return;
        }
        extra = result;
        return lobby;
      }

      if (action === 'catchUno') {
        const targetUid = String(body.targetUid || '');
        const result = applyCatchUno(lobby, user.uid, targetUid, now);
        if (result.error) {
          actionErr = { status: 400, msg: result.error };
          return;
        }
        extra = result;
        return lobby;
      }

      if (action === 'botTurn') {
        const expectedSeq = Number(body.expectedSeq);
        if (pub.phase !== 'playing') return; // no-op
        if (Number.isFinite(expectedSeq) && pub.seq !== expectedSeq) return; // already executed
        const turnPlayer = lobby.players[pub.turnUid];
        if (!turnPlayer || !turnPlayer.isBot) return; // not a bot turn
        const result = executeAutoTurn(lobby, turnPlayer.uid, now);
        if (result.error) return;
        extra = result;
        return lobby;
      }

      if (action === 'timerTick') {
        const expectedSeq = Number(body.expectedSeq);
        if (pub.phase !== 'playing') return; // no-op
        if (Number.isFinite(expectedSeq) && pub.seq !== expectedSeq) return; // already advanced
        if (!pub.turnDeadline || now < pub.turnDeadline) return; // not expired yet
        const turnUid = pub.turnUid;
        if (!turnUid || !lobby.players[turnUid]) return;
        const result = executeAutoTurn(lobby, turnUid, now);
        if (result.error) return;
        extra = result;
        return lobby;
      }

      actionErr = { status: 400, msg: 'Unknown game action.' };
    });

    if (actionErr) return sendJson(res, actionErr.status, { error: actionErr.msg });
    if (!tx.snapshot.exists()) return sendJson(res, 404, { error: 'Lobby not found or expired.' });
    const latest = tx.snapshot.val();
    return sendJson(res, 200, {
      ok: true,
      ...extra,
      publicState: latest?.gameState?.public || null,
      myView: latest?.gameState?.playerViews?.[user.uid] || null
    });
  } catch (err) {
    return sendJson(res, 500, { error: 'Game action failed.' });
  }
};
