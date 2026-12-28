const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { Pool } = require('pg');

async function worker() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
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
          } else messages[messages.length - 1] += `${line}\n`;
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
  let server;
  try {
    await pool.query(`
      CREATE SCHEMA ws_pos;
      CREATE TABLE ws_pos.users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        email_verified_at TIMESTAMPTZ
      );
      CREATE TABLE ws_pos.visits (customer_id UUID)
    `);
    await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    Object.assign(process.env, {
      SMTP_HOST: '', SMTP_PORT: '', SMTP_USER: '', SMTP_PASS: '', SMTP_FROM: '',
      FRONTEND_ORIGIN: 'http://localhost:8080'
    });
    ({ server } = require('../server.js'));
    server.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    async function request(path, data, cookie) {
      const response = await fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(data)
      });
      return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    const credentials = { email: 'owner@example.test', password: 'old-password' };
    const register = await request('/api/register', {
      ...credentials, grosir: { nama_grosir: 'Test Store', owner: 'Test Owner' }
    });
    assert.equal(register.status, 201);
    assert.equal((await request('/api/login', { ...credentials, password: 'incorrect' })).status, 401);
    const login = await request('/api/login', credentials);
    assert.equal(login.status, 200);
    const secondLogin = await request('/api/login', credentials);
    assert.equal(secondLogin.status, 200);
    await pool.query("UPDATE ws_pos.users SET status_trial='trial', tanggal_trial=CURRENT_DATE - 7");
    await pool.query("UPDATE ws_pos.grosir SET st_app='Trial', tgl_trial=CURRENT_DATE - 7, trial_days=7");
    const expiredTrialLogin = await request('/api/login', credentials);
    assert.equal(expiredTrialLogin.status, 200);
    const blockedData = await fetch(`${base}/api/users`, { headers: { Cookie: expiredTrialLogin.cookie } });
    assert.equal(blockedData.status, 403);
    await pool.query('ALTER TABLE ws_pos.users DROP CONSTRAINT users_status_trial_check');
    await pool.query('ALTER TABLE ws_pos.users ALTER COLUMN status_trial DROP DEFAULT');
    await pool.query("ALTER TABLE ws_pos.users ALTER COLUMN status_trial TYPE BOOLEAN USING status_trial='trial'");
    await pool.query('UPDATE ws_pos.grosir SET trial_days=NULL');
    assert.equal((await request('/api/login', credentials)).status, 200);
    await pool.query("ALTER TABLE ws_pos.users ALTER COLUMN status_trial TYPE TEXT USING CASE WHEN status_trial THEN 'trial' ELSE 'berlangganan' END");
    await pool.query("ALTER TABLE ws_pos.users ALTER COLUMN status_trial SET DEFAULT 'berlangganan'");
    await pool.query('UPDATE ws_pos.grosir SET trial_days=7');
    await pool.query("UPDATE ws_pos.users SET status_trial='berlangganan'");
    await pool.query("UPDATE ws_pos.grosir SET st_app='Subscribe'");
    assert.equal((await request('/api/forgot-password', { email: credentials.email })).status, 503);
    Object.assign(process.env, {
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_SECURE: 'false',
      SMTP_USER: 'test', SMTP_PASS: 'test', SMTP_FROM: 'test@example.test'
    });
    const unknown = await request('/api/forgot-password', { email: 'unknown@example.test' });
    const known = await request('/api/forgot-password', { email: credentials.email });
    assert.equal(known.status, 200);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(messages.length, 1);
    const token = messages[0].replace(/=\n/g, '').replace(/=3D/gi, '=').match(/reset-password=([a-f0-9]{64})/)[1];
    const stored = await pool.query('SELECT token_hash FROM ws_pos.password_reset_tokens');
    assert.equal(stored.rows[0].token_hash, crypto.createHash('sha256').update(token).digest('hex'));
    await request('/api/forgot-password', { email: credentials.email });
    assert.equal(messages.length, 1);
    assert.equal((await request('/api/reset-password', { token, password: 'short' })).status, 400);
    await pool.query("UPDATE ws_pos.password_reset_tokens SET expires_at=NOW() - INTERVAL '1 second'");
    assert.equal((await request('/api/reset-password', { token, password: 'new-password' })).status, 400);
    await pool.query("UPDATE ws_pos.password_reset_tokens SET expires_at=NOW() + INTERVAL '1 hour'");
    const results = await Promise.all([1, 2].map(() => request('/api/reset-password', { token, password: 'new-password' })));
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 400]);
    for (const cookie of [login.cookie, secondLogin.cookie]) {
      const session = await fetch(`${base}/api/session`, { headers: { Cookie: cookie } });
      assert.equal((await session.json()).authenticated, false);
    }
    assert.equal((await request('/api/login', credentials)).status, 401);
    assert.equal((await request('/api/login', { ...credentials, password: 'new-password' })).status, 200);
    await request('/api/forgot-password', { email: 'unknown@example.test' });
    await request('/api/forgot-password', { email: 'unknown@example.test' });
    assert.equal((await request('/api/forgot-password', { email: 'unknown@example.test' })).status, 429);
    console.log('POS password reset integration checks passed.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => smtp.close(resolve));
    await pool.end();
  }
}

async function main() {
  if (process.argv[2] === 'worker') return worker();
  if (!process.env.WS_POS_TEST_DATABASE_URL) throw new Error('WS_POS_TEST_DATABASE_URL harus menunjuk ke PostgreSQL pengujian.');
  const admin = new Pool({ connectionString: process.env.WS_POS_TEST_DATABASE_URL });
  const name = `ws_pos_test_${crypto.randomBytes(8).toString('hex')}`;
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    const url = new URL(process.env.WS_POS_TEST_DATABASE_URL);
    url.pathname = `/${name}`;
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
