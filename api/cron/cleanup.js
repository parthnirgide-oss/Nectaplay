'use strict';

const { getDb, sendJson, cleanupInactiveLobbies } = require('../_lib/firebase');

module.exports = async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  // Optional protection via CRON_SECRET env var (Vercel Cron sends Authorization: Bearer <CRON_SECRET>)
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const authHeader = req.headers.authorization || req.headers.Authorization || '';
    if (authHeader !== `Bearer ${secret}`) {
      return sendJson(res, 401, { error: 'Unauthorized cron request.' });
    }
  }

  try {
    const db = getDb();
    const deletedCount = await cleanupInactiveLobbies(db, 500);
    return sendJson(res, 200, {
      ok: true,
      deletedCount,
      checkedAt: Date.now()
    });
  } catch (err) {
    return sendJson(res, 500, { error: 'Cleanup failed.' });
  }
};
