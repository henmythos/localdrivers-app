import { initDb } from '../../db.js';
import { verifyAdminAuth, verifyDriverAuth, verifyFirebasePhoneToken, normalizePhone10 } from '../../auth.js';

async function authorizeDriverMutation(
  req: any,
  body: any,
  db: any,
  targetDriverId: string
): Promise<{ ok: true; actorRole: 'admin' | 'driver' } | { ok: false; status: 401 | 403; error: string }> {
  if (verifyAdminAuth(req)) {
    return { ok: true, actorRole: 'admin' };
  }

  const driverAuth = verifyDriverAuth(req);
  if (driverAuth) {
    if (String(driverAuth.sub) === String(targetDriverId)) {
      return { ok: true, actorRole: 'driver' };
    }
    return { ok: false, status: 403, error: 'Forbidden: You cannot modify another driver profile.' };
  }

  const phoneCheck = await verifyFirebasePhoneToken(req, body);
  if (phoneCheck.ok) {
    const drvRes = await db.execute({ sql: `SELECT id, phone FROM drivers WHERE id = ? LIMIT 1;`, args: [targetDriverId] });
    if (drvRes.rows.length > 0 && normalizePhone10(String(drvRes.rows[0].phone || '')) === phoneCheck.identity.phoneDigits10) {
      return { ok: true, actorRole: 'driver' };
    }
    return { ok: false, status: 403, error: 'Forbidden: Verified mobile number does not match driver profile.' };
  }

  return { ok: false, status: 401, error: 'Unauthorized: Driver authentication required.' };
}

export default async function handler(req: any, res: any) {
  const reqId = `drv-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('x-request-id', reqId);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const db = await initDb();

  // POST: Driver Online/Offline Availability Toggle OR Driving Preferences & Living Area Update
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const { driverId, isOnline, latitude, longitude, action } = body;

      // Update Driving Preferences, Living Area (Neighbourhood), and Outstation Advance Notice Days
      if (action === 'update_preferences') {
        if (!driverId) {
          return res.status(400).json({ success: false, error: 'driverId is required.', requestId: reqId });
        }

        const existingRes = await db.execute({
          sql: `SELECT id, name, phone, area, living_area, experience_years, description, services, vehicle_categories, outstation_notice_days FROM drivers WHERE id = ?;`,
          args: [driverId],
        });
        if (existingRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Driver record not found.', requestId: reqId });
        }

        const authz = await authorizeDriverMutation(req, body, db, String(driverId));
        if (!authz.ok) {
          return res.status(authz.status).json({ success: false, error: authz.error, requestId: reqId });
        }

        const existing = existingRes.rows[0];
        const nextName = body.name && String(body.name).trim() ? String(body.name).trim() : String(existing.name || 'Driver Partner');
        const nextExp = body.experienceYears !== undefined ? Math.max(0, Number(body.experienceYears) || 0) : Number(existing.experience_years || 1);
        const nextDesc = body.description !== undefined ? String(body.description) : String(existing.description || '');
        const nextLivingArea = body.livingArea || body.area ? String(body.livingArea || body.area).trim() : String(existing.living_area || existing.area || 'Hyderabad');
        const nextNoticeDays = body.outstationNoticeDays !== undefined ? Math.max(0, Number(body.outstationNoticeDays) || 0) : Number(existing.outstation_notice_days || 1);
        const nextServicesJson = Array.isArray(body.services) && body.services.length > 0
          ? JSON.stringify(body.services)
          : String(existing.services || '["City Driver"]');
        const nextVehiclesJson = Array.isArray(body.vehicleCategories) && body.vehicleCategories.length > 0
          ? JSON.stringify(body.vehicleCategories)
          : String(existing.vehicle_categories || '["Manual","Automatic"]');

        let prefSql = `
          UPDATE drivers
          SET name = ?,
              experience_years = ?,
              description = ?,
              living_area = ?,
              area = ?,
              outstation_notice_days = ?,
              services = ?,
              vehicle_categories = ?,
              updated_at = CURRENT_TIMESTAMP
        `;
        const prefArgs: any[] = [nextName, nextExp, nextDesc, nextLivingArea, nextLivingArea, nextNoticeDays, nextServicesJson, nextVehiclesJson];

        if (latitude && longitude) {
          prefSql += `, latitude = ?, longitude = ?, last_location_at = ?`;
          prefArgs.push(Number(latitude), Number(longitude), new Date().toISOString());
        }

        prefSql += ` WHERE id = ?;`;
        prefArgs.push(driverId);

        await db.execute({ sql: prefSql, args: prefArgs });

        if (body.documentUpdate && body.documentUpdate.type && body.documentUpdate.url) {
          const docType = String(body.documentUpdate.type);
          const docUrl = String(body.documentUpdate.url);
          const existingDoc = await db.execute({
            sql: `SELECT id FROM driver_documents WHERE driver_id = ? AND type = ? LIMIT 1;`,
            args: [driverId, docType],
          });
          if (existingDoc.rows.length > 0) {
            await db.execute({
              sql: `UPDATE driver_documents SET url = ?, status = 'Under Review', uploaded_at = CURRENT_TIMESTAMP WHERE id = ?;`,
              args: [docUrl, String(existingDoc.rows[0].id)],
            });
          } else {
            const newDocId = `doc-${driverId}-${Date.now()}`;
            await db.execute({
              sql: `INSERT INTO driver_documents (id, driver_id, type, status, url, uploaded_at) VALUES (?, ?, ?, 'Under Review', ?, CURRENT_TIMESTAMP);`,
              args: [newDocId, driverId, docType, docUrl],
            });
          }
        }

        return res.status(200).json({
          success: true,
          driverId,
          name: nextName,
          experienceYears: nextExp,
          description: nextDesc,
          livingArea: nextLivingArea,
          area: nextLivingArea,
          outstationNoticeDays: nextNoticeDays,
          services: JSON.parse(nextServicesJson),
          vehicleCategories: JSON.parse(nextVehiclesJson),
          message: 'Driving preferences and living area updated successfully.',
          requestId: reqId,
        });
      }

      if (!driverId || typeof isOnline !== 'boolean') {
        return res.status(400).json({
          success: false,
          error: 'driverId and isOnline (boolean) are required.',
          requestId: reqId,
        });
      }

      const driverCheck = await db.execute({
        sql: `SELECT id, phone, name, status, is_hold, is_online, current_work_status, active_booking_id FROM drivers WHERE id = ?;`,
        args: [driverId],
      });

      if (driverCheck.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'Driver record not found.',
          requestId: reqId,
        });
      }

      const authz = await authorizeDriverMutation(req, body, db, String(driverId));
      if (!authz.ok) {
        return res.status(authz.status).json({ success: false, error: authz.error, requestId: reqId });
      }

      const driver = driverCheck.rows[0];
      const status = String(driver.status);
      const isHold = Boolean(driver.is_hold);
      const currentWorkStatus = String(driver.current_work_status || 'available');
      const activeBookingId = driver.active_booking_id ? String(driver.active_booking_id) : null;

      // Pending or Rejected drivers cannot become online/bookable
      if (status !== 'Approved' || isHold) {
        return res.status(403).json({
          success: false,
          driverId,
          isOnline: false,
          status,
          isHold,
          error: status === 'Pending'
            ? 'Your driver application is awaiting admin verification. You cannot go online yet.'
            : status === 'Payment Due' || isHold
            ? 'Your profile is on hold or has a pending commission payment. Please clear dues to go online.'
            : 'Your application has been rejected. You cannot go online.',
          requestId: reqId,
        });
      }

      const onlineVal = isOnline ? 1 : 0;
      const nowIso = new Date().toISOString();

      let targetWorkStatus = currentWorkStatus;
      if (currentWorkStatus === 'on_trip') {
        targetWorkStatus = 'on_trip';
      } else {
        targetWorkStatus = isOnline ? 'available' : 'offline';
      }

      let sql = `
        UPDATE drivers 
        SET is_online = ?,
            current_work_status = ?,
            last_online_at = CASE WHEN ? = 1 THEN ? ELSE last_online_at END,
            updated_at = CURRENT_TIMESTAMP
      `;
      const args: any[] = [onlineVal, targetWorkStatus, onlineVal, nowIso];

      if (latitude && longitude) {
        sql += `, latitude = ?, longitude = ?, last_location_at = ? `;
        args.push(latitude, longitude, nowIso);
      }

      sql += ` WHERE id = ?;`;
      args.push(driverId);

      await db.execute({ sql, args });

      const isBookable = onlineVal === 1 && targetWorkStatus !== 'on_trip' && !isHold && status === 'Approved';

      return res.status(200).json({
        success: true,
        driverId,
        isOnline: Boolean(onlineVal),
        status,
        currentWorkStatus: targetWorkStatus,
        activeBookingId,
        isBookable,
        message: currentWorkStatus === 'on_trip' && !isOnline
          ? 'Online preference saved. Active job preserved until trip completion.'
          : isOnline
          ? 'You are now Online and available for bookings.'
          : 'You are now Offline and will not receive booking requests.',
        requestId: reqId,
      });
    } catch (err: any) {
      console.error(`[API Driver Availability Error ${reqId}]`, err.message || err);
      return res.status(500).json({
        success: false,
        error: err.message || 'Server error updating availability.',
        requestId: reqId,
      });
    }
  }

  // GET: Public Customer Discovery & Driver Profile Query (Zero KYC / PII / Financial Leakage)
  if (req.method === 'GET') {
    try {
      const url = new URL(req.url, 'http://localhost');
      const statusParam = url.searchParams.get('status') || req.query?.status;
      const idParam = url.searchParams.get('id') || req.query?.id;
      const isAdminCaller = verifyAdminAuth(req);
      const driverJwt = verifyDriverAuth(req);

      // Non-approved driver queries require Administrator credentials
      if (statusParam && statusParam !== 'Approved' && !isAdminCaller) {
        return res.status(401).json({
          success: false,
          error: 'Unauthorized: Administrator credentials required for non-approved driver queries.',
          requestId: reqId,
        });
      }

      let sql = `
        SELECT 
          id, driver_code, name, phone, email, photo, rating, total_trips,
          experience_years, languages, services, vehicle_categories, status,
          is_online, is_hold, pending_commission_fee, starting_price,
          distance_km, latitude, longitude, area, living_area, outstation_notice_days,
          payment_link_url, upi_id, city, verification_badge,
          description, joined_date, current_work_status, active_booking_id,
          last_online_at, last_location_at
        FROM drivers
        WHERE 1=1
      `;
      const args: any[] = [];

      if (idParam) {
        const cleanCode = String(idParam).replace(/^#/, '');
        sql += ` AND (id = ? OR driver_code = ? OR driver_code = ?)`;
        args.push(idParam, idParam, cleanCode);
        if (!isAdminCaller && !driverJwt) {
          sql += ` AND status = 'Approved'`;
        }
      } else {
        // Public discovery: Approved, NOT on hold, Explicitly Online, and available
        sql += ` AND status = 'Approved' AND is_hold = 0 AND is_online = 1 AND (current_work_status IS NULL OR current_work_status = 'available') AND (active_booking_id IS NULL OR active_booking_id = '')`;
      }

      sql += ` ORDER BY rating DESC;`;

      const driversRes = await db.execute({ sql, args });

      if (idParam && driversRes.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: `Driver profile with ID ${idParam} does not exist.`,
          requestId: reqId,
        });
      }

      const drivers = [];

      for (const row of driversRes.rows) {
        const driverId = String(row.id);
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

        const isPrivilegedOwnerOrAdmin =
          isAdminCaller || (driverJwt && String(driverJwt.sub) === driverId);

        drivers.push({
          id: driverId,
          driverCode: String(row.driver_code || ''),
          name: String(row.name),
          ...(isPrivilegedOwnerOrAdmin
            ? {
                phone: String(row.phone || ''),
                email: String(row.email || ''),
                pendingCommissionFee: Number(row.pending_commission_fee) || 0,
                paymentLinkUrl: String(row.payment_link_url || ''),
                upiId: String(row.upi_id || ''),
                activeBookingId: row.active_booking_id ? String(row.active_booking_id) : null,
              }
            : {
                phone: '',
                email: '',
              }),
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
          startingPrice: Number(row.starting_price) || 299,
          distanceKm: Number(row.distance_km) || 2.5,
          latitude: Number(row.latitude) || 17.4126,
          longitude: Number(row.longitude) || 78.4071,
          area: String(row.living_area || row.area || 'Hyderabad'),
          livingArea: String(row.living_area || row.area || 'Hyderabad'),
          outstationNoticeDays: Number(row.outstation_notice_days) || 1,
          city: String(row.city || 'Hyderabad'),
          verificationBadge: Boolean(row.verification_badge),
          description: String(row.description || ''),
          joinedDate: String(row.joined_date || ''),
          currentWorkStatus: String(row.current_work_status || 'available'),
        });
      }

      // Algorithm: Fair Equal Visibility Rotation on every search refresh (PDF Rule 4)
      // Shuffles active approved drivers so every driver gets equal exposure and fair position rotation
      if (statusParam === 'Approved' && !idParam && drivers.length > 1) {
        for (let i = drivers.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [drivers[i], drivers[j]] = [drivers[j], drivers[i]];
        }
      }

      if (idParam && drivers.length > 0) {
        return res.status(200).json({
          success: true,
          driver: drivers[0],
          requestId: reqId,
        });
      }

      return res.status(200).json({
        success: true,
        count: drivers.length,
        drivers,
        requestId: reqId,
      });
    } catch (error: any) {
      console.error(`[API Drivers Error ${reqId}]`, error.message || error);
      return res.status(500).json({
        success: false,
        error: 'Failed to retrieve drivers from database.',
        requestId: reqId,
      });
    }
  }

  return res.status(405).json({ success: false, error: 'Method not allowed.' });
}
