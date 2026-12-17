import crypto from 'crypto';

export function cleanEnvValue(val?: string): string {
  if (!val || typeof val !== 'string') return '';
  return val.trim().replace(/^["']|["']$/g, '').trim();
}

/**
 * Authoritative JWT secret resolver.
 * Must be configured via ADMIN_JWT_SECRET (or AUTH_SECRET/JWT_SECRET).
 * Enforces a strict minimum of 32 characters (256-bit cryptographic strength).
 * Fails closed by returning an empty string if unconfigured or insufficiently secure.
 * Never uses hardcoded or static fallback keys in production or local environments.
 */
export function getAuthSecret(): string {
  const secret =
    cleanEnvValue(process.env.ADMIN_JWT_SECRET) ||
    cleanEnvValue(process.env.AUTH_SECRET) ||
    cleanEnvValue(process.env.JWT_SECRET);

  if (!secret || secret.length < 32) {
    return '';
  }
  return secret;
}

export function extractAuthHeader(req: any): string | null {
  if (!req) return null;
  if (req.headers) {
    if (typeof req.headers.get === 'function') {
      return req.headers.get('authorization') || req.headers.get('Authorization') || null;
    }
    if (typeof req.headers === 'object') {
      const keys = Object.keys(req.headers);
      for (const k of keys) {
        if (k.toLowerCase() === 'authorization') {
          const val = req.headers[k];
          return Array.isArray(val) ? val[0] : val;
        }
      }
    }
  }
  return null;
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  try {
    const checkHash = crypto.scryptSync(password, salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(checkHash, 'hex'), Buffer.from(hash, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Signs a payload with HMAC-SHA256 to create a tamper-proof JWT.
 * Fails closed if the authoritative server secret is missing or insufficiently secure.
 */
export function signJwt(payload: Record<string, any>, expiresInMs: number = 7 * 24 * 60 * 60 * 1000): string {
  const secret = getAuthSecret();
  if (!secret) {
    throw new Error('Server authentication configuration error: Required ADMIN_JWT_SECRET is missing or insufficiently secure (minimum 32 characters required).');
  }
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + expiresInMs })).toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${claims}`)
    .digest('base64url');
  return `${header}.${claims}.${signature}`;
}

/**
 * Verifies a JWT token with HMAC-SHA256 and checks expiration.
 * Fails closed if the authoritative server secret is missing or insufficiently secure.
 */
export function verifyJwt<T = any>(token: string): T | null {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, claims, signature] = parts;
    const secret = getAuthSecret();
    if (!secret) {
      return null;
    }
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(`${header}.${claims}`)
      .digest('base64url');

    if (signature.length !== expectedSignature.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) {
      return null;
    }

    const decoded = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'));
    if (!decoded.exp || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }

    return decoded as T;
  } catch {
    return null;
  }
}

/**
 * Generate cryptographically signed token for driver sessions
 */
export function generateToken(payload: Record<string, any>): string {
  return signJwt(payload);
}

/**
 * Generate cryptographically signed token for administrator sessions
 */
export function generateAdminToken(username: string): string {
  return signJwt({
    sub: 'admin',
    role: 'ADMIN',
    username,
  });
}

/**
 * Authoritative server-side administrator authorization verification.
 * Strictly requires a valid, server-verified cryptographically signed administrator token.
 * Static tokens, mock headers (e.g. x-admin-auth), and tampered/expired tokens are rejected.
 */
export function verifyAdminAuth(req: any): boolean {
  const authHeader = extractAuthHeader(req);
  if (!authHeader || typeof authHeader !== 'string') return false;

  if (!authHeader.startsWith('Bearer ')) {
    return false;
  }

  const token = authHeader.slice(7).trim();
  if (!token) return false;

  const decoded = verifyJwt<{ role: string; username?: string }>(token);
  if (decoded && decoded.role === 'ADMIN') {
    return true;
  }

  return false;
}

/**
 * Verifies driver authorization from Bearer token
 */
export function verifyDriverAuth(req: any): { sub: string; role: string; phone?: string } | null {
  const authHeader = extractAuthHeader(req);
  if (!authHeader || typeof authHeader !== 'string') return null;

  if (!authHeader.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const decoded = verifyJwt<{ sub: string; role: string; phone?: string }>(token);
  if (decoded && decoded.role === 'DRIVER') {
    return decoded;
  }

  return null;
}

const DEFAULT_FIREBASE_WEB_API_KEY = 'AIzaSyDQL8viVWEqOWQ3P1eVl48v2B9KwtEQIZM';

export interface VerifiedFirebaseIdentity {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  phoneNumber?: string;
  phoneDigits10?: string;
  displayName?: string;
}

export function normalizePhone10(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

/**
 * Verifies a Firebase Auth ID token using Google Identity Toolkit (`accounts:lookup`)
 * against this project's Firebase configuration (`localdrivers26`).
 * Fails closed (returns null) for tampered, expired, wrong-project, or empty tokens.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseIdentity | null> {
  try {
    if (!idToken || typeof idToken !== 'string') return null;
    const trimmed = idToken.trim();
    const parts = trimmed.split('.');
    if (parts.length !== 3) return null;

    let payload: any = null;
    try {
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    const expectedProjectId = cleanEnvValue(process.env.FIREBASE_PROJECT_ID) || cleanEnvValue(process.env.VITE_FIREBASE_PROJECT_ID) || 'localdrivers26';
    const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;
    if (!payload?.aud || String(payload.aud) !== expectedProjectId) {
      return null;
    }
    if (!payload?.iss || String(payload.iss) !== expectedIssuer) {
      return null;
    }
    if (typeof payload?.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
      return null;
    }

    const apiKey =
      cleanEnvValue(process.env.FIREBASE_WEB_API_KEY) ||
      cleanEnvValue(process.env.VITE_FIREBASE_API_KEY) ||
      DEFAULT_FIREBASE_WEB_API_KEY;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: trimmed }),
          signal: controller.signal,
        }
      );

      if (!resp.ok) {
        return null;
      }

      const data: any = await resp.json();
      const user = Array.isArray(data?.users) ? data.users[0] : null;
      if (!user || user.disabled === true) {
        return null;
      }

      const email = user?.email ? String(user.email).trim().toLowerCase() : '';
      const phoneNumber = user?.phoneNumber ? String(user.phoneNumber).trim() : '';
      const phoneDigits10 = normalizePhone10(phoneNumber);

      if (!email && !phoneDigits10) {
        return null;
      }

      return {
        uid: String(user.localId || ''),
        email: email || undefined,
        emailVerified: Boolean(user.emailVerified),
        phoneNumber: phoneNumber || undefined,
        phoneDigits10: phoneDigits10 || undefined,
        displayName: user.displayName ? String(user.displayName) : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export function extractBearerOrBodyToken(req: any, body?: any): string {
  const authHeader = extractAuthHeader(req);
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  if (body && typeof body === 'object') {
    const candidate = body.idToken || body.firebaseToken;
    if (candidate && typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
}

/**
 * Verifies a Firebase Phone Auth ID token and guarantees a verified 10-digit phone number.
 * Never trusts phone numbers submitted directly by the client.
 */
export async function verifyFirebasePhoneToken(
  req: any,
  body?: any
): Promise<{ ok: true; identity: VerifiedFirebaseIdentity & { phoneDigits10: string; phoneNumber: string } } | { ok: false; status: 401; error: string }> {
  const token = extractBearerOrBodyToken(req, body);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: 'Mobile OTP verification required. Please verify your mobile number via OTP.',
    };
  }

  const identity = await verifyFirebaseIdToken(token);
  if (!identity || !identity.phoneDigits10 || identity.phoneDigits10.length < 10) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid or expired Firebase mobile session. Please verify your mobile number with OTP again.',
    };
  }

  return {
    ok: true,
    identity: {
      ...identity,
      phoneDigits10: identity.phoneDigits10,
      phoneNumber: identity.phoneNumber || `+91${identity.phoneDigits10}`,
    },
  };
}

export type CustomerAuthResult =
  | { ok: true; mode: 'admin' }
  | { ok: true; mode: 'firebase'; identity: VerifiedFirebaseIdentity & { phoneDigits10: string; phoneNumber: string } }
  | { ok: false; status: 401; error: string };

/**
 * Authorizes customer profile / sync requests using either a verified Admin JWT
 * or a Firebase Phone ID token verified via Google Identity Toolkit (`accounts:lookup`).
 */
export async function verifyCustomerOrAdminAuth(req: any, body?: any): Promise<CustomerAuthResult> {
  if (verifyAdminAuth(req)) {
    return { ok: true, mode: 'admin' };
  }

  const phoneCheck = await verifyFirebasePhoneToken(req, body);
  if (!phoneCheck.ok) {
    return phoneCheck;
  }

  return { ok: true, mode: 'firebase', identity: phoneCheck.identity };
}

export type RequestActor =
  | { role: 'admin' }
  | { role: 'driver'; driverId: string; phoneDigits10: string }
  | { role: 'customer'; uid: string; phoneDigits10: string; phoneNumber: string; email?: string }
  | { role: 'anonymous' };

/**
 * Resolves the verified caller role from Authorization Bearer token or Firebase token body.
 * Priority: Admin JWT -> Driver JWT -> Firebase Phone Auth ID Token -> anonymous.
 */
export async function resolveRequestActor(req: any, body?: any): Promise<RequestActor> {
  if (verifyAdminAuth(req)) {
    return { role: 'admin' };
  }

  const driverAuth = verifyDriverAuth(req);
  if (driverAuth && driverAuth.sub) {
    return {
      role: 'driver',
      driverId: String(driverAuth.sub),
      phoneDigits10: normalizePhone10(driverAuth.phone || ''),
    };
  }

  const phoneCheck = await verifyFirebasePhoneToken(req, body);
  if (phoneCheck.ok) {
    return {
      role: 'customer',
      uid: phoneCheck.identity.uid,
      phoneDigits10: phoneCheck.identity.phoneDigits10,
      phoneNumber: phoneCheck.identity.phoneNumber,
      email: phoneCheck.identity.email,
    };
  }

  return { role: 'anonymous' };
}

