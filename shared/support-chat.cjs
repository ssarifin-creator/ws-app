'use strict';

function registerClientSupport({ app, registry, pool, product, authenticate, clientId, wrap }) {
  const config = product === 'pos'
    ? { table: 'ws_pos.grosir', id: 'grosir_id', name: 'nama_grosir' }
    : { table: 'ws_dist.distributor', id: 'kode_dist', name: 'nama_dist' };

  app.get('/api/support/thread', authenticate, wrap(async (req, res) => {
    const tenantId = clientId(req);
    if (tenantId == null) return res.status(403).json({ error: 'Akun belum terhubung ke client.' });
    const client = await pool.query(
      `SELECT ${config.name} AS name FROM ${config.table} WHERE ${config.id}::text=$1`,
      [String(tenantId)]
    );
    if (!client.rows.length) return res.status(404).json({ error: 'Client tidak ditemukan.' });
    const thread = await registry.transaction(async db => {
      const result = await db.query(
        `INSERT INTO admin.support_threads(product,client_id,client_name)
         VALUES ($1,$2,$3)
         ON CONFLICT (product,client_id) DO UPDATE SET
           client_name=EXCLUDED.client_name,updated_at=NOW()
         RETURNING id,status,unread_admin,unread_client,last_message_at`,
        [product, String(tenantId), client.rows[0].name]
      );
      await db.query(
        `UPDATE admin.support_messages SET read_at=COALESCE(read_at,NOW())
         WHERE thread_id=$1 AND sender_type='admin' AND read_at IS NULL`,
        [result.rows[0].id]
      );
      await db.query(
        'UPDATE admin.support_threads SET unread_client=0,updated_at=NOW() WHERE id=$1',
        [result.rows[0].id]
      );
      const messages = await db.query(
        `SELECT id,sender_type,sender_id,body,to_char(created_at,'YYYY-MM-DD HH24:MI') AS created_at
         FROM admin.support_messages WHERE thread_id=$1 ORDER BY created_at ASC,id`,
        [result.rows[0].id]
      );
      return { thread: result.rows[0], messages: messages.rows };
    });
    res.json(thread);
  }));

  app.post('/api/support/messages', authenticate, wrap(async (req, res) => {
    const tenantId = clientId(req);
    if (tenantId == null) return res.status(403).json({ error: 'Akun belum terhubung ke client.' });
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (!body || body.length > 2000) return res.status(400).json({ error: 'Pesan wajib diisi maksimal 2000 karakter.' });
    const client = await pool.query(
      `SELECT ${config.name} AS name FROM ${config.table} WHERE ${config.id}::text=$1`,
      [String(tenantId)]
    );
    if (!client.rows.length) return res.status(404).json({ error: 'Client tidak ditemukan.' });
    const message = await registry.transaction(async db => {
      const thread = await db.query(
        `INSERT INTO admin.support_threads(product,client_id,client_name)
         VALUES ($1,$2,$3)
         ON CONFLICT (product,client_id) DO UPDATE SET
           client_name=EXCLUDED.client_name,status='open',updated_at=NOW()
         RETURNING id`,
        [product, String(tenantId), client.rows[0].name]
      );
      const result = await db.query(
        `INSERT INTO admin.support_messages(thread_id,sender_type,sender_id,body)
         VALUES ($1,'client',$2,$3)
         RETURNING id,sender_type,sender_id,body,to_char(created_at,'YYYY-MM-DD HH24:MI') AS created_at`,
        [thread.rows[0].id, String(tenantId), body]
      );
      await db.query(
        `UPDATE admin.support_threads SET unread_admin=unread_admin+1,
         unread_client=0,last_message_at=NOW(),updated_at=NOW(),status='open'
         WHERE id=$1`,
        [thread.rows[0].id]
      );
      return result.rows[0];
    });
    res.status(201).json(message);
  }));
}

module.exports = { registerClientSupport };
