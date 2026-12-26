'use strict';

const admin = require('firebase-admin');
const crypto = require('crypto');

const INACTIVITY_TTL_MS = 5 * 60 * 1000; // 5 minutes
const HOST_FAILOVER_MS = 3 * 60 * 1000;  // 3 minutes
const MAX_SEATS = 8;
const MAX_BOTS = 3;

let _initError = null;

function parsePublicConfig() {
  const raw = process.env.FIREBASE_PUBLIC_CONFIG;
  if (!raw) throw new Error('Missing FIREBASE_PUBLIC_CONFIG environment variable.');
  const cfg = JSON.parse(raw);
  if (!cfg || !cfg.databaseURL || !cfg.apiKey || !cfg.projectId) {
    throw new Error('FIREBASE_PUBLIC_CONFIG is missing required Firebase fields.');
  }
  return cfg;
}

function parseServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('Missing FIREBASE_SERVICE_ACCOUNT environment variable.');
  const sa = JSON.parse(raw);
  if (!sa || !sa.project_id || !sa.client_email || !sa.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is missing required service account fields.');
  }
  if (typeof sa.private_key === 'string') {
    sa.private_key = sa.private_key.replace(/\\n/g, '\n');
  }
  return sa;
}

function getAdmin() {
  if (admin.apps.length) return admin;
  if (_initError) throw _initError;
  try {
    const serviceAccount = parseServiceAccount();
    let databaseURL = '';
    if (process.env.FIREBASE_PUBLIC_CONFIG) {
      try {
        databaseURL = parsePublicConfig().databaseURL;
      } catch (_) {
        // Fallback below
      }
    }
    if (!databaseURL && process.env.FIREBASE_DATABASE_URL) {
      databaseURL = process.env.FIREBASE_DATABASE_URL;
    }
    if (!databaseURL) {
      databaseURL = `https://${serviceAccount.project_id}-default-rtdb.firebaseio.com`;
    }
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL
    });
    return admin;
  } catch (err) {
    _initError = err;
    throw err;
  }
}

function getDb() {
  return getAdmin().database();
}

function getAuth() {
  return getAdmin().auth();
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    try {
      return Promise.resolve(JSON.parse(req.body || '{}'));
    } catch (_) {
      return Promise.resolve({});
    }
  }
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 64 * 1024) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (_) {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

async function requireAuth(req, res) {
  const header = req.headers.authorization || req.headers.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    sendJson(res, 401, { error: 'Missing Authorization Bearer token.' });
    return null;
  }
  try {
    const decoded = await getAuth().verifyIdToken(match[1].trim());
    return {
      uid: decoded.uid,
      email: decoded.email || '',
      name: sanitizeName(decoded.name || decoded.email?.split('@')[0] || 'Player'),
      picture: sanitizeUrl(decoded.picture || '')
    };
  } catch (err) {
    sendJson(res, 401, { error: 'Invalid or expired authentication token.' });
    return null;
  }
}

function sanitizeText(str, maxLen = 160) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeName(str) {
  const cleaned = sanitizeText(str, 24).replace(/[<>]/g, '');
  return cleaned || 'Player';
}

function sanitizeUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (/^https:\/\//i.test(trimmed) || /^http:\/\//i.test(trimmed)) {
    return trimmed.slice(0, 500);
  }
  return '';
}

function normalizeCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').trim().slice(0, 8);
}

function generateCode(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function makeBotId() {
  return `bot_${crypto.randomBytes(4).toString('hex')}`;
}

function shortId() {
  return crypto.randomBytes(6).toString('hex');
}

function defaultSettings() {
  return {
    mode: 'normal',             // 'normal' | 'noMercy'
    theme: 'emerald',           // 'emerald' | 'royal' | 'velvet'
    teamCount: 0,               // 0 (off) | 2 | 3 | 4
    teammatesSeeCards: false,   // boolean
    teamWinEndsMatch: false,    // boolean: if true, any teammate winning wins the whole team & ends match
    stacking: true,             // +2 on +2, +4 on +4
    rule70: false,              // 7 swaps, 0 rotates
    mercyLimit: false,          // 25+ cards auto-eliminated
    jumpIn: false,              // exact color + value out of turn
    turnTimer: 15,              // 0 (off) | 10 | 15 | 20
    startingCards: 7            // 7 | 14
  };
}

function sanitizeSettings(input, current = defaultSettings()) {
  const next = { ...current };
  if (input.mode === 'normal' || input.mode === 'noMercy') {
    next.mode = input.mode;
  }
  if (['emerald', 'royal', 'velvet'].includes(input.theme)) {
    next.theme = input.theme;
  }
  if ([0, 2, 3, 4].includes(Number(input.teamCount))) {
    next.teamCount = Number(input.teamCount);
  }
  if (typeof input.teammatesSeeCards === 'boolean') {
    next.teammatesSeeCards = input.teammatesSeeCards;
  }
  if (typeof input.teamWinEndsMatch === 'boolean') {
    next.teamWinEndsMatch = input.teamWinEndsMatch;
  }
  if (typeof input.stacking === 'boolean') {
    next.stacking = input.stacking;
  }
  if (typeof input.rule70 === 'boolean') {
    next.rule70 = input.rule70;
  }
  if (typeof input.mercyLimit === 'boolean') {
    next.mercyLimit = input.mercyLimit;
  }
  if (typeof input.jumpIn === 'boolean') {
    next.jumpIn = input.jumpIn;
  }
  if ([0, 10, 15, 20].includes(Number(input.turnTimer))) {
    next.turnTimer = Number(input.turnTimer);
  }
  if ([7, 14].includes(Number(input.startingCards))) {
    next.startingCards = Number(input.startingCards);
  }
  return next;
}

/**
 * Ensures lobby has a valid primary host (and optional 1 co-host).
 * If the primary host has not sent a heartbeat for 3+ minutes, promote co-host
 * or a random connected human player (never a bot).
 */
function checkHostFailover(lobby, now = Date.now()) {
  if (!lobby || !lobby.players) return { changed: false, hosts: [] };
  const players = lobby.players;
  const humans = Object.values(players).filter((p) => p && !p.isBot);
  if (humans.length === 0) {
    return { changed: true, hosts: [] };
  }

  let hosts = Array.isArray(lobby.hosts) ? lobby.hosts.filter((uid) => players[uid] && !players[uid].isBot) : [];
  // Deduplicate and cap at 2
  hosts = [...new Set(hosts)].slice(0, 2);

  let changed = false;
  if (hosts.length === 0) {
    const alive = humans.filter((p) => now - (p.lastHeartbeat || 0) < HOST_FAILOVER_MS);
    const pool = alive.length > 0 ? alive : humans;
    hosts = [pool[Math.floor(Math.random() * pool.length)].uid];
    changed = true;
  } else {
    const primary = players[hosts[0]];
    const primaryStale = !primary || (now - (primary.lastHeartbeat || 0) >= HOST_FAILOVER_MS);
    if (primaryStale) {
      const otherActiveHumans = humans.filter(
        (p) => p.uid !== hosts[0] && (now - (p.lastHeartbeat || 0) < HOST_FAILOVER_MS)
      );
      if (hosts[1] && players[hosts[1]] && (now - (players[hosts[1]].lastHeartbeat || 0) < HOST_FAILOVER_MS)) {
        hosts = [hosts[1]];
        changed = true;
      } else if (otherActiveHumans.length > 0) {
        const pick = otherActiveHumans[Math.floor(Math.random() * otherActiveHumans.length)];
        hosts = [pick.uid];
        changed = true;
      }
    }
  }

  return { changed, hosts };
}

/**
 * Deletes lobbies inactive for 5+ minutes and clears stale activeLobbyId refs.
 */
async function cleanupInactiveLobbies(db, maxScan = 500) {
  const now = Date.now();
  const cutoff = now - INACTIVITY_TTL_MS;
  const snap = await db.ref('lobbies').orderByChild('lastActivityAt').endAt(cutoff).limitToFirst(maxScan).once('value');
  if (!snap.exists()) return 0;

  const updates = {};
  let count = 0;
  snap.forEach((child) => {
    const code = child.key;
    const lobby = child.val();
    if (!lobby) return;
    if (now - Number(lobby.lastActivityAt || 0) > INACTIVITY_TTL_MS) {
      updates[`lobbies/${code}`] = null;
      if (lobby.players) {
        Object.values(lobby.players).forEach((p) => {
          if (p && !p.isBot && p.uid) {
            updates[`accounts/${p.uid}/activeLobbyId`] = null;
          }
        });
      }
      count++;
    }
  });

  if (count > 0) {
    await db.ref().update(updates);
  }
  return count;
}

module.exports = {
  INACTIVITY_TTL_MS,
  HOST_FAILOVER_MS,
  MAX_SEATS,
  MAX_BOTS,
  parsePublicConfig,
  getDb,
  getAuth,
  sendJson,
  readBody,
  requireAuth,
  sanitizeText,
  sanitizeName,
  sanitizeUrl,
  normalizeCode,
  generateCode,
  makeBotId,
  shortId,
  defaultSettings,
  sanitizeSettings,
  checkHostFailover,
  cleanupInactiveLobbies
};
