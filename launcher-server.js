const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { Pool } = require('pg');
const { createClientsHandler } = require('./launcher-clients.cjs');

require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const clientPools = Object.fromEntries([
  ['pos', process.env.POS_DATABASE_URL],
  ['dist', process.env.DIST_DATABASE_URL]
].map(([product, connectionString]) => [
  product, connectionString ? new Pool({ connectionString, max: 2, connectionTimeoutMillis: 3000, statement_timeout: 5000 }) : null
]));
const clientsHandler = createClientsHandler(clientPools);

const appPrices = {
  'WS POS': 100000,
  'WS Distribusi': 350000,
  'WS Accounting': 150000,
  'WS Pajak': 100000,
  'WS HR': 200000,
  'WS PPOB': 0,
  'WS Game': 0
};
const annualAppPrices = {
  'WS POS': 1000000,
  'WS Distribusi': 4000000
};

function createMidtransTransaction(order) {
  return new Promise((resolve, reject) => {
    const serverKey = process.env.MIDTRANS_SERVER_KEY;
    if (!serverKey) {
      const error = new Error('Midtrans belum dikonfigurasi. Isi MIDTRANS_SERVER_KEY di file .env.');
      error.status = 503;
      return reject(error);
    }
    const apps = Array.isArray(order.apps) ? order.apps.filter((name) => Object.prototype.hasOwnProperty.call(appPrices, name)) : [];
    const annual = Number(order.duration) === 12;
    const amount = apps.reduce((sum, name) => sum + (
      annual
        ? (annualAppPrices[name] ?? appPrices[name] * 12)
        : appPrices[name]
    ), 0);
    if (!apps.length || amount <= 0) {
      const error = new Error('Tidak ada tagihan untuk dibayar.');
      error.status = 400;
      return reject(error);
    }
    const production = process.env.MIDTRANS_ENV === 'production';
    const payload = JSON.stringify({
      transaction_details: { order_id: `WS-${Date.now()}-${Math.floor(Math.random() * 1000)}`, gross_amount: amount },
      item_details: apps.filter((name) => (annualAppPrices[name] ?? appPrices[name]) > 0).map((name) => ({
        id: name,
        name: annual ? `${name} (1 Tahun)` : name,
        price: annual ? (annualAppPrices[name] ?? appPrices[name] * 12) : appPrices[name],
        quantity: 1
      })),
      customer_details: { first_name: String(order.nama || '').slice(0, 50), email: String(order.email || ''), phone: String(order.telp || '') },
      enabled_payments: ['credit_card'],
      callbacks: { finish: `http://localhost:${process.env.PORT || 8090}/pendaftaran/` }
    });
    const request = https.request({
      hostname: production ? 'app.midtrans.com' : 'app.sandbox.midtrans.com',
      path: '/snap/v1/transactions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`,
        'Content-Length': Buffer.byteLength(payload)
      }
    }, (response) => {
      let data = '';
      response.on('data', (chunk) => { data += chunk; });
      response.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(data); } catch {}
        if (response.statusCode >= 200 && response.statusCode < 300 && parsed.redirect_url) return resolve(parsed.redirect_url);
        const error = new Error('Midtrans menolak transaksi. Periksa MIDTRANS_SERVER_KEY.');
        error.status = 502;
        reject(error);
      });
    });
    request.setTimeout(15000, () => request.destroy(new Error('Midtrans tidak merespons.')));
    request.on('error', (error) => { error.status = error.status || 502; reject(error); });
    request.end(payload);
  });
}

const publicFiles = new Map([
  ['/', { path: path.join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/index.html', { path: path.join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/develop.html', { path: path.join(__dirname, 'develop.html'), type: 'text/html; charset=utf-8' }],
  ['/hr', { path: path.join(__dirname, 'develop.html'), type: 'text/html; charset=utf-8' }],
  ['/hr/', { path: path.join(__dirname, 'develop.html'), type: 'text/html; charset=utf-8' }],
  ['/ppob', { path: path.join(__dirname, 'develop.html'), type: 'text/html; charset=utf-8' }],
  ['/ppob/', { path: path.join(__dirname, 'develop.html'), type: 'text/html; charset=utf-8' }],
  ['/favicon.ico', { path: path.join(__dirname, 'Image', 'wisdom-sun-logo.png'), type: 'image/png' }],
  ['/favicon.png', { path: path.join(__dirname, 'Image', 'wisdom-sun-logo.png'), type: 'image/png' }],
  ['/donasi', { path: path.join(__dirname, 'donasi', 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/donasi/', { path: path.join(__dirname, 'donasi', 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/donasi/donation.js', { path: path.join(__dirname, 'donasi', 'donation.js'), type: 'text/javascript; charset=utf-8' }],
  ['/pendaftaran', { path: path.join(__dirname, 'pendaftaran', 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/pendaftaran/', { path: path.join(__dirname, 'pendaftaran', 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/pendaftaran/backgrond.png', { path: path.join(__dirname, 'pendaftaran', 'backgrond.png'), type: 'image/png' }],
  ['/pendaftaran/kartu-kredit.html', { path: path.join(__dirname, 'pendaftaran', 'kartu-kredit.html'), type: 'text/html; charset=utf-8' }],
  ['/tentang', { path: path.join(__dirname, 'tentang', 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/tentang/', { path: path.join(__dirname, 'tentang', 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/tentang/foto_ss.jpeg', { path: path.join(__dirname, 'tentang', 'foto_ss.jpeg'), type: 'image/jpeg' }],
  ['/Image/wisdom-sun-logo.png', {
    path: path.join(__dirname, 'Image', 'wisdom-sun-logo.png'),
    type: 'image/png'
  }],
  ['/images/wisdom-sun-logo.png', {
    path: path.join(__dirname, 'Image', 'wisdom-sun-logo.png'),
    type: 'image/png'
  }]
]);

const server = http.createServer((req, res) => {
  const clientRoute = /^\/api\/clients\/([^/?]+)$/.exec(req.url);
  if (clientRoute && req.method === 'GET') {
    void clientsHandler(clientRoute[1], res);
    return;
  }
  if (req.method === 'POST' && req.url === '/api/pembayaran/midtrans') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 20 * 1024) req.destroy();
    });
    req.on('end', async () => {
      const send = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(payload));
      };
      try {
        send(200, { redirectUrl: await createMidtransTransaction(JSON.parse(body)) });
      } catch (error) {
        send(error instanceof SyntaxError ? 400 : error.status || 500, { error: error.message });
      }
    });
    return;
  }

  if (['GET', 'POST'].includes(req.method) && req.url === '/api/pendaftaran') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 20 * 1024) req.destroy();
    });
    req.on('end', () => {
      const proxy = http.request({
        hostname: '127.0.0.1',
        port: 3101,
        path: '/api/pendaftaran',
        method: req.method,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      }, (upstream) => {
        res.writeHead(upstream.statusCode || 502, { 'Content-Type': 'application/json; charset=utf-8' });
        upstream.pipe(res);
      });
      proxy.on('error', () => {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Server WS POS tidak aktif.' }));
      });
      proxy.end(body);
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/donations/outlook-draft') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 6 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      const proxy = http.request({
        hostname: '127.0.0.1',
        port: 3101,
        path: '/api/donations/outlook-draft',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      }, (upstream) => {
        res.writeHead(upstream.statusCode || 502, { 'Content-Type': 'application/json; charset=utf-8' });
        upstream.pipe(res);
      });
      proxy.on('error', () => {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Server WS POS tidak aktif.' }));
      });
      proxy.end(body);
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.writeHead(405).end();
    return;
  }

  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  const file = publicFiles.get(pathname);
  if (!file) {
    res.writeHead(404).end('Not Found');
    return;
  }

  fs.stat(file.path, (error, stats) => {
    if (error || !stats.isFile()) {
      res.writeHead(404).end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Length': stats.size,
      'Content-Type': file.type,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file.path).pipe(res);
  });
});

const port = Number(process.env.PORT) || 8090;
server.listen(port, '127.0.0.1', () => {
  console.log(`Workspace WS berjalan di http://127.0.0.1:${port}`);
});

const posProxy = http.createServer((req, res) => {
  const proxy = http.request({
    hostname: '127.0.0.1',
    port: 8080,
    path: req.url,
    method: req.method,
    headers: req.headers
  }, (upstream) => {
    res.writeHead(upstream.statusCode || 502, upstream.headers);
    upstream.pipe(res);
  });
  proxy.on('error', () => {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('WS POS tidak aktif.');
  });
  req.pipe(proxy);
});

posProxy.on('error', (error) => {
  console.error(`Proxy wspos.wsaplikasi tidak dapat dijalankan: ${error.message}`);
});
posProxy.listen(80, '127.0.0.1', () => {
  console.log('WS POS tersedia di http://wspos.wsaplikasi/');
});
