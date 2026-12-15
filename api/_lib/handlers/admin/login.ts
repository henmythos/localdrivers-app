import { generateAdminToken, cleanEnvValue, getAuthSecret, normalizePhone10, verifyFirebasePhoneToken, extractBearerOrBodyToken } from '../../auth.js';

export default async function handler(req: any, res: any) {
  const reqId = `adm-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('x-request-id', reqId);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method not allowed. Use POST for administrator authentication.',
      requestId: reqId,
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const configuredAdminUser = cleanEnvValue(process.env.ADMIN_USERNAME);
    const configuredAdminPass = cleanEnvValue(process.env.ADMIN_PASSWORD);
    const configuredAdminPhones = (
      cleanEnvValue(process.env.ADMIN_PHONES) || cleanEnvValue(process.env.ADMIN_PHONE)
    )
      .split(',')
      .map((p) => normalizePhone10(p))
      .filter((p) => p.length === 10);
    const authSecret = getAuthSecret();

    const rawToken = extractBearerOrBodyToken(req, body);

    // 1. Firebase Mobile OTP verification when a Firebase ID token is presented OR ADMIN_PHONE is enforced
    if (rawToken) {
      const phoneCheck = await verifyFirebasePhoneToken(req, body);
      if (!phoneCheck.ok) {
        return res.status(401).json({
          success: false,
          error: phoneCheck.error,
          requestId: reqId,
        });
      }

      if (configuredAdminPhones.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Administrator phone allowlist (ADMIN_PHONE) is not configured on the server.',
          requestId: reqId,
        });
      }

      if (!configuredAdminPhones.includes(phoneCheck.identity.phoneDigits10)) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: This mobile number is not authorized for Administrator access.',
          requestId: reqId,
        });
      }
    } else if (configuredAdminPhones.length > 0 && body.username && body.password) {
      // If ADMIN_PHONE is configured in production, require verified Phone OTP alongside credentials
      return res.status(401).json({
        success: false,
        error: 'Administrator Mobile OTP verification is required along with your User ID and Password.',
        requestId: reqId,
      });
    }

    // 2. Always require explicit Admin User ID + Password (Phone OTP alone never grants Admin access)
    const rawUser = body.username || body.userId || body.user || body.identifier || '';
    const rawPass = body.password || '';

    const cleanUser = String(rawUser).trim().toLowerCase();
    const cleanPass = String(rawPass);

    if (!cleanUser || !cleanPass) {
      return res.status(400).json({
        success: false,
        error: 'Administrator User ID and Password are required.',
        requestId: reqId,
      });
    }

    if (!configuredAdminUser || !configuredAdminPass || !authSecret) {
      console.error(`[Admin Auth Configuration Error ${reqId}]: Server admin credentials or ADMIN_JWT_SECRET missing or unconfigured.`);
      return res.status(500).json({
        success: false,
        error: 'Server authentication configuration error. Administrator credentials or security keys are not properly configured in the server environment.',
        requestId: reqId,
      });
    }

    const isUserMatch = cleanUser === configuredAdminUser.toLowerCase();
    const isPassMatch = cleanPass === configuredAdminPass;

    if (!isUserMatch || !isPassMatch) {
      return res.status(401).json({
        success: false,
        error: 'Invalid administrator credentials.',
        requestId: reqId,
      });
    }

    const token = generateAdminToken(configuredAdminUser);

    return res.status(200).json({
      success: true,
      token,
      admin: {
        username: configuredAdminUser,
        role: 'ADMIN',
      },
      requestId: reqId,
    });
  } catch (err: any) {
    console.error(`[Admin Login Exception ${reqId}]:`, err.message || err);
    return res.status(500).json({
      success: false,
      error: 'Administrator authentication failure.',
      requestId: reqId,
    });
  }
}
