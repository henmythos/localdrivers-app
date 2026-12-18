import { initDb } from '../../db.js';
import { verifyCustomerOrAdminAuth, normalizePhone10 } from '../../auth.js';

export default async function handler(req: any, res: any) {
  const reqId = `cust-prof-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('x-request-id', reqId);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const db = await initDb();

  // GET: Fetch customer profile using verified Firebase Phone OTP token or Admin JWT
  if (req.method === 'GET') {
    try {
      const authResult = await verifyCustomerOrAdminAuth(req);
      if (!authResult.ok) {
        return res.status(authResult.status).json({ success: false, error: authResult.error, requestId: reqId });
      }

      const url = new URL(req.url, 'http://localhost');
      const rawPhoneParam = url.searchParams.get('phone') || req.query?.phone;
      const phoneParam10 = rawPhoneParam ? normalizePhone10(String(rawPhoneParam)) : '';
      const rawEmailParam = url.searchParams.get('email') || req.query?.email;
      const emailParam = rawEmailParam ? String(rawEmailParam).trim().toLowerCase() : '';

      if (authResult.mode === 'firebase' && phoneParam10 && phoneParam10 !== authResult.identity.phoneDigits10) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Cannot access another customer profile.',
          requestId: reqId,
        });
      }

      const targetPhone10 = authResult.mode === 'firebase' ? authResult.identity.phoneDigits10 : phoneParam10;
      const targetEmail = authResult.mode === 'admin' ? emailParam : '';

      if (!targetPhone10 && !targetEmail) {
        return res.status(400).json({ success: false, error: 'Verified mobile number or email is required.' });
      }

      let sql = `SELECT * FROM customers WHERE 1=0`;
      const args: any[] = [];
      if (targetPhone10) {
        sql += ` OR phone = ? OR replace(replace(replace(phone, ' ', ''), '+', ''), '-', '') LIKE ?`;
        args.push(targetPhone10, `%${targetPhone10}`);
      }
      if (targetEmail) {
        sql += ` OR LOWER(email) = ?`;
        args.push(targetEmail);
      }
      sql += ` LIMIT 1;`;

      const custRes = await db.execute({ sql, args });
      if (custRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'Customer profile not found.' });
      }

      const row = custRes.rows[0];
      const phone = String(row.phone || targetPhone10 || '');
      const rowPhone10 = normalizePhone10(phone);
      const email = row.email ? String(row.email).toLowerCase() : '';

      const statsFilters: string[] = [];
      const statsArgs: any[] = [];
      if (rowPhone10) {
        statsFilters.push(`customer_phone LIKE ?`);
        statsArgs.push(`%${rowPhone10}`);
      }
      if (email) {
        statsFilters.push(`LOWER(customer_email) = ?`);
        statsArgs.push(email);
      }

      let stats: any = {};
      if (statsFilters.length > 0) {
        const statsRes = await db.execute({
          sql: `
            SELECT 
              COUNT(*) as total_bookings,
              COALESCE(SUM(CASE WHEN status = 'Completed' THEN COALESCE(final_fare, estimated_fare, 0) ELSE 0 END), 0) as total_spent,
              SUM(CASE WHEN status IN ('Pending', 'Accepted', 'Driver Arriving', 'In Progress') THEN 1 ELSE 0 END) as active_bookings,
              SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) as completed_bookings,
              SUM(CASE WHEN status = 'Cancelled' THEN 1 ELSE 0 END) as cancelled_bookings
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
          id: String(row.id),
          email: email,
          name: String(row.name || ''),
          phone: phone,
          avatarUrl: String(row.avatar_url || ''),
          city: String(row.city || 'Hyderabad'),
          firebaseUid: row.firebase_uid ? String(row.firebase_uid) : undefined,
          totalBookings: Number(stats.total_bookings) || 0,
          totalSpent: Number(stats.total_spent) || 0,
          activeBookings: Number(stats.active_bookings) || 0,
          completedBookings: Number(stats.completed_bookings) || 0,
          cancelledBookings: Number(stats.cancelled_bookings) || 0,
          createdAt: String(row.created_at || ''),
          updatedAt: String(row.updated_at || ''),
        },
      });
    } catch (err: any) {
      console.error(`[API Customer Profile GET Error ${reqId}]`, err.message || err);
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  // POST: Update customer name / city / optional email (phone derived authoritatively from Firebase token)
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const authResult = await verifyCustomerOrAdminAuth(req, body);
      if (!authResult.ok) {
        return res.status(authResult.status).json({ success: false, error: authResult.error, requestId: reqId });
      }

      const bodyPhone10 = body.phone ? normalizePhone10(String(body.phone)) : '';
      if (authResult.mode === 'firebase' && bodyPhone10 && bodyPhone10 !== authResult.identity.phoneDigits10) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Submitted mobile number does not match your verified OTP mobile number.',
          requestId: reqId,
        });
      }

      const phone10 = authResult.mode === 'firebase' ? authResult.identity.phoneDigits10 : bodyPhone10;
      const bodyEmail = body.email ? String(body.email).trim().toLowerCase() : '';

      if (!phone10 && (authResult.mode !== 'admin' || !bodyEmail)) {
        return res.status(400).json({ success: false, error: 'A verified mobile number is required to update profile.' });
      }

      const cleanName = body.name !== undefined ? String(body.name).trim() : '';
      const cleanCity = body.city !== undefined ? String(body.city).trim() : '';

      if (body.name === undefined && body.city === undefined && body.email === undefined && body.phone === undefined) {
        return res.status(400).json({ success: false, error: 'No fields provided to update.' });
      }

      const firebaseUid = authResult.mode === 'firebase' ? authResult.identity.uid : '';
      const custId = firebaseUid || `cust-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      let existingRes = phone10
        ? await db.execute({
            sql: `SELECT id FROM customers WHERE phone = ? OR replace(replace(replace(phone, ' ', ''), '+', ''), '-', '') LIKE ? LIMIT 1;`,
            args: [phone10, `%${phone10}`],
          })
        : await db.execute({
            sql: `SELECT id FROM customers WHERE LOWER(email) = ? LIMIT 1;`,
            args: [bodyEmail],
          });

      if (existingRes.rows.length > 0) {
        await db.execute({
          sql: `
            UPDATE customers SET
              name = CASE WHEN ? != '' THEN ? ELSE name END,
              city = CASE WHEN ? != '' THEN ? ELSE city END,
              email = CASE WHEN ? != '' THEN ? ELSE email END,
              phone = COALESCE(NULLIF(?, ''), phone),
              firebase_uid = COALESCE(NULLIF(?, ''), firebase_uid),
              updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [
            cleanName,
            cleanName,
            cleanCity,
            cleanCity,
            bodyEmail,
            bodyEmail,
            phone10,
            firebaseUid,
            String(existingRes.rows[0].id),
          ],
        });
      } else {
        await db.execute({
          sql: `
            INSERT INTO customers (id, email, name, phone, city, firebase_uid, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
          `,
          args: [
            custId,
            bodyEmail || null,
            cleanName || null,
            phone10 || null,
            cleanCity || 'Hyderabad',
            firebaseUid || null,
          ],
        });
      }

      return res.status(200).json({ success: true, message: 'Customer profile updated successfully.' });
    } catch (err: any) {
      console.error(`[API Customer Profile POST Error ${reqId}]`, err.message || err);
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed.' });
}
