import { initDb } from '../../db.js';
import { saveDeviceToken } from '../../notifications.js';
import { resolveRequestActor, normalizePhone10 } from '../../auth.js';

function actorCanAccessTarget(
  actor: Awaited<ReturnType<typeof resolveRequestActor>>,
  target: { userId?: string; email?: string; phone?: string }
): boolean {
  if (actor.role === 'admin') return true;
  if (actor.role === 'driver') {
    const targetId = (target.userId || '').trim();
    const targetPhone10 = normalizePhone10(target.phone || '');
    if (targetId && targetId === actor.driverId) return true;
    if (targetPhone10 && actor.phoneDigits10 && targetPhone10 === actor.phoneDigits10) return true;
    return !targetId && !targetPhone10;
  }
  if (actor.role === 'customer') {
    const targetId = (target.userId || '').trim();
    const targetPhone10 = normalizePhone10(target.phone || '');
    const targetEmail = (target.email || '').trim().toLowerCase();
    if (targetPhone10 && targetPhone10 !== actor.phoneDigits10) return false;
    if (targetId && targetId !== actor.uid) {
      // Allow Firebase OTP customer only for their own uid or matching phone
      if (!targetPhone10 || targetPhone10 !== actor.phoneDigits10) return false;
    }
    if (targetEmail && actor.email && targetEmail !== actor.email) return false;
    return Boolean(
      (targetPhone10 && targetPhone10 === actor.phoneDigits10) ||
      (targetId && targetId === actor.uid) ||
      (!targetPhone10 && !targetId && (!targetEmail || targetEmail === actor.email))
    );
  }
  return false;
}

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

  // GET: Fetch notifications for authenticated user / driver / admin
  if (req.method === 'GET') {
    try {
      const actor = await resolveRequestActor(req);
      if (actor.role === 'anonymous') {
        return res.status(401).json({ success: false, error: 'Unauthorized: Authentication required for notifications.', requestId: reqId });
      }

      const url = new URL(req.url || '/api/customers/notifications', 'http://localhost');
      const emailParam = (url.searchParams.get('email') || req.query?.email || '').toString().trim().toLowerCase();
      const phoneParam = (url.searchParams.get('phone') || req.query?.phone || '').toString().replace(/\D/g, '').slice(-10);
      const userIdParam = (url.searchParams.get('userId') || url.searchParams.get('driverId') || req.query?.userId || req.query?.driverId || '').toString().trim();

      if (!actorCanAccessTarget(actor, { userId: userIdParam, email: emailParam, phone: phoneParam })) {
        return res.status(403).json({ success: false, error: 'Forbidden: Cannot access notifications for another user.', requestId: reqId });
      }

      const effectivePhone = actor.role === 'customer' ? (phoneParam || actor.phoneDigits10) : (actor.role === 'driver' ? (phoneParam || actor.phoneDigits10) : phoneParam);
      const effectiveUserId = actor.role === 'driver' ? (userIdParam || actor.driverId) : (actor.role === 'customer' ? (userIdParam || actor.uid) : userIdParam);

      if (!emailParam && !effectivePhone && !effectiveUserId) {
        return res.status(200).json({ success: true, unreadCount: 0, notifications: [] });
      }

      const filters: string[] = [];
      const args: any[] = [];
      if (effectiveUserId) {
        filters.push(`recipient_id = ?`);
        args.push(effectiveUserId);
      }
      if (emailParam) {
        filters.push(`LOWER(recipient_email) = ?`);
        args.push(emailParam);
      }
      if (effectivePhone && effectivePhone.length >= 10) {
        filters.push(`recipient_phone LIKE ?`);
        args.push(`%${effectivePhone}`);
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

  // POST: Register FCM token OR mark notifications as read (authenticated caller only)
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const actor = await resolveRequestActor(req, body);
      if (actor.role === 'anonymous') {
        return res.status(401).json({ success: false, error: 'Unauthorized: Authentication required.', requestId: reqId });
      }
      const { action } = body;

      if (action === 'mark_read') {
        const { notificationId, email, phone, userId, driverId } = body;
        const cleanUser = (userId || driverId || '').toString().trim();
        const cleanEmail = (email || '').toString().trim().toLowerCase();
        const cleanPhone = (phone || '').toString().replace(/\D/g, '').slice(-10);

        if (notificationId) {
          const nRes = await db.execute({ sql: `SELECT * FROM notifications WHERE id = ? LIMIT 1;`, args: [String(notificationId)] });
          if (nRes.rows.length > 0) {
            const nRow = nRes.rows[0];
            if (!actorCanAccessTarget(actor, {
              userId: nRow.recipient_id ? String(nRow.recipient_id) : undefined,
              email: nRow.recipient_email ? String(nRow.recipient_email) : undefined,
              phone: nRow.recipient_phone ? String(nRow.recipient_phone) : undefined,
            })) {
              return res.status(403).json({ success: false, error: 'Forbidden: Cannot update another user notification.', requestId: reqId });
            }
          }
          await db.execute({
            sql: `UPDATE notifications SET is_read = 1 WHERE id = ?;`,
            args: [String(notificationId)],
          });
          return res.status(200).json({ success: true, message: 'Notification marked as read.' });
        }

        if (!actorCanAccessTarget(actor, { userId: cleanUser, email: cleanEmail, phone: cleanPhone })) {
          return res.status(403).json({ success: false, error: 'Forbidden: Cannot update another user notifications.', requestId: reqId });
        }

        const filters: string[] = [];
        const args: any[] = [];
        const effectiveUser = actor.role === 'driver' ? (cleanUser || actor.driverId) : (actor.role === 'customer' ? (cleanUser || actor.uid) : cleanUser);
        const effectivePhone = actor.role === 'customer' ? (cleanPhone || actor.phoneDigits10) : (actor.role === 'driver' ? (cleanPhone || actor.phoneDigits10) : cleanPhone);

        if (effectiveUser) {
          filters.push(`recipient_id = ?`);
          args.push(effectiveUser);
        }
        if (cleanEmail) {
          filters.push(`LOWER(recipient_email) = ?`);
          args.push(cleanEmail);
        }
        if (effectivePhone && effectivePhone.length >= 10) {
          filters.push(`recipient_phone LIKE ?`);
          args.push(`%${effectivePhone}`);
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

      const authPhone = actor.role === 'admin' ? (body.phone || '') : actor.phoneDigits10;
      const authUserId =
        actor.role === 'driver' ? actor.driverId : actor.role === 'customer' ? actor.uid : (body.userId || body.driverId || '');
      const authRole = actor.role === 'admin' ? (body.role || 'admin') : actor.role;

      await saveDeviceToken(db, {
        token,
        role: authRole,
        userId: authUserId,
        email: body.email || (actor.role === 'customer' ? actor.email || '' : ''),
        phone: authPhone,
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
