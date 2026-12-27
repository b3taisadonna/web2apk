'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { buildApk } = require('./lib/build');
const { getToolchain } = require('./lib/toolchain');

const PORT = process.env.WEB2APK_PORT ? Number(process.env.WEB2APK_PORT) : 5173;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 12 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Anfrage ist zu gross.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return false;
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
  });
  fs.createReadStream(file).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return sendJson(res, 400, { error: 'Ungueltige Anfrage.' });
  }

  if (req.method === 'GET' && url.pathname === '/api/status') {
    const tc = getToolchain();
    return sendJson(res, 200, { ready: tc.ready, missing: tc.missing });
  }

  if (req.method === 'POST' && url.pathname === '/api/build') {
    let result;
    try {
      const raw = await readBody(req);
      let opts;
      try {
        opts = JSON.parse(raw.toString('utf8'));
      } catch {
        return sendJson(res, 400, { error: 'Ungueltige Anfrage.' });
      }
      result = buildApk(opts);
      const data = fs.readFileSync(result.apkPath);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': data.length,
        'Content-Disposition': `attachment; filename="${result.fileName}"`,
        'X-Apk-Filename': encodeURIComponent(result.fileName),
      });
      res.end(data);
      console.log(`APK gebaut: ${result.fileName} (${data.length} Bytes)`);
    } catch (err) {
      console.error('Build-Fehler:', err.message);
      return sendJson(res, 400, { error: err.message });
    } finally {
      if (result) fs.rmSync(result.workDir, { recursive: true, force: true });
    }
    return;
  }

  if (req.method === 'GET' && serveStatic(res, url.pathname)) return;

  sendJson(res, 404, { error: 'Nicht gefunden.' });
});

server.listen(PORT, '127.0.0.1', () => {
  const tc = getToolchain();
  console.log(`Web2APK laeuft auf http://127.0.0.1:${PORT}`);
  console.log(tc.ready ? 'Build-Werkzeuge: bereit' : 'Build-Werkzeuge fehlen: ' + tc.missing.join(', '));
});
