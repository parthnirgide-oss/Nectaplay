'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);

// Load .env.local (or fallback to .env) without extra packages
function loadEnvFile() {
  const candidates = ['.env.local', '.env'];
  for (const name of candidates) {
    const filePath = path.join(ROOT, name);
    if (!fs.existsSync(filePath)) continue;
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
    console.log(`[dev-server] Loaded env from ${name}`);
    return;
  }
  console.warn('[dev-server] Warning: .env.local not found. Rename your env file to .env.local before testing.');
}

loadEnvFile();

const API_ROUTES = {
  '/api/config': require('./api/config.js'),
  '/api/account': require('./api/account.js'),
  '/api/lobbies': require('./api/lobbies.js'),
  '/api/game': require('./api/game.js'),
  '/api/chat': require('./api/chat.js'),
  '/api/cron/cleanup': require('./api/cron/cleanup.js')
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
};

function attachVercelHelpers(req, res, parsedUrl) {
  const query = {};
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    query[k] = v;
  }
  req.query = query;

  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(obj));
    return res;
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://localhost:${PORT}`);
    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

    // Route /api/* handlers
    if (API_ROUTES[pathname]) {
      attachVercelHelpers(req, res, parsedUrl);
      await API_ROUTES[pathname](req, res);
      return;
    }

    if (pathname.startsWith('/api/')) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: `API route not found: ${pathname}` }));
      return;
    }

    // Serve static files from public/
    const relPath = pathname === '/' ? '/index.html' : pathname;
    const targetPath = path.normalize(path.join(PUBLIC_DIR, relPath));

    // Prevent path traversal outside public/
    if (!targetPath.startsWith(PUBLIC_DIR)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
      return;
    }

    const ext = path.extname(targetPath).toLowerCase();
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(targetPath).pipe(res);
  } catch (err) {
    console.error('[dev-server] Request error:', err.message);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Internal server error.' }));
    } else {
      res.end();
    }
  }
});

server.listen(PORT, () => {
  console.log(`\nNectaPlay local dev server running at: http://localhost:${PORT}/`);
  console.log(`Game table URL:                       http://localhost:${PORT}/game.html`);
  console.log('Press Ctrl+C to stop.\n');
});
