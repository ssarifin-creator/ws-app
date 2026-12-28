'use strict';
const crypto = require('node:crypto');
const { imageUpload, lockFeeConfiguration } = require('./agent-registry.cjs');
const rentalSchedule = require('./rental-schedule.js');
const error = (status, message) => Object.assign(new Error(message), { status });
const paymentId = value => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw error(400, 'ID pembayaran tidak valid.');
  }
  return value;
};

function rentalInput(body) {
  const text = (value, label, max, required = true) => {
    if (value != null && typeof value !== 'string') throw error(400, `${label} tidak valid.`);
    const result = (value || '').trim();
    if ((required && !result) || result.length > max) throw error(400, `${label} wajib valid dan maksimal ${max} karakter.`);
    return result;
  };
  const amount = String(body?.amount ?? '');
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    throw error(400, 'Nominal pembayaran harus positif dan maksimal dua desimal.');
  }
  const paymentDate = body?.paymentDate;
  if (typeof paymentDate !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(paymentDate)
      || !Number.isFinite(Date.parse(paymentDate)) || new Date(paymentDate).toISOString().slice(0, 10) !== paymentDate) {
    throw error(400, 'Tanggal pembayaran tidak valid.');
  }
  const period = text(body?.period, 'Periode sewa', 7);
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) throw error(400, 'Periode sewa tidak valid.');
  return {
    amount, paymentDate, period,
    reference: text(body?.paymentReference, 'Referensi pembayaran', 100),
    note: text(body?.note, 'Catatan', 300, false)
  };
}

const cents = value => {
  const [whole,fraction=''] = String(value).split('.');
  return BigInt(whole) * 100n + BigInt((fraction + '00').slice(0,2));
};
const decimal = value => `${value / 100n}.${String(value % 100n).padStart(2,'0')}`;

async function paymentSettings(db, product, lock = false) {
  const columns = product === 'pos' ? ['pos_monthly_price','pos_yearly_price','pos_payment_version'] :
    product === 'dist' ? ['dist_monthly_price','dist_yearly_price','dist_payment_version'] : null;
  if (!columns) throw error(500,'Produk pembayaran tidak valid.');
  let result;
  try {
    result = await db.query(`SELECT ${columns[0]}::text AS monthly_price,${columns[1]}::text AS yearly_price,
      ${columns[2]}::text AS version,developer_bank_name,developer_bank_account,developer_bank_holder
      FROM admin.system_settings WHERE id=TRUE${lock ? ' FOR SHARE' : ''}`);
  } catch (cause) {
    if (['42P01','3F000','42703'].includes(cause.code)) throw error(503,'Pengaturan pembayaran belum tersedia. Hubungi administrator.');
    throw cause;
  }
  const row = result.rows[0];
  if (!row) throw error(503,'Pengaturan pembayaran belum tersedia. Hubungi administrator.');
  return {
    monthlyPrice:row.monthly_price,yearlyPrice:row.yearly_price,version:row.version,
    bankName:row.developer_bank_name,bankAccount:row.developer_bank_account,bankHolder:row.developer_bank_holder,
    configured:Boolean(row.monthly_price && row.yearly_price && row.developer_bank_name && row.developer_bank_account && row.developer_bank_holder)
  };
}

async function feeAllocation(db, agentId, amount) {
  if (!agentId) return { percent:'0',amount:'0.00',supervisorId:null,supervisorPercent:null,supervisorAmount:'0.00' };
  const { rows } = await db.query(`SELECT a.fee_percent,a.base_fee_percent,a.supervisor_id,
    s.status AS supervisor_status,s.fee_percent AS supervisor_fee_percent
    FROM admin.agents a LEFT JOIN admin.supervisors s ON s.id=a.supervisor_id
    WHERE a.id=$1 AND a.status IN ('active','inactive')`,[agentId]);
  const agent = rows[0];
  if (!agent) throw error(409, 'Agen pembayaran tidak ditemukan atau belum dikonfirmasi.');
  if (agent.supervisor_id && (!['active','inactive'].includes(agent.supervisor_status) ||
      agent.base_fee_percent == null ||
      cents(agent.base_fee_percent) !== cents(agent.fee_percent)+cents(agent.supervisor_fee_percent))) {
    throw error(409, 'Mapping atau persentase fee supervisor tidak valid. Periksa data agen.');
  }
  const basePercent = agent.supervisor_id ? agent.base_fee_percent : agent.fee_percent;
  const gross = (cents(amount)*cents(basePercent)+5000n)/10000n;
  const supervisor = agent.supervisor_id ? (cents(amount)*cents(agent.supervisor_fee_percent)+5000n)/10000n : 0n;
  return {
    percent:basePercent,amount:decimal(gross-supervisor),
    supervisorId:agent.supervisor_id,supervisorPercent:agent.supervisor_fee_percent,
    supervisorAmount:decimal(supervisor)
  };
}

async function createRentalPayment({ registry, tenant, product, body, createdBy, source, durationMonths = 1, proofOptional = false }) {
  const requestId = paymentId(body?.requestId);
  const input = rentalInput(body);
  const schedule = rentalSchedule.build({ ...body,durationMonths });
  if (schedule.length === 12 && input.reference.length > 97) throw error(400, 'Referensi pembayaran 1 tahun maksimal 97 karakter.');
  const proof = body?.proofPhoto == null && proofOptional ? { bytes:null,mime:null } : imageUpload(body?.proofPhoto, 'bukti pembayaran');
  const confirmed = source === 'administrator';
  const masterId = crypto.randomUUID();
  return registry.transaction(async db => {
    if (!confirmed) {
      const settings = await paymentSettings(db,product,true);
      if (!settings.configured) throw error(503,'Harga atau rekening pembayaran belum lengkap. Hubungi administrator.');
      if (typeof body?.configVersion !== 'string' || body.configVersion !== settings.version) {
        throw error(409,'Harga atau rekening pembayaran telah berubah. Muat ulang halaman; jika sudah transfer, hubungi administrator.');
      }
      const expected = schedule.length === 12 ? settings.yearlyPrice : settings.monthlyPrice;
      if (cents(input.amount) !== cents(expected)) {
        throw error(409,'Nominal tidak sesuai harga yang berlaku. Jika sudah transfer, hubungi administrator.');
      }
    }
    if (confirmed) await lockFeeConfiguration(db);
    let agentId = null;
    if (tenant.referral_code) {
      const { rows } = await db.query("SELECT id FROM admin.agents WHERE referral_code=$1 AND status IN ('active','inactive')", [tenant.referral_code]);
      if (!rows[0]) throw error(503, 'Hubungan agen client tidak valid. Hubungi administrator.');
      agentId = rows[0].id;
    }
    const fee = confirmed ? await feeAllocation(db,agentId,input.amount) :
      { percent:'0',amount:'0.00',supervisorId:null,supervisorPercent:null,supervisorAmount:'0.00' };
    const { rows } = await db.query(`INSERT INTO admin.agent_rental_payments
      (id,request_id,agent_id,product,client_id,client_name,amount,duration_months,fee_percent,fee_amount,
       payment_date,period,payment_reference,note,created_by,status,source,proof_photo,proof_mime,confirmed_by,confirmed_at,subscription_sync_pending,
       supervisor_id,supervisor_fee_percent,supervisor_fee_amount,
       client_owner,client_phone,client_address,client_email)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13,$14,$15,$16,$17,$18,$19,$20,
        CASE WHEN $20::uuid IS NULL THEN NULL ELSE NOW() END,$21,$22,$23,$24,$25,$26,$27,$28)
      ON CONFLICT DO NOTHING RETURNING id,status,duration_months,amount,fee_percent,fee_amount`, [
      masterId,requestId,agentId,product,tenant.id,tenant.name,input.amount,schedule.length,fee.percent,fee.amount,
      input.paymentDate,input.period,input.reference,input.note,createdBy,confirmed ? 'confirmed' : 'pending',
      source,proof.bytes,proof.mime,confirmed ? createdBy : null,confirmed,
      fee.supervisorId,fee.supervisorPercent,fee.supervisorAmount,
      tenant.owner || '',tenant.phone || '',tenant.address || '',tenant.email || ''
    ]);
    if (!rows.length) throw error(409, 'Permintaan atau referensi pembayaran sudah digunakan.');
    for (const [index,entry] of schedule.entries()) {
      await db.query(`INSERT INTO admin.agent_rental_payment_details
        (id,payment_id,amount,payment_date,period,payment_reference)
        VALUES ($1,$2,$3,$4::date,$5,$6)`, [
        crypto.randomUUID(),masterId,entry.amount,entry.paymentDate,entry.period,
        schedule.length === 12 ? `${input.reference}/${String(index+1).padStart(2,'0')}` : input.reference
      ]);
    }
    return rows[0];
  });
}

function registerClientRentalRoutes({ app, registry, pool, product, authenticate, clientId, wrap, getMailTransporter }) {
  const config = product === 'pos'
    ? { table: 'ws_pos.grosir', id: 'grosir_id', name: 'nama_grosir' }
    : { table: 'ws_dist.distributor', id: 'kode_dist', name: 'nama_dist' };
  const client = async req => {
    const tenantId = clientId(req);
    if (tenantId == null) throw error(403, 'Akun belum terhubung ke client.');
    const emailJoin = product === 'pos'
      ? `LEFT JOIN ws_pos.users u ON u.grosir_id=c.grosir_id`
      : `LEFT JOIN ws_dist.users u ON u.dist_id=c.kode_dist`;
    const ownerColumn = product === 'pos' ? 'c.owner' : 'c.owner';
    const phoneColumn = product === 'pos' ? 'c.no_telp' : 'c.no_telp';
    const addressColumn = product === 'pos' ? 'c.alamat' : 'c.alamat';
    const { rows } = await pool.query(`SELECT c.${config.id}::text AS id,c.${config.name} AS name,c.referral_code,
      ${ownerColumn} AS owner,${phoneColumn} AS phone,${addressColumn} AS address,u.email
      FROM ${config.table} c ${emailJoin} WHERE c.${config.id}::text=$1 LIMIT 1`, [String(tenantId)]);
    if (!rows[0]) throw error(404, 'Client tidak ditemukan.');
    return rows[0];
  };
  app.get('/api/rental-payments/settings', authenticate, wrap(async (req,res) => {
    await client(req);
    const settings = await paymentSettings(registry,product);
    res.setHeader('Cache-Control', 'no-store');
    res.json(settings);
  }));
  app.get('/api/rental-payments', authenticate, wrap(async (req, res) => {
    const tenant = await client(req);
    const { rows } = await registry.query(`SELECT id,amount,duration_months,to_char(payment_date,'YYYY-MM-DD') AS payment_date,
      period,payment_reference,note,status,created_at,confirmed_at
      FROM admin.agent_rental_payments WHERE product=$1 AND client_id=$2 ORDER BY created_at DESC,id`,
    [product, tenant.id]);
    res.setHeader('Cache-Control', 'no-store');
    res.json(rows);
  }));
  app.post('/api/rental-payments', authenticate, wrap(async (req, res) => {
    const tenant = await client(req);
    const payment = await createRentalPayment({
      registry,tenant,product,body:req.body,createdBy:req.user.id,source:'client',
      durationMonths:req.body?.durationMonths
    });
    let emailNotificationSent = false;
    try {
      const { transporter, from } = getMailTransporter();
      const appName = product === 'pos' ? 'WS POS' : 'WS Distribusi';
      const delivery = await transporter.sendMail({
        from,
        to: 'ssarifin@gmail.com',
        subject: `Bukti pembayaran ${appName} menunggu konfirmasi`,
        text: [
          `Bukti pembayaran ${appName} telah dikirim dan menunggu konfirmasi Administrator.`,
          `Client: ${tenant.name}`,
          `Nominal: Rp ${payment.amount}`,
          `Durasi: ${payment.duration_months === 12 ? '1 tahun' : '1 bulan'}`,
          `Tanggal pembayaran: ${req.body.paymentDate}`,
          `Periode awal: ${req.body.period}`,
          `Referensi: ${req.body.paymentReference}`,
          `ID pembayaran: ${payment.id}`,
          'Periksa bukti dan lakukan konfirmasi melalui halaman Administrator.'
        ].join('\n')
      });
      if (!delivery.accepted?.length) throw new Error('Server email tidak menerima penerima.');
      emailNotificationSent = true;
    } catch (cause) {
      console.error(`Notifikasi pembayaran ${product} gagal:`, cause.message);
    }
    res.status(201).json({ ...payment, emailNotificationSent });
  }));
}

module.exports = { registerClientRentalRoutes, rentalInput, paymentId, createRentalPayment, lockFeeConfiguration, feeAllocation };
