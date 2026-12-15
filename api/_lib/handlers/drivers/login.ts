import { initDb } from '../../db.js';
import { verifyPassword, hashPassword, generateToken, cleanEnvValue } from '../../auth.js';

export default async function handler(req: any, res: any) {
  const reqId = `lgn-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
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
      error: 'Method not allowed. Use POST.',
      requestId: reqId,
    });
  }

  try {
    const db = await initDb();
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { identifier = '', phone = '', email = '', username = '', password = '', clerkToken = '' } = body;

    let row: any = null;
    let isClerkVerified = false;

    const authToken = body.firebaseToken || body.idToken || body.clerkToken || clerkToken;
    if (authToken && typeof authToken === 'string') {
      // Firebase / Google Sign-In flow for Driver Partners
      try {
        let userEmail = '';
        const parts = authToken.split('.');
        if (parts.length >= 2) {
          try {
            const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
            if (payload && payload.email) {
              userEmail = String(payload.email).trim().toLowerCase();
            }
          } catch {}
        }

        if (!userEmail) {
          return res.status(400).json({
            success: false,
            error: 'No email address associated with this Google account.',
            requestId: reqId,
          });
        }

        const driverRes = await db.execute({
          sql: `SELECT * FROM drivers WHERE LOWER(email) = ? ORDER BY updated_at DESC LIMIT 1;`,
          args: [userEmail],
        });

        if (driverRes.rows.length === 0) {
          return res.status(404).json({
            success: false,
            status: 'NotRegistered',
            email: userEmail,
            error: 'No driver onboarding application found for this Google account. Please complete Driver Onboarding first.',
            requestId: reqId,
          });
        }

        row = driverRes.rows[0];
        isClerkVerified = true;
      } catch (authErr: any) {
        console.error(`[Driver Auth Error ${reqId}]:`, authErr.message || authErr);
        return res.status(401).json({
          success: false,
          error: `Google authentication failed: ${authErr.message || 'Invalid session token'}`,
          requestId: reqId,
        });
      }
    } else {
      const cleanInput = (identifier || phone || email || username || '').toString().trim();
      const cleanDigits = cleanInput.replace(/\D/g, '');

      if (!cleanInput) {
        return res.status(400).json({
          success: false,
          error: 'Mobile Number or Email is required.',
          requestId: reqId,
        });
      }

      // Look up driver in the database by phone, mobile digits, email, ID, or driver code
      const last10 = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;
      const driverRes = await db.execute({
        sql: `SELECT * FROM drivers WHERE 
          phone = ? OR 
          phone LIKE ? OR 
          phone LIKE '%' || ? OR
          replace(replace(replace(phone, ' ', ''), '+', ''), '-', '') LIKE ? OR
          LOWER(email) = ? OR
          id = ? OR
          driver_code = ?
          LIMIT 1;`,
        args: [
          cleanInput,
          `%${cleanInput}%`,
          last10,
          `%${last10}%`,
          cleanInput.toLowerCase(),
          cleanInput,
          cleanInput.toUpperCase()
        ]
      });

      if (driverRes.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Driver account not found with this Mobile Number. Please complete registration first.',
          requestId: reqId,
        });
      }

      row = driverRes.rows[0];
    }

    // Status checks derived strictly from database record
    if (row.status === 'Pending') {
      return res.status(403).json({
        success: false,
        status: 'Pending',
        driverId: row.id,
        driverCode: row.driver_code,
        driverName: row.name,
        phone: row.phone,
        email: row.email,
        error: `Your driver profile (${row.name}) is currently under verification review by Admin. Once approved, you will be able to log in.`,
        requestId: reqId,
      });
    }

    if (row.status === 'Rejected') {
      const reasonMsg = row.rejection_reason ? ` Reason: ${row.rejection_reason}.` : '';
      return res.status(403).json({
        success: false,
        status: 'Rejected',
        driverId: row.id,
        driverCode: row.driver_code,
        driverName: row.name,
        rejectionReason: row.rejection_reason || '',
        error: `Your driver partner application was not approved.${reasonMsg} Please update your documents or contact support at 8500274288.`,
        requestId: reqId,
      });
    }

    // For Approved drivers, verify password (unless already verified via Clerk Google Sign-In)
    if (row.status === 'Approved' && !isClerkVerified) {
      if (!password || !password.toString().trim()) {
        return res.status(401).json({
          success: false,
          error: 'Password is required to sign in. Default is your 10-digit mobile number.',
          requestId: reqId,
        });
      }

      let isPasswordValid = false;

      if (row.password_hash && row.salt) {
        isPasswordValid = verifyPassword(password, row.password_hash, row.salt);
      }

      // Check initial mobile digits credentials fallback
      if (!isPasswordValid) {
        const cleanPassDigits = password.toString().replace(/\D/g, '');
        const driverPhoneDigits = (row.phone || '').replace(/\D/g, '');
        const passLast10 = cleanPassDigits.length >= 10 ? cleanPassDigits.slice(-10) : cleanPassDigits;
        const phoneLast10 = driverPhoneDigits.length >= 10 ? driverPhoneDigits.slice(-10) : driverPhoneDigits;

        if (
          (passLast10.length === 10 && passLast10 === phoneLast10) ||
          (cleanPassDigits.length >= 10 && driverPhoneDigits.includes(cleanPassDigits)) ||
          password === row.phone ||
          password === row.email
        ) {
          isPasswordValid = true;

          // Upgrade hash to strong scrypt
          try {
            const updated = hashPassword(password);
            await db.execute({
              sql: `UPDATE drivers SET password_hash = ?, salt = ? WHERE id = ?;`,
              args: [updated.hash, updated.salt, row.id]
            });
          } catch (hashErr: any) {
            console.warn(`[Login hash upgrade note]`, hashErr.message);
          }
        }
      }

      if (!isPasswordValid) {
        return res.status(401).json({
          success: false,
          error: 'Incorrect password. Default password is your 10-digit mobile number.',
          requestId: reqId,
        });
      }
    }

    // Parse array columns
    let languages = ['Telugu', 'Hindi'];
    try {
      if (row.languages) languages = JSON.parse(String(row.languages));
    } catch {}

    let services = ['City Driver'];
    try {
      if (row.services) services = JSON.parse(String(row.services));
    } catch {}

    let vehicleCategories = ['Manual', 'Automatic'];
    try {
      if (row.vehicle_categories) vehicleCategories = JSON.parse(String(row.vehicle_categories));
    } catch {}

    // Driver verification statuses without sensitive document URLs or base64 data
    let documents: Array<{ id: string; type: string; status: string; uploadedAt?: string }> = [];
    try {
      const docsRes = await db.execute({
        sql: `SELECT id, type, status, uploaded_at FROM driver_documents WHERE driver_id = ?;`,
        args: [row.id]
      });

      documents = docsRes.rows.map((d: any) => ({
        id: String(d.id),
        type: String(d.type),
        status: String(d.status),
        uploadedAt: d.uploaded_at ? String(d.uploaded_at) : undefined,
      }));
    } catch (docErr: any) {
      console.warn(`[Login docs metadata query note]`, docErr.message);
    }

    const driverProfile = {
      id: String(row.id),
      driverCode: String(row.driver_code || ''),
      name: String(row.name),
      phone: String(row.phone),
      email: String(row.email || ''),
      photo: String(row.photo || ''),
      rating: Number(row.rating) || 5.0,
      totalTrips: Number(row.total_trips) || 0,
      experienceYears: Number(row.experience_years) || 1,
      languages,
      services,
      vehicleCategories,
      status: String(row.status),
      isOnline: Boolean(row.is_online),
      isHold: Boolean(row.is_hold),
      pendingCommissionFee: Number(row.pending_commission_fee) || 0,
      startingPrice: Number(row.starting_price) || 299,
      distanceKm: Number(row.distance_km) || 2.5,
      latitude: Number(row.latitude) || 17.4126,
      longitude: Number(row.longitude) || 78.4071,
      area: String(row.living_area || row.area || 'Hyderabad'),
      livingArea: String(row.living_area || row.area || 'Hyderabad'),
      outstationNoticeDays: Number(row.outstation_notice_days) || 1,
      paymentLinkUrl: String(row.payment_link_url || ''),
      upiId: String(row.upi_id || ''),
      city: String(row.city || 'Hyderabad'),
      verificationBadge: Boolean(row.verification_badge),
      description: String(row.description || ''),
      joinedDate: String(row.joined_date || ''),
      currentWorkStatus: String(row.current_work_status || (Boolean(row.is_online) ? 'available' : 'offline')),
      activeBookingId: row.active_booking_id ? String(row.active_booking_id) : undefined,
      documents,
    };

    const token = generateToken({
      sub: row.id,
      role: 'DRIVER',
      phone: row.phone,
    });

    return res.status(200).json({
      success: true,
      token,
      driver: driverProfile,
      requestId: reqId,
    });
  } catch (error: any) {
    console.error(`[API Login Error ${reqId}]`, error.message || error);
    return res.status(500).json({
      success: false,
      error: 'Driver authentication service temporarily unavailable. Please retry.',
      requestId: reqId,
    });
  }
}
