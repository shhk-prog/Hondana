// 家のWi-Fi内だけで使う小さなWebサーバー（スマホからの取り込み用）
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MOBILE_HTML = path.join(__dirname, 'mobile', 'index.html');
const MAX_BODY = 25 * 1024 * 1024;

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifs)) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  // en0（Wi-Fi）と 192.168.* を優先
  const score = (x) => (x.name === 'en0' ? 0 : 2) + (x.address.startsWith('192.168.') ? 0 : 1);
  return out.sort((a, b) => score(a) - score(b));
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('写真が大きすぎます')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(new Error('データの形式が正しくありません')); }
    });
    req.on('error', reject);
  });
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function startServer({ port, token, handlers }) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      const okToken = safeEqual(url.searchParams.get('t'), token);

      if (p === '/' || p === '/m') {
        if (!okToken) return send(res, 403, '<h3>Mac の Hondana に表示される QR コードから開いてください</h3>', 'text/html; charset=utf-8');
        return send(res, 200, fs.readFileSync(MOBILE_HTML), 'text/html; charset=utf-8');
      }
      if (p === '/favicon.ico') return send(res, 204, '');
      if (!okToken) return send(res, 403, { error: 'forbidden' });

      if (req.method === 'GET' && p === '/api/state') {
        return send(res, 200, handlers.getState());
      }
      if (req.method === 'GET' && p.startsWith('/cover/')) {
        const file = path.basename(decodeURIComponent(p.slice(7)));
        const fp = handlers.coverPath(file);
        if (!fp || !fs.existsSync(fp)) return send(res, 404, '');
        return send(res, 200, fs.readFileSync(fp), file.endsWith('.png') ? 'image/png' : 'image/jpeg');
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (p === '/api/photo') {
          if (!/^data:image\//.test(body.image || '')) return send(res, 400, { error: '写真がありません' });
          const job = await handlers.onPhoto({ dataUrl: body.image, mode: ['spine', 'shelf'].includes(body.mode) ? body.mode : 'barcode', location: body.location || '' });
          return send(res, 200, { ok: true, job });
        }
        if (p === '/api/isbn') {
          const r = await handlers.onIsbn({ isbn: body.isbn, location: body.location || '' });
          return send(res, 200, { ok: true, ...r });
        }
        if (p === '/api/inbox/accept') {
          const book = await handlers.accept(body.id, body.overrides || {});
          return send(res, 200, { ok: !!book, book });
        }
        if (p === '/api/inbox/reject') {
          await handlers.reject(body.id);
          return send(res, 200, { ok: true });
        }
        if (p === '/api/inbox/choose') {
          const it = await handlers.choose(body.id, body.index);
          return send(res, 200, { ok: !!it, item: it });
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { error: e.message || String(e) });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve(server));
  });
}

module.exports = { startServer, lanAddresses };
