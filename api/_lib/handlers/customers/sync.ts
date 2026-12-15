import { initDb } from '../../db.js';
import { verifyCustomerOrAdminAuth, normalizePhone10 } from '../../auth.js';

export default async function handler(req: any, res: any) {
  const reqId = `cust-sync-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('x-request-id', reqId);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed. Use POST to sync customer profile.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const authResult = await verifyCustomerOrAdminAuth(req, body);
    if (!authResult.ok) {
      return res.status(authResult.status).json({
        success: false,
        error: authResult.error,
        requestId: reqId,
      });
    }

    const bodyPhone10 = body.phone ? normalizePhone10(String(body.phone)) : '';
    if (authResult.mode === 'firebase' && bodyPhone10 && bodyPhone10 !== authResult.identity.phoneDigits10) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Submitted mobile number does not match verified OTP phone number.',
        requestId: reqId,
      });
    }

    // Authoritative mobile number comes strictly from verified Firebase Phone token
    const cleanPhone = authResult.mode === 'firebase' ? authResult.identity.phoneDigits10 : bodyPhone10;
    const rawEmail = body.email || body.primaryEmail || '';
    const cleanEmail = rawEmail ? String(rawEmail).trim().toLowerCase() : '';

    if (!cleanPhone || cleanPhone.length < 10) {
      if (authResult.mode !== 'admin' || !cleanEmail) {
        return res.status(400).json({ success: false, error: 'A verified 10-digit mobile number is required.' });
      }
    }

    const name = body.name ? String(body.name).trim() : '';
    const avatarUrl = body.avatarUrl ? String(body.avatarUrl).trim() : '';
    const city = body.city ? String(body.city).trim() : 'Hyderabad';
    const firebaseUid =
      (authResult.mode === 'firebase' ? authResult.identity.uid : '') ||
      (body.firebaseUid ? String(body.firebaseUid).trim() : '');
    const custId = firebaseUid || `cust-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const db = await initDb();

    // 1. Find existing customer by verified 10-digit phone (or firebase_uid, or email for admin backfill)
    let existingRow: any = null;
    if (cleanPhone && cleanPhone.length >= 10) {
      const byPhoneRes = await db.execute({
        sql: `
          SELECT * FROM customers
          WHERE phone = ? OR replace(replace(replace(phone, ' ', ''), '+', ''), '-', '') LIKE ?
          ORDER BY updated_at DESC LIMIT 1;
        `,
        args: [cleanPhone, `%${cleanPhone}`],
      });
      if (byPhoneRes.rows.length > 0) existingRow = byPhoneRes.rows[0];
    }
    if (!existingRow && firebaseUid) {
      const byUidRes = await db.execute({
        sql: `SELECT * FROM customers WHERE firebase_uid = ? LIMIT 1;`,
        args: [firebaseUid],
      });
      if (byUidRes.rows.length > 0) existingRow = byUidRes.rows[0];
    }
    if (!existingRow && cleanEmail) {
      const byEmailRes = await db.execute({
        sql: `SELECT * FROM customers WHERE LOWER(email) = ? LIMIT 1;`,
        args: [cleanEmail],
      });
      if (byEmailRes.rows.length > 0) existingRow = byEmailRes.rows[0];
    }

    let authoritativeCustomerId = existingRow ? String(existingRow.id) : custId;

    if (existingRow) {
      await db.execute({
        sql: `
          UPDATE customers SET
            phone = COALESCE(NULLIF(?, ''), phone),
            email = CASE WHEN ? != '' THEN ? ELSE email END,
            name = CASE WHEN ? != '' THEN ? ELSE name END,
            avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END,
            city = CASE WHEN ? != '' THEN ? ELSE city END,
            firebase_uid = COALESCE(NULLIF(?, ''), firebase_uid),
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?;
        `,
        args: [
          cleanPhone,
          cleanEmail,
          cleanEmail,
          name,
          name,
          avatarUrl,
          avatarUrl,
          city,
          city,
          firebaseUid,
          authoritativeCustomerId,
        ],
      });
    } else {
      await db.execute({
        sql: `
          INSERT INTO customers (id, email, name, phone, avatar_url, city, firebase_uid, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        `,
        args: [
          authoritativeCustomerId,
          cleanEmail || null,
          name || null,
          cleanPhone || null,
          avatarUrl || null,
          city,
          firebaseUid || null,
        ],
      });
    }

    // 2. Query authoritative updated customer profile
    const custRes = await db.execute({
      sql: `SELECT * FROM customers WHERE id = ? LIMIT 1;`,
      args: [authoritativeCustomerId],
    });
    const customerRow = custRes.rows[0];

    // 3. Retroactively bind historical phone bookings onto customer_id
    if (cleanPhone && cleanPhone.length >= 10) {
      await db.execute({
        sql: `
          UPDATE bookings
          SET customer_id = COALESCE(customer_id, ?)
          WHERE (customer_phone LIKE ? OR replace(replace(replace(customer_phone, ' ', ''), '+', ''), '-', '') LIKE ?);
        `,
        args: [authoritativeCustomerId, `%${cleanPhone}`, `%${cleanPhone}`],
      });
    }

    // 4. Calculate real-time trip frequency and spend
    const rowEmail = customerRow.email ? String(customerRow.email).trim().toLowerCase() : '';
    const statsFilters: string[] = [];
    const statsArgs: any[] = [];
    if (cleanPhone && cleanPhone.length >= 10) {
      statsFilters.push(`customer_phone LIKE ?`);
      statsArgs.push(`%${cleanPhone}`);
    }
    if (rowEmail) {
      statsFilters.push(`LOWER(customer_email) = ?`);
      statsArgs.push(rowEmail);
    }

    let stats: any = {};
    if (statsFilters.length > 0) {
      const statsRes = await db.execute({
        sql: `
          SELECT 
            COUNT(*) as total_bookings,
            COALESCE(SUM(CASE WHEN status = 'Completed' THEN COALESCE(final_fare, estimated_fare, 0) ELSE 0 END), 0) as total_spent,
            SUM(CASE WHEN status IN ('Pending', 'Accepted', 'Driver Arriving', 'In Progress') THEN 1 ELSE 0 END) as active_bookings
          FROM bookings 
          WHERE ${statsFilters.join(' OR ')}
        `,
        args: statsArgs,
      });
      stats = statsRes.rows[0] || {};
    }

    return res.status(200).json({
      success: true,
      customer: {
        id: String(customerRow.id),
        email: customerRow.email ? String(customerRow.email) : '',
        name: String(customerRow.name || ''),
        phone: String(customerRow.phone || ''),
        avatarUrl: String(customerRow.avatar_url || ''),
        city: String(customerRow.city || 'Hyderabad'),
        firebaseUid: customerRow.firebase_uid ? String(customerRow.firebase_uid) : undefined,
        totalBookings: Number(stats.total_bookings) || 0,
        totalSpent: Number(stats.total_spent) || 0,
        activeBookings: Number(stats.active_bookings) || 0,
        createdAt: String(customerRow.created_at || ''),
        updatedAt: String(customerRow.updated_at || ''),
      },
      requestId: reqId,
    });
  } catch (err: any) {
    console.error(`[API Customer Sync Error ${reqId}]`, err.message || err);
    return res.status(500).json({ success: false, error: err.message });
  }
}
