import crypto from 'crypto';
import type { Client } from '@libsql/client';
import { cleanEnvValue } from './auth.js';

let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

export interface NotificationDispatchInput {
  recipientRole: 'customer' | 'driver' | 'admin';
  recipientId?: string | null;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  title: string;
  body: string;
  type?: string;
  bookingId?: string | null;
  link?: string | null;
}

function normalizePhone10(phone?: string | null): string {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function resolveFirebaseServiceAccount(): {
  projectId: string;
  clientEmail: string;
  privateKey: string;
} | null {
  try {
    const rawJson = cleanEnvValue(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (rawJson && rawJson.startsWith('{')) {
      const parsed = JSON.parse(rawJson);
      if (parsed.client_email && parsed.private_key) {
        return {
          projectId: parsed.project_id || cleanEnvValue(process.env.FIREBASE_PROJECT_ID) || 'localdrivers26',
          clientEmail: String(parsed.client_email),
          privateKey: String(parsed.private_key).replace(/\\n/g, '\n'),
        };
      }
    }

    const clientEmail = cleanEnvValue(process.env.FIREBASE_CLIENT_EMAIL);
    const privateKey = cleanEnvValue(process.env.FIREBASE_PRIVATE_KEY).replace(/\\n/g, '\n');
    const projectId = cleanEnvValue(process.env.FIREBASE_PROJECT_ID) || 'localdrivers26';

    if (clientEmail && privateKey) {
      return { projectId, clientEmail, privateKey };
    }
  } catch (err: any) {
    console.warn('[FCM Config Notice]', err?.message || err);
  }
  return null;
}

async function getFirebaseAccessToken(sa: { clientEmail: string; privateKey: string }): Promise<string | null> {
  if (cachedAccessToken && cachedAccessToken.expiresAtMs > Date.now() + 60_000) {
    return cachedAccessToken.token;
  }

  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: sa.clientEmail,
        sub: sa.clientEmail,
        aud: 'https://oauth2.googleapis.com/token',
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        iat: nowSec,
        exp: nowSec + 3600,
      })
    ).toString('base64url');

    const signature = crypto
      .createSign('RSA-SHA256')
      .update(`${header}.${payload}`)
      .sign(sa.privateKey, 'base64url');

    const assertion = `${header}.${payload}.${signature}`;
    const resp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
    });

    if (!resp.ok) {
      return null;
    }

    const data: any = await resp.json();
    if (!data?.access_token) return null;

    cachedAccessToken = {
      token: String(data.access_token),
      expiresAtMs: Date.now() + Math.max(60, Number(data.expires_in) || 3500) * 1000,
    };
    return cachedAccessToken.token;
  } catch (err: any) {
    console.warn('[FCM OAuth Token Error]', err?.message || err);
    return null;
  }
}

async function sendFcmPushToTokens(
  db: Client,
  tokens: string[],
  input: NotificationDispatchInput
): Promise<number> {
  if (!tokens.length) return 0;

  const sa = resolveFirebaseServiceAccount();
  if (!sa) return 0;

  const accessToken = await getFirebaseAccessToken(sa);
  if (!accessToken) return 0;

  let sentCount = 0;
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.projectId)}/messages:send`;

  for (const token of tokens) {
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token,
            notification: {
              title: input.title,
              body: input.body,
            },
            data: {
              type: String(input.type || 'info'),
              bookingId: String(input.bookingId || ''),
              link: String(input.link || ''),
              title: input.title,
              body: input.body,
            },
            android: {
              priority: 'HIGH',
              notification: {
                channel_id: 'localdrivers_alerts',
                sound: 'default',
              },
            },
          },
        }),
      });

      if (resp.ok) {
        sentCount++;
      } else if (resp.status === 404 || resp.status === 400) {
        const errText = await resp.text().catch(() => '');
        if (errText.includes('UNREGISTERED') || errText.includes('registration-token-not-registered')) {
          await db.execute({ sql: `DELETE FROM device_tokens WHERE token = ?;`, args: [token] }).catch(() => {});
        }
      }
    } catch {}
  }

  return sentCount;
}

/**
 * Persists an in-app notification record in SQLite/Turso and delivers an FCM
 * HTTP v1 push alert to matching registered Android devices when configured.
 * Never throws to avoid blocking booking/trip transactions.
 */
export async function dispatchUserNotification(
  db: Client,
  input: NotificationDispatchInput
): Promise<{ id: string; pushedCount: number }> {
  const id = `ntf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const cleanEmail = input.recipientEmail ? String(input.recipientEmail).trim().toLowerCase() : null;
  const cleanPhone = normalizePhone10(input.recipientPhone) || null;
  const cleanId = input.recipientId ? String(input.recipientId).trim() : null;

  try {
    await db.execute({
      sql: `
        INSERT INTO notifications (
          id, recipient_role, recipient_id, recipient_email, recipient_phone,
          title, body, type, booking_id, link, is_read, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP);
      `,
      args: [
        id,
        input.recipientRole,
        cleanId,
        cleanEmail,
        cleanPhone,
        input.title,
        input.body,
        input.type || 'info',
        input.bookingId || null,
        input.link || null,
      ],
    });

    const conditions: string[] = [];
    const args: any[] = [];
    if (cleanId) {
      conditions.push(`user_id = ?`);
      args.push(cleanId);
    }
    if (cleanEmail) {
      conditions.push(`LOWER(email) = ?`);
      args.push(cleanEmail);
    }
    if (cleanPhone) {
      conditions.push(`phone LIKE ?`);
      args.push(`%${cleanPhone}`);
    }

    if (conditions.length === 0) {
      return { id, pushedCount: 0 };
    }

    const tokenRes = await db.execute({
      sql: `SELECT DISTINCT token FROM device_tokens WHERE (${conditions.join(' OR ')}) LIMIT 15;`,
      args,
    });
    const tokens = tokenRes.rows.map((r: any) => String(r.token)).filter(Boolean);
    const pushedCount = await sendFcmPushToTokens(db, tokens, input);

    return { id, pushedCount };
  } catch (err: any) {
    console.warn('[Notification Dispatch Notice]', err?.message || err);
    return { id, pushedCount: 0 };
  }
}

export async function saveDeviceToken(
  db: Client,
  params: {
    token: string;
    role?: string;
    userId?: string;
    email?: string;
    phone?: string;
    platform?: string;
  }
): Promise<void> {
  const cleanToken = String(params.token || '').trim();
  if (!cleanToken) return;

  const cleanRole = String(params.role || 'customer').trim().toLowerCase();
  const cleanUserId = params.userId ? String(params.userId).trim() : null;
  const cleanEmail = params.email ? String(params.email).trim().toLowerCase() : null;
  const cleanPhone = normalizePhone10(params.phone) || null;
  const cleanPlatform = params.platform ? String(params.platform).trim().toLowerCase() : 'android';

  await db.execute({
    sql: `
      INSERT INTO device_tokens (token, role, user_id, email, phone, platform, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(token) DO UPDATE SET
        role = excluded.role,
        user_id = COALESCE(excluded.user_id, device_tokens.user_id),
        email = COALESCE(excluded.email, device_tokens.email),
        phone = COALESCE(excluded.phone, device_tokens.phone),
        platform = COALESCE(excluded.platform, device_tokens.platform),
        updated_at = CURRENT_TIMESTAMP;
    `,
    args: [cleanToken, cleanRole, cleanUserId, cleanEmail, cleanPhone, cleanPlatform],
  });
}
