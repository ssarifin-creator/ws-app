const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { Pool } = require('pg');

async function worker() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let apiServer;
  const messages = [];
  const smtp = net.createServer((socket) => {
    let buffer = '';
    let dataMode = false;
    socket.setEncoding('utf8');
    socket.write('220 localhost test SMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const index = buffer.indexOf('\r\n');
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (dataMode) {
          if (line === '.') {
            dataMode = false;
            socket.write('250 queued\r\n');
          } else {
            messages[messages.length - 1] += `${line}\n`;
          }
        } else if (/^EHLO/i.test(line)) socket.write('250-localhost\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^AUTH PLAIN/i.test(line)) socket.write('235 authenticated\r\n');
        else if (/^MAIL FROM|^RCPT TO/i.test(line)) socket.write('250 OK\r\n');
        else if (/^DATA/i.test(line)) {
          messages.push('');
          dataMode = true;
          socket.write('354 send data\r\n');
        } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  try {
    await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    Object.assign(process.env, {
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_SECURE: 'false',
      SMTP_USER: 'test', SMTP_PASS: 'test', SMTP_FROM: 'test@example.test',
      FRONTEND_ORIGIN: 'http://localhost:8081'
    });
    await pool.query('CREATE SCHEMA ws_dist');
    const { app, ensureSchema } = require('../server.js');
    await ensureSchema();
    apiServer = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => apiServer.once('listening', resolve));
    const base = `http://127.0.0.1:${apiServer.address().port}`;
    async function request(path, data, cookie) {
      const response = await fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(data)
      });
      return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    const setup = await request('/api/setup', { email: 'admin@example.test', password: 'old-password', distributorName: 'Test' });
    assert.equal(setup.status, 201);
    const unknown = await request('/api/forgot-password', { email: 'unknown@example.test' });
    const known = await request('/api/forgot-password', { email: 'admin@example.test' });
    assert.equal(known.status, 200);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(messages.length, 1);
    const message = messages[0].replace(/=\n/g, '').replace(/=3D/gi, '=');
    const token = message.match(/reset-password=([a-f0-9]{64})/)[1];
    const stored = await pool.query('SELECT token_hash FROM ws_dist.password_reset_tokens');
    assert.equal(stored.rows[0].token_hash, crypto.createHash('sha256').update(token).digest('hex'));
    await request('/api/forgot-password', { email: 'admin@example.test' });
    assert.equal(messages.length, 1);
    assert.equal((await request('/api/reset-password', { token, password: 'short' })).status, 400);
    await pool.query("UPDATE ws_dist.password_reset_tokens SET expires_at=NOW() - INTERVAL '1 second'");
    assert.equal((await request('/api/reset-password', { token, password: 'new-password' })).status, 400);
    await pool.query("UPDATE ws_dist.password_reset_tokens SET expires_at=NOW() + INTERVAL '1 hour'");
    const results = await Promise.all([1, 2].map(() => request('/api/reset-password', { token, password: 'new-password' })));
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 400]);
    const session = await fetch(`${base}/api/session`, { headers: { Cookie: setup.cookie } });
    assert.equal((await session.json()).authenticated, false);
    assert.equal((await request('/api/login', { email: 'admin@example.test', password: 'old-password' })).status, 401);
    assert.equal((await request('/api/login', { email: 'admin@example.test', password: 'new-password' })).status, 200);
    for (let i = 0; i < 4; i += 1) await request('/api/forgot-password', { email: 'unknown@example.test' });
    assert.equal((await request('/api/forgot-password', { email: 'unknown@example.test' })).status, 429);
    console.log('Password reset integration checks passed.');
  } finally {
    if (apiServer) await new Promise((resolve) => apiServer.close(resolve));
    await new Promise((resolve) => smtp.close(resolve));
    await pool.end();
  }
}

async function main() {
  if (process.argv[2] === 'worker') return worker();
  if (!process.env.WS_DIST_TEST_DATABASE_URL) throw new Error('WS_DIST_TEST_DATABASE_URL harus menunjuk ke PostgreSQL pengujian.');
  const admin = new Pool({ connectionString: process.env.WS_DIST_TEST_DATABASE_URL });
  const name = `ws_dist_test_${crypto.randomBytes(8).toString('hex')}`;
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    const url = new URL(process.env.WS_DIST_TEST_DATABASE_URL);
    url.pathname = `/${name}`;
    url.searchParams.set('options', '-c search_path=ws_dist,public');
    const result = spawnSync(process.execPath, [__filename, 'worker'], {
      env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8', timeout: 90000
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Integration worker failed');
  } finally {
    if (created) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  }
}

main().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
