'use strict';
const crypto = require('node:crypto');
const error = (status, message) => Object.assign(new Error(message), { status });
async function lockFeeConfiguration(db) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('ws-agent-supervisor-fee'))");
}

function createReferralCode() {
  return String(crypto.randomInt(1000000000, 10000000000));
}

function feePercent(value) {
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(String(value)) || Number(value) > 100) {
    throw error(400, 'Persentase fee harus 0 sampai 100 dengan maksimal dua desimal.');
  }
  return String(value);
}

function imageUpload(value, label) {
  if (typeof value !== 'string' || value.length > 2800000) {
    throw error(400, `Foto ${label} wajib diunggah dalam format JPG, PNG, atau WebP, maksimal 2 MB.`);
  }
  const match = value.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw error(400, `Foto ${label} wajib berupa unggahan JPG, PNG, atau WebP.`);
  const bytes = Buffer.from(match[2], 'base64');
  const validSignature = match[1] === 'image/jpeg'
    ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : match[1] === 'image/png'
      ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!bytes.length || bytes.length > 2 * 1024 * 1024 || bytes.toString('base64') !== match[2] || !validSignature) {
    throw error(400, `Foto ${label} tidak valid atau melebihi 2 MB.`);
  }
  return { bytes, mime: match[1] };
}

function agentInput(body, { requirePhoto = true } = {}) {
  const field = (name, max, required = false) => {
    const value = body?.[name];
    if (value != null && typeof value !== 'string') throw error(400, `${name} tidak valid.`);
    const result = (value || '').trim();
    if ((required && !result) || result.length > max) throw error(400, `${name} wajib valid dan maksimal ${max} karakter.`);
    return result;
  };
  const name = field('name', 200, true);
  const email = field('email', 254, true).toLowerCase();
  const phone = field('phone', 32, true);
  const address = field('address', 1000, true);
  const bankName = field('bankName', 100, true);
  const bankAccountNumber = field('bankAccountNumber', 40, true);
  if (!/^\d+$/.test(bankAccountNumber)) throw error(400, 'Nomor rekening wajib berisi angka, maksimal 40 digit.');
  const percent = feePercent(body?.feePercent);
  const role = body?.role == null ? null : field('role', 20, true);
  if (role !== null && !['agent','supervisor'].includes(role)) throw error(400, 'Jenis agen tidak valid.');
  const photo = requirePhoto || body?.ktpPhoto !== undefined ? imageUpload(body?.ktpPhoto, 'KTP') : null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\+?[0-9 ()-]{6,32}$/.test(phone)) {
    throw error(400, 'Email atau nomor telepon agen tidak valid.');
  }
  return { name, email, phone, address, bankName, bankAccountNumber, feePercent: percent, role, photo };
}

function createRegistry({ Pool, pool, databaseUrl = process.env.ADMIN_DATABASE_URL }) {
  let registryPool;
  const database = () => {
    if (!databaseUrl || databaseUrl === process.env.DATABASE_URL) return pool;
    if (!registryPool) registryPool = new Pool({ connectionString: databaseUrl });
    return registryPool;
  };
  async function query(sql, values) {
    const target = database();
    if (!target) throw error(503, 'Database Agen WS belum dikonfigurasi.');
    try { return await target.query(sql, values); }
    catch (cause) {
      if (['42P01', '3F000'].includes(cause.code)) {
        throw error(503, 'Tabel Agen WS belum tersedia. Jalankan setup Administrator.');
      }
      throw cause;
    }
  }
  async function transaction(callback) {
    const target = database();
    if (!target) throw error(503, 'Database Agen WS belum dikonfigurasi.');
    const client = await target.connect();
    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (cause) {
      await client.query('ROLLBACK');
      throw cause;
    } finally { client.release(); }
  }
  return {
    query,transaction,
    async resolveAgentByPhone(value) {
      if (value == null || value === '') return null;
      if (typeof value !== 'string' || !/^\+?[0-9 ()-]{6,32}$/.test(value.trim())) {
        throw error(400, 'Nomor HP agen tidak valid.');
      }
      const digits = value.trim().replace(/[^0-9]/g, '');
      const variants = [...new Set([
        digits,
        digits.replace(/^62/, '0'),
        digits.replace(/^0/, '62')
      ].filter(Boolean))];
      const { rows } = await query(
        "SELECT id,referral_code,name,phone FROM admin.agents WHERE status='active' AND regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g') = ANY($1::text[]) LIMIT 2",
        [variants]
      );
      if (!rows.length) throw error(400, 'Nomor HP agen tidak ditemukan atau agen tidak aktif.');
      if (rows.length > 1) throw error(409, 'Nomor HP agen terdaftar pada lebih dari satu agen aktif.');
      return rows[0];
    },
    async referral(value) {
      const agent = await this.resolveAgentByPhone(value);
      return agent?.referral_code || null;
    },
    async register(body, source) {
      const input = agentInput(body);
      if (source === 'administrator' && input.role && input.role !== 'agent') {
        throw error(400, 'Daftarkan supervisor melalui menu Supervisor.');
      }
      const supervisorId = source === 'administrator' && body?.supervisorId != null && body.supervisorId !== '' ? body.supervisorId : null;
      if (supervisorId !== null && (typeof supervisorId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(supervisorId))) {
        throw error(400, 'ID supervisor tidak valid.');
      }
      return transaction(async client => {
        await lockFeeConfiguration(client);
        let netPercent = input.feePercent;
        if (supervisorId) {
          const supervisor = (await client.query(
            "SELECT fee_percent FROM admin.supervisors WHERE id=$1 AND status='active'",[supervisorId])).rows[0];
          if (!supervisor) throw error(400, 'Pilih supervisor aktif yang tersedia.');
          if ((await client.query('SELECT $1::numeric > $2::numeric AS invalid',
            [supervisor.fee_percent,input.feePercent])).rows[0].invalid) {
            throw error(409, 'Persentase fee supervisor tidak boleh melebihi fee agen.');
          }
          netPercent = (await client.query('SELECT ($1::numeric-$2::numeric)::text AS net',
            [input.feePercent,supervisor.fee_percent])).rows[0].net;
        }
        const { rows } = await client.query(`INSERT INTO admin.agents
          (id,name,email,phone,address,source,bank_name,bank_account_number,fee_percent,ktp_photo,ktp_mime,role,supervisor_id,base_fee_percent)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'agent',$12,$13) RETURNING id,status`, [
          crypto.randomUUID(),input.name,input.email,input.phone,input.address,source,input.bankName,
          input.bankAccountNumber,netPercent,input.photo.bytes,input.photo.mime,supervisorId,supervisorId ? input.feePercent : null
        ]);
        return rows[0];
      });
    },
    async close() { if (registryPool) await registryPool.end(); }
  };
}

function registerPublicAgentRoute({ app, registry, asyncRoute }) {
  const attempts = new Map();
  app.post('/api/agents/register', asyncRoute(async (req, res) => {
    const now = Date.now();
    for (const [key, entry] of attempts) if (now - entry.start >= 15 * 60 * 1000) attempts.delete(key);
    const entry = attempts.get(req.ip) || { start: now, count: 0 };
    if (entry.count >= 5) throw error(429, 'Terlalu banyak pendaftaran agen. Coba lagi setelah 15 menit.');
    entry.count++;
    attempts.set(req.ip, entry);
    res.status(201).json(await registry.register(req.body, 'android'));
  }));
}

module.exports = { createRegistry, registerPublicAgentRoute, agentInput, feePercent, imageUpload, createReferralCode, lockFeeConfiguration };
