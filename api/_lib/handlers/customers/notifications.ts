import { initDb } from '../../db.js';
import { saveDeviceToken } from '../../notifications.js';

export default async function handler(req: any, res: any) {
  const reqId = `ntf-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('x-request-id', reqId);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const db = await initDb();

  // GET: Fetch notifications for signed-in user / phone / driverId
  if (req.method === 'GET') {
    try {
      const url = new URL(req.url || '/api/customers/notifications', 'http://localhost');
      const emailParam = (url.searchParams.get('email') || req.query?.email || '').toString().trim().toLowerCase();
      const phoneParam = (url.searchParams.get('phone') || req.query?.phone || '').toString().replace(/\D/g, '').slice(-10);
      const userIdParam = (url.searchParams.get('userId') || url.searchParams.get('driverId') || req.query?.userId || req.query?.driverId || '').toString().trim();

      if (!emailParam && !phoneParam && !userIdParam) {
        return res.status(200).json({ success: true, unreadCount: 0, notifications: [] });
      }

      const filters: string[] = [];
      const args: any[] = [];
      if (userIdParam) {
        filters.push(`recipient_id = ?`);
        args.push(userIdParam);
      }
      if (emailParam) {
        filters.push(`LOWER(recipient_email) = ?`);
        args.push(emailParam);
      }
      if (phoneParam && phoneParam.length >= 10) {
        filters.push(`recipient_phone LIKE ?`);
        args.push(`%${phoneParam}`);
      }

      const sql = `
        SELECT * FROM notifications
        WHERE ${filters.join(' OR ')}
        ORDER BY created_at DESC
        LIMIT 30;
      `;
      const result = await db.execute({ sql, args });
      const notifications = result.rows.map((row: any) => ({
        id: String(row.id),
        recipientRole: String(row.recipient_role || 'customer'),
        title: String(row.title),
        body: String(row.body),
        type: String(row.type || 'info'),
        bookingId: row.booking_id ? String(row.booking_id) : undefined,
        link: row.link ? String(row.link) : undefined,
        isRead: Boolean(row.is_read),
        createdAt: String(row.created_at || ''),
      }));

      const unreadCount = notifications.filter((n: any) => !n.isRead).length;
      return res.status(200).json({ success: true, unreadCount, notifications });
    } catch (err: any) {
      console.error(`[API Notifications GET Error ${reqId}]`, err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || 'Failed to fetch notifications.' });
    }
  }

  // POST: Register FCM token OR mark notifications as read
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const { action } = body;

      if (action === 'mark_read') {
        const { notificationId, email, phone, userId, driverId } = body;
        if (notificationId) {
          await db.execute({
            sql: `UPDATE notifications SET is_read = 1 WHERE id = ?;`,
            args: [String(notificationId)],
          });
          return res.status(200).json({ success: true, message: 'Notification marked as read.' });
        }

        const filters: string[] = [];
        const args: any[] = [];
        const cleanUser = (userId || driverId || '').toString().trim();
        const cleanEmail = (email || '').toString().trim().toLowerCase();
        const cleanPhone = (phone || '').toString().replace(/\D/g, '').slice(-10);

        if (cleanUser) {
          filters.push(`recipient_id = ?`);
          args.push(cleanUser);
        }
        if (cleanEmail) {
          filters.push(`LOWER(recipient_email) = ?`);
          args.push(cleanEmail);
        }
        if (cleanPhone && cleanPhone.length >= 10) {
          filters.push(`recipient_phone LIKE ?`);
          args.push(`%${cleanPhone}`);
        }

        if (filters.length > 0) {
          await db.execute({
            sql: `UPDATE notifications SET is_read = 1 WHERE ${filters.join(' OR ')};`,
            args,
          });
        }
        return res.status(200).json({ success: true, message: 'Notifications marked as read.' });
      }

      // Default: register_token
      const token = body.token ? String(body.token).trim() : '';
      if (!token) {
        return res.status(400).json({ success: false, error: 'FCM device token is required.' });
      }

      await saveDeviceToken(db, {
        token,
        role: body.role || 'customer',
        userId: body.userId || body.driverId || '',
        email: body.email || '',
        phone: body.phone || '',
        platform: body.platform || 'android',
      });

      return res.status(200).json({ success: true, message: 'Device notification token registered.' });
    } catch (err: any) {
      console.error(`[API Notifications POST Error ${reqId}]`, err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || 'Failed to save notification action.' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed.' });
}
