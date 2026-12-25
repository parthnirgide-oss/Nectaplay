'use strict';

const { parsePublicConfig, sendJson } = require('./_lib/firebase');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  try {
    const config = parsePublicConfig();
    return sendJson(res, 200, { config });
  } catch (err) {
    return sendJson(res, 500, {
      error: 'Server Firebase configuration is missing or invalid. Check FIREBASE_PUBLIC_CONFIG.'
    });
  }
};
