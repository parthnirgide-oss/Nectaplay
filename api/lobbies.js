'use strict';

const {
  MAX_SEATS,
  MAX_BOTS,
  INACTIVITY_TTL_MS,
  getDb,
  sendJson,
  readBody,
  requireAuth,
  sanitizeName,
  sanitizeUrl,
  normalizeCode,
  generateCode,
  makeBotId,
  defaultSettings,
  sanitizeSettings,
  checkHostFailover,
  cleanupInactiveLobbies
} = require('./_lib/firebase');
const { initializeGame, handlePlayerLeaveMidGame } = require('./_lib/gameEngine');

const BOT_PROFILES = [
  { name: 'Bot Nova', icon: '🤖' },
  { name: 'Bot Pulse', icon: '🦊' },
  { name: 'Bot Cosmo', icon: '🐼' },
  { name: 'Bot Blitz', icon: '🐯' },
  { name: 'Bot Vega', icon: '🦉' },
  { name: 'Bot Juno', icon: '🐺' }
];

function sanitizeLobbyForClient(lobby) {
  if (!lobby) return null;
  const players = {};
  if (lobby.players) {
    Object.values(lobby.players).forEach((p) => {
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
  }
  return {
    code: lobby.code,
    isPublic: !!lobby.isPublic,
    status: lobby.status || 'waiting',
    hosts: Array.isArray(lobby.hosts) ? lobby.hosts : [],
    settings: lobby.settings || defaultSettings(),
    teams: lobby.teams || {},
    players,
    lastActivityAt: lobby.lastActivityAt || 0
  };
}

function lowestFreeSeat(players) {
  const used = new Set(Object.values(players || {}).map((p) => Number(p?.seat)));
  for (let s = 0; s < MAX_SEATS; s++) {
    if (!used.has(s)) return s;
  }
  return -1;
}

function buildTeamsMap(players, teamCount) {
  const teams = {};
  if (!teamCount || teamCount <= 0) return teams;
  for (let t = 1; t <= teamCount; t++) teams[`t${t}`] = [];
  Object.values(players || {})
    .sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0))
    .forEach((p, idx) => {
      const assigned = p.team >= 1 && p.team <= teamCount ? p.team : (idx % teamCount) + 1;
      p.team = assigned;
      teams[`t${assigned}`].push(p.uid);
    });
  return teams;
}

async function getUserProfile(db, user) {
  const snap = await db.ref(`accounts/${user.uid}`).once('value');
  const acct = snap.val();
  if (acct) {
    return {
      uid: user.uid,
      displayName: sanitizeName(acct.displayName || user.name),
      photoURL: sanitizeUrl(acct.photoURL || user.picture || '')
    };
  }
  return {
    uid: user.uid,
    displayName: user.name,
    photoURL: user.picture || ''
  };
}

module.exports = async (req, res) => {
  const user = await requireAuth(req, res);
  if (!user) return;
  const db = getDb();

  if (req.method === 'GET') {
    try {
      // Passive 5-minute cleanup on /api/lobbies reads (non-blocking fail-safe)
      await cleanupInactiveLobbies(db, 60).catch(() => {});

      const codeParam = normalizeCode(req.query?.code || '');
      if (codeParam) {
        const snap = await db.ref(`lobbies/${codeParam}`).once('value');
        if (!snap.exists()) {
          return sendJson(res, 404, { error: 'Lobby not found or expired.' });
        }
        const lobby = snap.val();
        const isMember = !!(lobby.players && lobby.players[user.uid]);
        if (!lobby.isPublic && !isMember) {
          return sendJson(res, 403, { error: 'Private lobby. Join using the lobby code.' });
        }
        return sendJson(res, 200, { lobby: sanitizeLobbyForClient(lobby), isMember });
      }

      // List public lobbies
      const now = Date.now();
      const snap = await db.ref('lobbies').orderByChild('isPublic').equalTo(true).limitToFirst(100).once('value');
      const list = [];
      if (snap.exists()) {
        snap.forEach((child) => {
          const l = child.val();
          if (!l || now - (l.lastActivityAt || 0) >= INACTIVITY_TTL_MS) return;
          const playersArr = Object.values(l.players || {}).filter(Boolean);
          const botCount = playersArr.filter((p) => p.isBot).length;
          const hostUid = Array.isArray(l.hosts) ? l.hosts[0] : null;
          const hostName = hostUid && l.players?.[hostUid] ? l.players[hostUid].displayName : 'Host';
          list.push({
            code: l.code,
            status: l.status || 'waiting',
            playerCount: playersArr.length,
            maxSeats: MAX_SEATS,
            botCount,
            hostName,
            mode: l.settings?.mode || 'normal',
            theme: l.settings?.theme || 'emerald',
            teamCount: l.settings?.teamCount || 0,
            lastActivityAt: l.lastActivityAt || 0
          });
        });
      }

      list.sort((a, b) => {
        if (a.status === 'waiting' && b.status !== 'waiting') return -1;
        if (b.status === 'waiting' && a.status !== 'waiting') return 1;
        return (b.lastActivityAt || 0) - (a.lastActivityAt || 0);
      });

      return sendJson(res, 200, { lobbies: list });
    } catch (err) {
      return sendJson(res, 500, { error: 'Failed to load lobbies.' });
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  try {
    const body = await readBody(req);
    const action = String(body.action || '');
    const now = Date.now();

    if (action === 'create') {
      const profile = await getUserProfile(db, user);
      const isPublic = body.isPublic !== false;
      const settings = sanitizeSettings(body.settings || {}, defaultSettings());

      // Generate unique code
      let code = '';
      for (let i = 0; i < 6; i++) {
        const candidate = generateCode(6);
        const existing = await db.ref(`lobbies/${candidate}/code`).once('value');
        if (!existing.exists()) {
          code = candidate;
          break;
        }
      }
      if (!code) return sendJson(res, 500, { error: 'Could not generate a unique lobby code.' });

      const player = {
        uid: profile.uid,
        displayName: profile.displayName,
        photoURL: profile.photoURL,
        isBot: false,
        team: settings.teamCount > 0 ? 1 : 0,
        seat: 0,
        cardCount: 0,
        calledUno: false,
        connected: true,
        lastHeartbeat: now,
        status: 'waiting'
      };

      const lobby = {
        code,
        isPublic,
        status: 'waiting',
        hosts: [profile.uid],
        settings,
        teams: buildTeamsMap({ [profile.uid]: player }, settings.teamCount),
        players: { [profile.uid]: player },
        lastChat: null,
        lastActivityAt: now
      };

      await db.ref().update({
        [`lobbies/${code}`]: lobby,
        [`accounts/${profile.uid}/activeLobbyId`]: code,
        [`accounts/${profile.uid}/updatedAt`]: now
      });

      return sendJson(res, 200, { lobby: sanitizeLobbyForClient(lobby) });
    }

    const code = normalizeCode(body.code || '');
    if (!code) return sendJson(res, 400, { error: 'Valid lobby code is required.' });

    const lobbyRef = db.ref(`lobbies/${code}`);

    if (action === 'join') {
      const profile = await getUserProfile(db, user);
      let resultError = null;
      let reconnected = false;

      const tx = await lobbyRef.transaction((lobby) => {
        resultError = null;
        reconnected = false;
        if (lobby === null) {
          return null; // Let RTDB fetch real server value on cold cache
        }
        if (now - Number(lobby.lastActivityAt || 0) > INACTIVITY_TTL_MS) {
          resultError = { status: 410, msg: 'This lobby expired due to inactivity.' };
          return;
        }
        lobby.players = lobby.players || {};

        // Seamless reconnection if user already owns a seat
        if (lobby.players[profile.uid]) {
          reconnected = true;
          lobby.players[profile.uid].displayName = profile.displayName;
          lobby.players[profile.uid].photoURL = profile.photoURL;
          lobby.players[profile.uid].connected = true;
          lobby.players[profile.uid].lastHeartbeat = now;
          lobby.lastActivityAt = now;
          return lobby;
        }

        if (lobby.status !== 'waiting') {
          resultError = { status: 409, msg: 'Game already in progress. Only existing players can reconnect.' };
          return;
        }
        const playerCount = Object.keys(lobby.players).length;
        if (playerCount >= MAX_SEATS) {
          resultError = { status: 409, msg: 'Lobby is full (8/8 seats).' };
          return;
        }
        const seat = lowestFreeSeat(lobby.players);
        if (seat === -1) {
          resultError = { status: 409, msg: 'No free seats available.' };
          return;
        }
        const teamCount = Number(lobby.settings?.teamCount || 0);
        const team = teamCount > 0 ? (playerCount % teamCount) + 1 : 0;

        lobby.players[profile.uid] = {
          uid: profile.uid,
          displayName: profile.displayName,
          photoURL: profile.photoURL,
          isBot: false,
          team,
          seat,
          cardCount: 0,
          calledUno: false,
          connected: true,
          lastHeartbeat: now,
          status: 'waiting'
        };
        lobby.teams = buildTeamsMap(lobby.players, teamCount);
        lobby.lastActivityAt = now;
        return lobby;
      });

      if (resultError) return sendJson(res, resultError.status, { error: resultError.msg });
      if (!tx.snapshot.exists()) return sendJson(res, 404, { error: 'Lobby not found or expired.' });
      if (!tx.committed) return sendJson(res, 409, { error: 'Could not join lobby. Try again.' });

      await db.ref(`accounts/${profile.uid}`).update({ activeLobbyId: code, updatedAt: now });
      return sendJson(res, 200, { lobby: sanitizeLobbyForClient(tx.snapshot.val()), reconnected });
    }

    if (action === 'leave') {
      let deleted = false;
      const tx = await lobbyRef.transaction((lobby) => {
        deleted = false;
        if (lobby === null) return null; // Let RTDB fetch real server value
        if (!lobby.players || !lobby.players[user.uid]) return;
        const force = !!body.forceLeave;
        if (lobby.status === 'waiting' || force) {
          delete lobby.players[user.uid];
          // Remove from hosts if present
          if (Array.isArray(lobby.hosts)) {
            lobby.hosts = lobby.hosts.filter((h) => h !== user.uid);
          }
          const humansLeft = Object.values(lobby.players).filter((p) => p && !p.isBot);
          if (humansLeft.length === 0) {
            deleted = true;
            return null;
          }
          const failover = checkHostFailover(lobby, now);
          lobby.hosts = failover.hosts;
          lobby.teams = buildTeamsMap(lobby.players, Number(lobby.settings?.teamCount || 0));
          if (lobby.status === 'playing' || lobby.status === 'finished') {
            handlePlayerLeaveMidGame(lobby, user.uid, now);
          }
        } else {
          lobby.players[user.uid].connected = false;
        }
        lobby.lastActivityAt = now;
        return lobby;
      });

      if (!tx.snapshot.exists()) deleted = true;
      await db.ref(`accounts/${user.uid}`).update({ activeLobbyId: null, updatedAt: now });
      return sendJson(res, 200, { ok: true, deleted });
    }

    if (action === 'heartbeat') {
      let updatedHosts = null;
      const tx = await lobbyRef.transaction((lobby) => {
        updatedHosts = null;
        if (lobby === null) return null; // Let RTDB fetch real server value
        if (!lobby.players || !lobby.players[user.uid]) return;
        lobby.players[user.uid].lastHeartbeat = now;
        lobby.players[user.uid].connected = true;
        const failover = checkHostFailover(lobby, now);
        if (failover.changed) {
          lobby.hosts = failover.hosts;
          updatedHosts = failover.hosts;
        }
        return lobby;
      });
      if (!tx.snapshot.exists()) return sendJson(res, 404, { error: 'Lobby not found or expired.' });
      if (!tx.committed) return sendJson(res, 404, { error: 'Membership not found.' });
      return sendJson(res, 200, { ok: true, hosts: updatedHosts || tx.snapshot.val()?.hosts || [] });
    }

    // All actions below require membership
    let actionErr = null;
    const tx = await lobbyRef.transaction((lobby) => {
      actionErr = null;
      if (lobby === null) {
        return null; // Let RTDB fetch real server value on cold cache
      }
      lobby.players = lobby.players || {};
      if (!lobby.players[user.uid]) {
        actionErr = { status: 403, msg: 'You are not in this lobby.' };
        return;
      }

      const hosts = Array.isArray(lobby.hosts) ? lobby.hosts : [];
      const isPrimaryHost = hosts[0] === user.uid;
      const isAnyHost = hosts.includes(user.uid);

      if (action === 'assignTeam') {
        if (lobby.status !== 'waiting') {
          actionErr = { status: 409, msg: 'Cannot change teams after the game starts.' };
          return;
        }
        const teamCount = Number(lobby.settings?.teamCount || 0);
        if (teamCount <= 0) {
          actionErr = { status: 400, msg: 'Enable Teams first.' };
          return;
        }
        const targetUid = String(body.targetUid || user.uid);
        if (targetUid !== user.uid && !isAnyHost) {
          actionErr = { status: 403, msg: 'Only hosts can move other players between teams.' };
          return;
        }
        if (!lobby.players[targetUid]) {
          actionErr = { status: 404, msg: 'Player not found.' };
          return;
        }
        const team = Number(body.team);
        if (!Number.isInteger(team) || team < 1 || team > teamCount) {
          actionErr = { status: 400, msg: 'Invalid team number.' };
          return;
        }
        lobby.players[targetUid].team = team;
        lobby.teams = buildTeamsMap(lobby.players, teamCount);
        lobby.lastActivityAt = now;
        return lobby;
      }

      // Host / co-host actions
      if (!isAnyHost) {
        actionErr = { status: 403, msg: 'Only the host or co-host can do that.' };
        return;
      }

      if (action === 'updateSettings') {
        if (lobby.status !== 'waiting') {
          actionErr = { status: 409, msg: 'Settings are locked while a game is running.' };
          return;
        }
        if (typeof body.isPublic === 'boolean') {
          lobby.isPublic = body.isPublic;
        }
        if (body.settings && typeof body.settings === 'object') {
          lobby.settings = sanitizeSettings(body.settings, lobby.settings || defaultSettings());
          lobby.teams = buildTeamsMap(lobby.players, Number(lobby.settings.teamCount || 0));
        }
        lobby.lastActivityAt = now;
        return lobby;
      }

      if (action === 'addBot') {
        if (lobby.status !== 'waiting') {
          actionErr = { status: 409, msg: 'Cannot add bots after game start.' };
          return;
        }
        const playersArr = Object.values(lobby.players);
        if (playersArr.length >= MAX_SEATS) {
          actionErr = { status: 409, msg: 'Lobby is full (8/8 seats).' };
          return;
        }
        const botCount = playersArr.filter((p) => p.isBot).length;
        if (botCount >= MAX_BOTS) {
          actionErr = { status: 409, msg: `Maximum of ${MAX_BOTS} bots allowed per lobby.` };
          return;
        }
        const seat = lowestFreeSeat(lobby.players);
        const usedNames = new Set(playersArr.map((p) => p.displayName));
        const profile = BOT_PROFILES.find((b) => !usedNames.has(b.name)) || BOT_PROFILES[botCount % BOT_PROFILES.length];
        const botId = makeBotId();
        const teamCount = Number(lobby.settings?.teamCount || 0);
        lobby.players[botId] = {
          uid: botId,
          displayName: profile.name,
          photoURL: '',
          isBot: true,
          botIcon: profile.icon,
          team: teamCount > 0 ? (playersArr.length % teamCount) + 1 : 0,
          seat,
          cardCount: 0,
          calledUno: false,
          connected: true,
          lastHeartbeat: now,
          status: 'waiting'
        };
        lobby.teams = buildTeamsMap(lobby.players, teamCount);
        lobby.lastActivityAt = now;
        return lobby;
      }

      if (action === 'removeBot' || action === 'kick') {
        if (lobby.status !== 'waiting') {
          actionErr = { status: 409, msg: 'Cannot kick players during a game.' };
          return;
        }
        const targetUid = String(body.targetUid || '');
        const target = lobby.players[targetUid];
        if (!target) {
          actionErr = { status: 404, msg: 'Target not found in lobby.' };
          return;
        }
        if (action === 'removeBot' && !target.isBot) {
          actionErr = { status: 400, msg: 'Target is not a bot.' };
          return;
        }
        if (targetUid === hosts[0]) {
          actionErr = { status: 403, msg: 'Cannot kick the primary host.' };
          return;
        }
        delete lobby.players[targetUid];
        lobby.hosts = hosts.filter((h) => h !== targetUid);
        lobby.teams = buildTeamsMap(lobby.players, Number(lobby.settings?.teamCount || 0));
        lobby.lastActivityAt = now;
        return lobby;
      }

      if (action === 'promoteCoHost') {
        if (!isPrimaryHost) {
          actionErr = { status: 403, msg: 'Only the primary host can promote a co-host.' };
          return;
        }
        const targetUid = String(body.targetUid || '');
        const target = lobby.players[targetUid];
        if (!target || target.isBot) {
          actionErr = { status: 400, msg: 'Co-host must be a human player in this lobby.' };
          return;
        }
        if (targetUid === hosts[0]) {
          actionErr = { status: 400, msg: 'Player is already the primary host.' };
          return;
        }
        if (hosts.length >= 2 && hosts[1] !== targetUid) {
          actionErr = { status: 400, msg: 'Maximum of 2 hosts reached. Demote the current co-host first.' };
          return;
        }
        lobby.hosts = [hosts[0], targetUid];
        lobby.lastActivityAt = now;
        return lobby;
      }

      if (action === 'demoteCoHost') {
        if (!isPrimaryHost) {
          actionErr = { status: 403, msg: 'Only the primary host can demote a co-host.' };
          return;
        }
        lobby.hosts = [hosts[0]];
        lobby.lastActivityAt = now;
        return lobby;
      }

      if (action === 'start') {
        if (lobby.status !== 'waiting') {
          actionErr = { status: 409, msg: 'Game has already started.' };
          return;
        }
        const playersArr = Object.values(lobby.players);
        if (playersArr.length < 2) {
          actionErr = { status: 400, msg: 'At least 2 players (or 1 player + 1 bot) are required to start.' };
          return;
        }
        initializeGame(lobby, now);
        lobby.teams = buildTeamsMap(lobby.players, Number(lobby.settings?.teamCount || 0));
        return lobby;
      }

      if (action === 'returnToLobby') {
        lobby.status = 'waiting';
        lobby.gameState = null;
        Object.values(lobby.players).forEach((p) => {
          p.cardCount = 0;
          p.calledUno = false;
          p.status = 'waiting';
        });
        lobby.lastActivityAt = now;
        return lobby;
      }

      actionErr = { status: 400, msg: 'Unknown lobby action.' };
    });

    if (actionErr) return sendJson(res, actionErr.status, { error: actionErr.msg });
    if (!tx.snapshot.exists()) return sendJson(res, 404, { error: 'Lobby not found or expired.' });
    if (!tx.committed) return sendJson(res, 409, { error: 'Action conflicted with another update. Please retry.' });

    // Clear kicked human player's activeLobbyId
    if (action === 'kick' && body.targetUid && !String(body.targetUid).startsWith('bot_')) {
      await db.ref(`accounts/${body.targetUid}`).update({ activeLobbyId: null, updatedAt: now }).catch(() => {});
    }

    return sendJson(res, 200, { lobby: sanitizeLobbyForClient(tx.snapshot.val()) });
  } catch (err) {
    return sendJson(res, 500, { error: 'Lobby request failed.' });
  }
};
