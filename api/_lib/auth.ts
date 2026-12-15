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
    cleanEnvValue(process.env.JWT_SECRET) ||
    cleanEnvValue(process.env.CLERK_SECRET_KEY);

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
  email: string;
  emailVerified: boolean;
  displayName?: string;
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

    // Quick structural & audience check before remote lookup
    let payload: any = null;
    try {
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    const expectedProjectId = cleanEnvValue(process.env.FIREBASE_PROJECT_ID) || cleanEnvValue(process.env.VITE_FIREBASE_PROJECT_ID) || 'localdrivers26';
    if (payload?.aud && String(payload.aud) !== expectedProjectId) {
      return null;
    }
    if (payload?.exp && typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) {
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
      const email = user?.email ? String(user.email).trim().toLowerCase() : '';
      if (!user || !email) {
        return null;
      }

      return {
        uid: String(user.localId || ''),
        email,
        emailVerified: Boolean(user.emailVerified),
        displayName: user.displayName ? String(user.displayName) : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

