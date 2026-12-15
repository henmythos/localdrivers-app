import { initDb } from './_lib/db.js';
import { verifyAdminAuth } from './_lib/auth.js';
import { dispatchUserNotification } from './_lib/notifications.js';

// Normalize SQLite 'YYYY-MM-DD HH:MM:SS' (UTC without Z) into valid ISO-8601 UTC string
function toIsoUtc(ts: any): string {
  if (!ts) return '';
  const str = String(ts).trim();
  if (!str) return '';
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str) && !str.endsWith('Z')) {
    return str.replace(' ', 'T') + 'Z';
  }
  return str;
}

// 6-digit alphanumeric Virtual Pickup OTP: 1AB2C3 style (excludes ambiguous characters 0, 1, I, O)
export function generatePickupOtp(): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// 6-digit numeric Virtual End PIN to stop the job and finalize fare
export function generateEndOtp(): string {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

export default async function handler(req: any, res: any) {
  const reqId = `bkg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('x-request-id', reqId);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const db = await initDb();

  // GET: Fetch bookings (Single by id, by phone, by driverId, or admin all)
  if (req.method === 'GET') {
    try {
      const url = new URL(req.url, 'http://localhost');
      const idParam = url.searchParams.get('id') || req.query?.id;
      const phoneParam = url.searchParams.get('phone') || req.query?.phone;
      const emailParam = url.searchParams.get('email') || req.query?.email;
      const driverIdParam = url.searchParams.get('driverId') || req.query?.driverId;
      const isAdmin = verifyAdminAuth(req);

      let sql = `SELECT * FROM bookings WHERE 1=1`;
      const args: any[] = [];

      if (idParam) {
        sql += ` AND id = ?`;
        args.push(idParam);
      } else if (driverIdParam) {
        const cleanCode = String(driverIdParam).replace(/^#/, '');
        sql += ` AND (driver_id = ? OR driver_code = ? OR driver_code = ?)`;
        args.push(driverIdParam, driverIdParam, cleanCode);
      } else if (phoneParam) {
        // Match last 10 digits ignoring spaces, +, -, parentheses
        const cleanDigits = String(phoneParam).replace(/\D/g, '').slice(-10);
        sql += ` AND (customer_phone LIKE ? OR replace(replace(replace(replace(replace(customer_phone, ' ', ''), '+', ''), '-', ''), '(', ''), ')', '') LIKE ?)`;
        args.push(`%${cleanDigits}`, `%${cleanDigits}`);
      } else if (emailParam) {
        const cleanEmail = String(emailParam).trim().toLowerCase();
        sql += ` AND (LOWER(customer_email) = ? OR LOWER(data_json) LIKE ?)`;
        args.push(cleanEmail, `%"customeremail":"${cleanEmail}"%`);
      } else if (!isAdmin) {
        return res.status(401).json({
          success: false,
          error: 'Please specify an id, customer phone, email, or administrator credentials.',
        });
      }

      sql += ` ORDER BY created_at DESC;`;

      const result = await db.execute({ sql, args });
      const bookings = result.rows.map(row => {
        let extraData: any = {};
        try {
          if (row.data_json) extraData = JSON.parse(String(row.data_json));
        } catch {}

        const createdAtIso = toIsoUtc(row.created_at) || new Date().toISOString();
        const updatedAtIso = toIsoUtc(row.updated_at) || createdAtIso;
        const assignedAtIso = extraData.assignedAt ? toIsoUtc(extraData.assignedAt) : createdAtIso;
        const pCoords = extraData.pickupCoords;
        const fallbackMapQuery =
          pCoords && pCoords.latitude && pCoords.longitude
            ? `${Number(pCoords.latitude).toFixed(6)},${Number(pCoords.longitude).toFixed(6)}`
            : encodeURIComponent(String(row.pickup_location || 'Hyderabad'));
        const resolvedPickupMapUrl =
          extraData.pickupMapUrl || `https://www.google.com/maps/search/?api=1&query=${fallbackMapQuery}`;

        // Spread extraData FIRST so authoritative SQL columns always win
        return {
          ...extraData,
          pickupMapUrl: resolvedPickupMapUrl,
          id: String(row.id),
          customerName: String(row.customer_name),
          customerPhone: String(row.customer_phone),
          driverId: String(row.driver_id),
          driverName: String(row.driver_name),
          driverPhone: String(row.driver_phone || ''),
          driverPhoto: String(row.driver_photo || ''),
          driverCode: String(row.driver_code || ''),
          serviceTitle: String(row.service_title),
          status: String(row.status),
          pickupLocation: String(row.pickup_location),
          destinationLocation: String(row.destination_location),
          date: String(row.date || ''),
          time: String(row.time || ''),
          notes: String(row.notes || ''),
          estimatedFare: Number(row.estimated_fare) || 0,
          finalFare: row.final_fare != null ? Number(row.final_fare) : undefined,
          pickupOtp: row.pickup_otp || extraData.pickupOtp || '',
          endOtp: row.end_otp || extraData.endOtp || '',
          cancellationReason: row.cancellation_reason || extraData.cancellationReason || '',
          cancelledBy: row.cancelled_by || extraData.cancelledBy || '',
          cancellationDetails: row.cancellation_details || extraData.cancellationDetails || '',
          commissionFee: row.commission_fee != null ? Number(row.commission_fee) : (extraData.commissionFee != null ? Number(extraData.commissionFee) : 0),
          commissionSettled: Boolean(row.commission_settled || extraData.commissionSettled),
          cashCollected: Boolean(row.cash_collected || extraData.cashCollected),
          cashCollectedAt: row.cash_collected_at || extraData.cashCollectedAt || null,
          paymentMethod: row.payment_method || extraData.paymentMethod || 'cash',
          paymentStatus: row.payment_status || extraData.paymentStatus || 'pending',
          vehicleType: row.vehicle_type || extraData.vehicleType || '',
          vehicleModel: row.vehicle_model || extraData.vehicleModel || '',
          customerEmail: row.customer_email || extraData.customerEmail || '',
          customerId: row.customer_id || extraData.customerId || '',
          tripStartTime: row.trip_start_time ? toIsoUtc(row.trip_start_time) : undefined,
          tripEndTime: row.trip_end_time ? toIsoUtc(row.trip_end_time) : undefined,
          tripDurationMinutes: row.trip_duration_minutes != null ? Number(row.trip_duration_minutes) : undefined,
          waitingDurationMinutes: Number(row.waiting_duration_minutes) || 0,
          startLatitude: row.start_latitude != null ? Number(row.start_latitude) : undefined,
          startLongitude: row.start_longitude != null ? Number(row.start_longitude) : undefined,
          endLatitude: row.end_latitude != null ? Number(row.end_latitude) : undefined,
          endLongitude: row.end_longitude != null ? Number(row.end_longitude) : undefined,
          createdAt: createdAtIso,
          updatedAt: updatedAtIso,
          assignedAt: assignedAtIso,
        };
      });

      if (idParam && bookings.length > 0) {
        return res.status(200).json({ success: true, booking: bookings[0], bookings });
      }

      return res.status(200).json({ success: true, count: bookings.length, bookings });
    } catch (err: any) {
      console.error(`[API Get Bookings Error ${reqId}]`, err.message || err);
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  // POST: Create / Trip Start / Trip Complete
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const { action } = body;

      // 1. ACTION: START TRIP
      if (action === 'start' || action === 'start_trip') {
        const { bookingId, location, otp, pickupOtp } = body;
        if (!bookingId) {
          return res.status(400).json({ success: false, error: 'bookingId is required.' });
        }

        const bkgRes = await db.execute({
          sql: `SELECT * FROM bookings WHERE id = ?`,
          args: [bookingId],
        });

        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }

        const booking = bkgRes.rows[0];
        const bkgDriverId = String(booking.driver_id);

        // Virtual 6-digit alphanumeric Pickup OTP Verification
        const enteredOtp = String(otp || pickupOtp || '').trim().toUpperCase();
        const expectedOtp = String(booking.pickup_otp || '').trim().toUpperCase();
        if (enteredOtp && expectedOtp && enteredOtp !== expectedOtp) {
          return res.status(400).json({
            success: false,
            error: `Invalid Pickup OTP (${enteredOtp}). Please ask the customer for the correct 6-digit Virtual OTP.`,
          });
        }

        const nowIso = new Date().toISOString();
        const startLat = location?.latitude || null;
        const startLon = location?.longitude || null;

        await db.execute({
          sql: `
            UPDATE bookings 
            SET status = 'In Progress',
                trip_start_time = ?,
                start_latitude = ?,
                start_longitude = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [nowIso, startLat, startLon, bookingId],
        });

        await db.execute({
          sql: `
            UPDATE drivers 
            SET current_work_status = 'on_trip',
                active_booking_id = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [bookingId, bkgDriverId],
        });

        await dispatchUserNotification(db, {
          recipientRole: 'customer',
          recipientEmail: booking.customer_email ? String(booking.customer_email) : null,
          recipientPhone: booking.customer_phone ? String(booking.customer_phone) : null,
          title: 'Your Ride Has Started',
          body: `${booking.driver_name || 'Your driver'} verified your OTP and started the trip timer. End PIN: ${booking.end_otp || 'Check app'}.`,
          type: 'trip_started',
          bookingId,
          link: `/bookings/${bookingId}`,
        });

        return res.status(200).json({
          success: true,
          bookingId,
          status: 'In Progress',
          tripStartTime: nowIso,
          driverWorkStatus: 'on_trip',
          endOtp: String(booking.end_otp || ''),
          message: 'Trip started successfully. Authoritative timer active.',
        });
      }

      // 2. ACTION: COMPLETE TRIP
      if (action === 'complete' || action === 'complete_trip') {
        const { bookingId, location, endOtp, endPin } = body;
        if (!bookingId) {
          return res.status(400).json({ success: false, error: 'bookingId is required.' });
        }

        const bkgRes = await db.execute({
          sql: `SELECT * FROM bookings WHERE id = ?`,
          args: [bookingId],
        });

        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }

        const booking = bkgRes.rows[0];
        const bkgDriverId = String(booking.driver_id);

        // Virtual 6-digit numeric End PIN Verification
        const enteredPin = String(endOtp || endPin || '').trim();
        const expectedPin = String(booking.end_otp || '').trim();
        if (enteredPin && expectedPin && enteredPin !== expectedPin) {
          return res.status(400).json({
            success: false,
            error: `Invalid End PIN (${enteredPin}). Please ask customer for the correct 6-digit End PIN to finish trip.`,
          });
        }

        const nowIso = new Date().toISOString();
        const endLat = location?.latitude || null;
        const endLon = location?.longitude || null;
        const startTimeStr = String(booking.trip_start_time || booking.created_at || nowIso);
        const startTimeMs = new Date(startTimeStr).getTime();
        const endTimeMs = new Date(nowIso).getTime();
        const elapsedSeconds = Math.max(0, Math.floor((endTimeMs - startTimeMs) / 1000));
        const durationMinutes = Math.max(1, Math.round(elapsedSeconds / 60));
        const totalHoursExact = elapsedSeconds / 3600;
        const daysElapsed = Math.floor(elapsedSeconds / 86400);

        // Read live authoritative platform fare configuration from app_settings
        let configuredHourly = 200;
        let configuredMinHours = 2;
        let configuredDaily24h = 2000;
        let configuredOutstationDay = 2200;
        let configuredDiscountPct = 10;
        let configuredCommissionPct = 10;
        try {
          const settingsRes = await db.execute(`SELECT key, value FROM app_settings;`);
          const map: Record<string, string> = {};
          for (const r of settingsRes.rows) {
            map[String(r.key)] = String(r.value);
          }
          if (map['hourly_rate']) configuredHourly = Number(map['hourly_rate']) || 200;
          if (map['minimum_hours']) configuredMinHours = Number(map['minimum_hours']) || 2;
          if (map['daily_rate_24h']) configuredDaily24h = Number(map['daily_rate_24h']) || 2000;
          if (map['outstation_rate_per_day']) configuredOutstationDay = Number(map['outstation_rate_per_day']) || 2200;
          if (map['multi_day_discount_percent']) configuredDiscountPct = Number(map['multi_day_discount_percent']) || 10;
          if (map['commission_percent']) configuredCommissionPct = Number(map['commission_percent']) || 10;
        } catch {}

        // Billing calculation adhering to configured pricing policy
        const estimatedFare = Number(booking.estimated_fare) || 299;
        const serviceTitle = String(booking.service_title || 'City Driver');
        const baseHourlyRate = estimatedFare > 2000 ? Math.max(250, configuredHourly) : configuredHourly;
        const minimumHours = serviceTitle === 'Outstation Driver' ? 12 : configuredMinHours;
        const billableHours = Math.max(minimumHours, Math.ceil(totalHoursExact));

        let finalFare = estimatedFare;
        if (daysElapsed >= 1) {
          const dailyRate = serviceTitle === 'Outstation Driver' ? configuredOutstationDay : configuredDaily24h;
          const dailyBase = daysElapsed * dailyRate;
          const remainingHours = Math.max(0, billableHours - daysElapsed * 24);
          let timeCharge = dailyBase + (remainingHours * baseHourlyRate);
          if (daysElapsed >= 2 && configuredDiscountPct > 0) {
            timeCharge = Math.round(timeCharge * (1 - configuredDiscountPct / 100));
          }
          finalFare = Math.max(estimatedFare, timeCharge);
        } else if (billableHours > minimumHours) {
          const calculatedCharge = billableHours * baseHourlyRate;
          finalFare = Math.max(estimatedFare, calculatedCharge);
        }

        // Platform Commission Fee (default 10%, configurable by Admin)
        const commissionFee = Math.round(finalFare * (configuredCommissionPct / 100));

        await db.execute({
          sql: `
            UPDATE bookings 
            SET status = 'Completed',
                trip_end_time = ?,
                trip_duration_minutes = ?,
                final_fare = ?,
                commission_fee = ?,
                end_latitude = ?,
                end_longitude = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [nowIso, durationMinutes, finalFare, commissionFee, endLat, endLon, bookingId],
        });

        // Driver availability restoration & 10% Platform Commission Hold enforcement
        const driverRes = await db.execute({
          sql: `SELECT id, is_online, status, is_hold, pending_commission_fee FROM drivers WHERE id = ?`,
          args: [bkgDriverId],
        });

        let driverIsOnline = false;
        if (driverRes.rows.length > 0) {
          driverIsOnline = Boolean(driverRes.rows[0].is_online);
        }

        // Check for conflicting or upcoming assigned bookings
        const nextBkgRes = await db.execute({
          sql: `SELECT id FROM bookings WHERE driver_id = ? AND status IN ('Assigned', 'Accepted', 'In Progress', 'Pending') AND id != ? LIMIT 1`,
          args: [bkgDriverId, bookingId],
        });

        let nextWorkStatus = 'offline';
        let nextActiveBookingId: string | null = null;
        if (nextBkgRes.rows.length > 0) {
          nextWorkStatus = 'assigned';
          nextActiveBookingId = String(nextBkgRes.rows[0].id);
        } else if (driverIsOnline) {
          nextWorkStatus = 'available';
        }

        await db.execute({
          sql: `
            UPDATE drivers 
            SET current_work_status = ?,
                active_booking_id = ?,
                total_trips = total_trips + 1,
                pending_commission_fee = COALESCE(pending_commission_fee, 0) + ?,
                is_hold = 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [nextWorkStatus, nextActiveBookingId, commissionFee, bkgDriverId],
        });

        await dispatchUserNotification(db, {
          recipientRole: 'customer',
          recipientEmail: booking.customer_email ? String(booking.customer_email) : null,
          recipientPhone: booking.customer_phone ? String(booking.customer_phone) : null,
          title: `Trip Completed • ₹${finalFare}`,
          body: `Your trip with ${booking.driver_name || 'your driver'} is complete. Final fare: ₹${finalFare}.`,
          type: 'trip_completed',
          bookingId,
          link: `/bookings/${bookingId}`,
        });

        return res.status(200).json({
          success: true,
          bookingId,
          status: 'Completed',
          tripDurationMinutes: durationMinutes,
          finalFare,
          commissionFee,
          driverWorkStatus: nextWorkStatus,
          driverIsOnline,
          isHold: true,
          pendingCommissionFee: commissionFee,
          message: 'Trip completed. Final bill calculated. Driver placed on 10% commission hold pending settlement.',
        });
      }

      // 3. ACTION: CONFIRM CASH PAYMENT (Unified Shared State Confirmation)
      if (action === 'confirm_cash' || action === 'collect_cash') {
        const { bookingId } = body;
        if (!bookingId) {
          return res.status(400).json({ success: false, error: 'bookingId is required.' });
        }

        const nowIso = new Date().toISOString();
        await db.execute({
          sql: `
            UPDATE bookings 
            SET cash_collected = 1,
                cash_collected_at = ?,
                payment_status = 'paid',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [nowIso, bookingId],
        });

        return res.status(200).json({
          success: true,
          bookingId,
          cashCollected: true,
          cashCollectedAt: nowIso,
          paymentStatus: 'paid',
          message: 'Cash payment confirmed by driver. Ride fully closed.',
        });
      }

      // 3. ACTION: ACCEPT BOOKING
      if (action === 'accept' || action === 'accept_booking') {
        const { bookingId } = body;
        if (!bookingId) {
          return res.status(400).json({ success: false, error: 'bookingId is required.' });
        }

        const bkgRes = await db.execute({
          sql: `SELECT * FROM bookings WHERE id = ?`,
          args: [bookingId],
        });

        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }

        const booking = bkgRes.rows[0];
        const bkgDriverId = String(booking.driver_id);

        await db.execute({
          sql: `UPDATE bookings SET status = 'Accepted', updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
          args: [bookingId],
        });

        await db.execute({
          sql: `UPDATE drivers SET current_work_status = 'assigned', active_booking_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
          args: [bookingId, bkgDriverId],
        });

        await dispatchUserNotification(db, {
          recipientRole: 'customer',
          recipientEmail: booking.customer_email ? String(booking.customer_email) : null,
          recipientPhone: booking.customer_phone ? String(booking.customer_phone) : null,
          title: 'Driver Accepted Your Ride!',
          body: `${booking.driver_name} (#${booking.driver_code || ''}) accepted your booking and is heading to your pickup point.`,
          type: 'booking_accepted',
          bookingId,
          link: `/bookings/${bookingId}`,
        });

        return res.status(200).json({
          success: true,
          bookingId,
          status: 'Accepted',
          message: 'Booking accepted by driver.',
        });
      }

      // 4. ACTION: PASS / REJECT TO NEXT DRIVER
      if (action === 'pass' || action === 'pass_booking' || action === 'reject') {
        const { bookingId } = body;
        if (!bookingId) {
          return res.status(400).json({ success: false, error: 'bookingId is required.' });
        }

        const bkgRes = await db.execute({
          sql: `SELECT * FROM bookings WHERE id = ?`,
          args: [bookingId],
        });

        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }

        const booking = bkgRes.rows[0];
        if (String(booking.status) !== 'Pending') {
          return res.status(200).json({
            success: true,
            bookingId,
            status: String(booking.status),
            message: 'Booking is no longer pending.',
          });
        }

        const oldDriverId = String(booking.driver_id);
        let extraData: any = {};
        try {
          if (booking.data_json) extraData = JSON.parse(String(booking.data_json));
        } catch {}

        const rejectedDriverIds: string[] = Array.isArray(extraData.rejectedDriverIds)
          ? [...extraData.rejectedDriverIds]
          : [];
        if (!rejectedDriverIds.includes(oldDriverId)) {
          rejectedDriverIds.push(oldDriverId);
        }

        // Find next available online driver excluding all drivers who already passed/rejected
        const excludePlaceholders = rejectedDriverIds.map(() => '?').join(', ');
        const nextDriverRes = await db.execute({
          sql: `
            SELECT id, name, phone, photo, driver_code 
            FROM drivers 
            WHERE status = 'Approved' 
              AND is_online = 1 
              AND is_hold = 0 
              AND (current_work_status IS NULL OR current_work_status = 'available')
              AND id NOT IN (${excludePlaceholders})
            LIMIT 1;
          `,
          args: rejectedDriverIds,
        });

        const nowIso = new Date().toISOString();

        // Release old driver cleanly (preserve offline status if they went offline)
        const oldDrvRes = await db.execute({
          sql: `SELECT is_online, active_booking_id FROM drivers WHERE id = ?`,
          args: [oldDriverId],
        });
        if (oldDrvRes.rows.length > 0 && oldDrvRes.rows[0].active_booking_id === bookingId) {
          const oldNextStatus = Boolean(oldDrvRes.rows[0].is_online) ? 'available' : 'offline';
          await db.execute({
            sql: `UPDATE drivers SET current_work_status = ?, active_booking_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
            args: [oldNextStatus, oldDriverId],
          });
        }

        if (nextDriverRes.rows.length > 0) {
          const nextDrv = nextDriverRes.rows[0];
          const nextDrvId = String(nextDrv.id);
          const updatedDataJson = JSON.stringify({
            ...extraData,
            rejectedDriverIds,
            assignedAt: nowIso,
          });

          await db.execute({
            sql: `
              UPDATE bookings 
              SET driver_id = ?, 
                  driver_name = ?, 
                  driver_phone = ?, 
                  driver_photo = ?, 
                  driver_code = ?, 
                  status = 'Pending',
                  data_json = ?,
                  updated_at = CURRENT_TIMESTAMP 
              WHERE id = ?;
            `,
            args: [
              nextDrvId,
              String(nextDrv.name),
              String(nextDrv.phone),
              String(nextDrv.photo || ''),
              String(nextDrv.driver_code || ''),
              updatedDataJson,
              bookingId,
            ],
          });

          // Reserve next driver
          await db.execute({
            sql: `UPDATE drivers SET current_work_status = 'assigned', active_booking_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
            args: [bookingId, nextDrvId],
          });

          await dispatchUserNotification(db, {
            recipientRole: 'driver',
            recipientId: nextDrvId,
            recipientPhone: String(nextDrv.phone || ''),
            title: `New Ride Request • ₹${booking.estimated_fare || 299}`,
            body: `Pickup: ${booking.pickup_location}. Tap to accept before timeout.`,
            type: 'booking_request',
            bookingId,
            link: '/driver/dashboard',
          });
          await dispatchUserNotification(db, {
            recipientRole: 'customer',
            recipientEmail: booking.customer_email ? String(booking.customer_email) : null,
            recipientPhone: booking.customer_phone ? String(booking.customer_phone) : null,
            title: 'Ride Reassigned to Nearby Driver',
            body: `${nextDrv.name} (#${nextDrv.driver_code || ''}) has been assigned to your booking.`,
            type: 'booking_reassigned',
            bookingId,
            link: `/bookings/${bookingId}`,
          });

          return res.status(200).json({
            success: true,
            reassigned: true,
            bookingId,
            status: 'Pending',
            assignedAt: nowIso,
            newDriverId: nextDrvId,
            message: 'Booking passed to next available driver.',
          });
        }

        // No other online drivers available -> Cancel booking cleanly so it does not ghost-loop on the rejecting driver
        const passReason = String(body.reason || body.cancellationReason || 'Driver passed booking request').trim();
        const cancelledDataJson = JSON.stringify({
          ...extraData,
          rejectedDriverIds,
        });
        await db.execute({
          sql: `UPDATE bookings SET status = 'Cancelled', cancellation_reason = ?, cancelled_by = 'driver', data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
          args: [passReason, cancelledDataJson, bookingId],
        });

        return res.status(200).json({
          success: true,
          reassigned: false,
          bookingId,
          status: 'Cancelled',
          message: 'No other online drivers available right now. Booking was cancelled.',
        });
      }

      // 5. ACTION: CANCEL BOOKING
      if (action === 'cancel' || action === 'cancel_booking') {
        const { bookingId, reason, cancellationReason, cancelledBy, details } = body;
        if (!bookingId) {
          return res.status(400).json({ success: false, error: 'bookingId is required.' });
        }

        const bkgRes = await db.execute({
          sql: `SELECT * FROM bookings WHERE id = ?`,
          args: [bookingId],
        });

        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }

        const booking = bkgRes.rows[0];
        const bkgDriverId = String(booking.driver_id);
        const cleanReason = String(reason || cancellationReason || 'Customer cancelled booking').trim();
        const whoCancelled = String(cancelledBy || 'customer').trim();
        const extraDetails = details ? String(details).trim() : null;

        await db.execute({
          sql: `
            UPDATE bookings 
            SET status = 'Cancelled',
                cancellation_reason = ?,
                cancelled_by = ?,
                cancellation_details = ?,
                updated_at = CURRENT_TIMESTAMP 
            WHERE id = ?;
          `,
          args: [cleanReason, whoCancelled, extraDetails, bookingId],
        });

        // Release driver assignment if this was their active booking
        const driverRes = await db.execute({
          sql: `SELECT id, is_online, active_booking_id FROM drivers WHERE id = ?`,
          args: [bkgDriverId],
        });

        let driverIsOnline = false;
        let activeBkgId = null;
        if (driverRes.rows.length > 0) {
          driverIsOnline = Boolean(driverRes.rows[0].is_online);
          activeBkgId = driverRes.rows[0].active_booking_id;
        }

        if (activeBkgId === bookingId) {
          const targetStatus = driverIsOnline ? 'available' : 'offline';
          await db.execute({
            sql: `UPDATE drivers SET current_work_status = ?, active_booking_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
            args: [targetStatus, bkgDriverId],
          });
        }

        if (whoCancelled === 'customer') {
          await dispatchUserNotification(db, {
            recipientRole: 'driver',
            recipientId: bkgDriverId,
            recipientPhone: booking.driver_phone ? String(booking.driver_phone) : null,
            title: 'Booking Cancelled by Customer',
            body: `Booking ${bookingId} was cancelled (${cleanReason}).`,
            type: 'booking_cancelled',
            bookingId,
            link: '/driver/dashboard',
          });
        } else {
          await dispatchUserNotification(db, {
            recipientRole: 'customer',
            recipientEmail: booking.customer_email ? String(booking.customer_email) : null,
            recipientPhone: booking.customer_phone ? String(booking.customer_phone) : null,
            title: 'Booking Cancelled',
            body: `Booking ${bookingId} was cancelled (${cleanReason}).`,
            type: 'booking_cancelled',
            bookingId,
            link: `/bookings/${bookingId}`,
          });
        }

        return res.status(200).json({
          success: true,
          bookingId,
          status: 'Cancelled',
          message: 'Booking cancelled successfully. Driver released.',
        });
      }

      // 3. DEFAULT: CREATE / ASSIGN BOOKING (Atomic & Race-Safe)
      const {
        driverId,
        driverName: _ignoreDriverName,
        driverPhone: _ignoreDriverPhone,
        driverPhoto: _ignoreDriverPhoto,
        driverCode: _ignoreDriverCode,
        status: _ignoreStatus,
        customerName,
        customerPhone,
        customerEmail,
        customerId,
        serviceTitle,
        pickupLocation,
        destinationLocation,
        date,
        time,
        notes,
        estimatedFare,
        idempotencyKey,
        ...otherDetails
      } = body;

      if (!driverId || !customerPhone || !pickupLocation) {
        return res.status(400).json({
          success: false,
          error: 'Driver ID, customer phone, and pickup location are required.',
        });
      }

      // Safeguard: Check idempotency key
      if (idempotencyKey) {
        const existing = await db.execute({
          sql: `SELECT * FROM bookings WHERE idempotency_key = ?`,
          args: [idempotencyKey],
        });
        if (existing.rows.length > 0) {
          const row = existing.rows[0];
          return res.status(200).json({
            success: true,
            isDuplicate: true,
            booking: {
              id: String(row.id),
              customerName: String(row.customer_name),
              customerPhone: String(row.customer_phone),
              driverId: String(row.driver_id),
              driverName: String(row.driver_name),
              serviceTitle: String(row.service_title),
              status: String(row.status),
              estimatedFare: Number(row.estimated_fare),
            },
          });
        }
      }

      // Validate driver eligibility and perform atomic reservation
      const cleanDriverCode = String(driverId).replace(/^#/, '');
      const driverCheck = await db.execute({
        sql: `SELECT id, name, phone, photo, driver_code, area, living_area, status, is_hold, is_online, current_work_status FROM drivers WHERE id = ? OR driver_code = ? OR driver_code = ? LIMIT 1`,
        args: [driverId, driverId, cleanDriverCode],
      });

      if (driverCheck.rows.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'The requested driver could not be found.',
        });
      }

      const driverRow = driverCheck.rows[0];
      const canonicalDriverId = String(driverRow.id);
      const canonicalDriverCode = String(driverRow.driver_code || '');
      const status = String(driverRow.status);
      const isHold = Boolean(driverRow.is_hold);
      const isOnline = Boolean(driverRow.is_online);
      const workStatus = String(driverRow.current_work_status || 'available');

      if (status !== 'Approved' || isHold) {
        return res.status(409).json({
          success: false,
          error: 'This driver is currently not approved or on hold. Please choose another driver.',
        });
      }

      if (!isOnline) {
        return res.status(409).json({
          success: false,
          error: 'This driver is currently OFFLINE and cannot accept new bookings. Please select an available online driver.',
        });
      }

      if (workStatus === 'on_trip' || workStatus === 'assigned') {
        return res.status(409).json({
          success: false,
          error: 'This driver currently has an active assignment or trip. Please select another available driver.',
        });
      }

      const bookingId = `LD-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

      // Conditional Update: Claim driver atomically (guarantees race safety)
      const claimResult = await db.execute({
        sql: `
          UPDATE drivers 
          SET current_work_status = 'assigned',
              active_booking_id = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ? 
            AND status = 'Approved' 
            AND is_hold = 0 
            AND is_online = 1 
            AND (current_work_status IS NULL OR current_work_status = 'available');
        `,
        args: [bookingId, canonicalDriverId],
      });

      if (claimResult.rowsAffected === 0) {
        return res.status(409).json({
          success: false,
          error: 'Driver assignment conflict: This driver was just booked by another customer. Please select another driver.',
        });
      }

      // Insert booking into database with automatic rollback if insert fails
      const nowIso = new Date().toISOString();
      const pickupOtp = generatePickupOtp();
      const endOtp = generateEndOtp();
      const vehicleType = String(body.vehicleType || otherDetails.vehicleType || 'Sedan');
      const vehicleModel = String(body.vehicleModel || otherDetails.vehicleModel || '');
      const cleanCustomerEmail = customerEmail ? String(customerEmail).trim().toLowerCase() : '';
      const cleanCustomerId = customerId ? String(customerId).trim() : '';
      const driverLivingArea = String(driverRow.living_area || driverRow.area || 'Hyderabad');
      const rawPickupCoords = otherDetails?.pickupCoords;
      const resolvedPickupMapUrl =
        body.pickupMapUrl ||
        otherDetails?.pickupMapUrl ||
        (rawPickupCoords?.latitude && rawPickupCoords?.longitude
          ? `https://www.google.com/maps/search/?api=1&query=${Number(rawPickupCoords.latitude).toFixed(6)},${Number(rawPickupCoords.longitude).toFixed(6)}`
          : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(String(pickupLocation || 'Hyderabad'))}`);

      const dataJson = JSON.stringify({
        ...(otherDetails || {}),
        pickupMapUrl: resolvedPickupMapUrl,
        customerEmail: cleanCustomerEmail || undefined,
        customerId: cleanCustomerId || undefined,
        driverLivingArea,
        pickupOtp,
        endOtp,
        vehicleType,
        vehicleModel,
        assignedAt: nowIso,
      });
      try {
        await db.execute({
          sql: `
            INSERT INTO bookings (
              id, customer_name, customer_phone, driver_id, driver_name,
              driver_phone, driver_photo, driver_code, service_title,
              status, pickup_location, destination_location, date, time,
              notes, estimated_fare, idempotency_key, data_json,
              pickup_otp, end_otp, vehicle_type, vehicle_model,
              customer_email, customer_id,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
          `,
          args: [
            bookingId,
            customerName || 'Customer',
            customerPhone,
            canonicalDriverId,
            String(driverRow.name),
            String(driverRow.phone),
            String(driverRow.photo || ''),
            canonicalDriverCode,
            serviceTitle || 'City Driver',
            pickupLocation,
            destinationLocation || '',
            date || '',
            time || '',
            notes || '',
            Number(estimatedFare) || 299,
            idempotencyKey || bookingId,
            dataJson,
            pickupOtp,
            endOtp,
            vehicleType,
            vehicleModel,
            cleanCustomerEmail || null,
            cleanCustomerId || null,
            nowIso,
            nowIso,
          ],
        });

        // Automatically maintain Customer profile record in database keyed by normalized 10-digit phone
        const cleanCustPhone10 = String(customerPhone || '').replace(/\D/g, '').slice(-10);
        if (cleanCustPhone10.length >= 10 || cleanCustomerEmail) {
          try {
            const existingCust = cleanCustPhone10.length >= 10
              ? await db.execute({
                  sql: `SELECT id FROM customers WHERE phone = ? OR replace(replace(replace(phone, ' ', ''), '+', ''), '-', '') LIKE ? LIMIT 1;`,
                  args: [cleanCustPhone10, `%${cleanCustPhone10}`],
                })
              : await db.execute({
                  sql: `SELECT id FROM customers WHERE LOWER(email) = ? LIMIT 1;`,
                  args: [cleanCustomerEmail],
                });

            if (existingCust.rows.length > 0) {
              await db.execute({
                sql: `
                  UPDATE customers SET
                    name = COALESCE(NULLIF(name, ''), ?),
                    phone = COALESCE(NULLIF(phone, ''), ?),
                    email = COALESCE(email, NULLIF(?, '')),
                    updated_at = CURRENT_TIMESTAMP
                  WHERE id = ?;
                `,
                args: [customerName || 'Customer', cleanCustPhone10 || null, cleanCustomerEmail || '', String(existingCust.rows[0].id)],
              });
            } else {
              const custId = cleanCustomerId || `cust-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              await db.execute({
                sql: `
                  INSERT INTO customers (id, email, name, phone, updated_at)
                  VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP);
                `,
                args: [custId, cleanCustomerEmail || null, customerName || 'Customer', cleanCustPhone10 || null],
              });
            }
          } catch (custErr: any) {
            // Non-blocking for customer sync
          }
        }
      } catch (insertErr: any) {
        // Roll back driver reservation so driver is not stranded in 'assigned'
        try {
          await db.execute({
            sql: `
              UPDATE drivers 
              SET current_work_status = 'available',
                  active_booking_id = NULL,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = ? AND active_booking_id = ?;
            `,
            args: [canonicalDriverId, bookingId],
          });
        } catch (rollbackErr: any) {
          console.error(`[DB Rollback Failed] Driver ${canonicalDriverId} rollback for failed booking ${bookingId}:`, rollbackErr.message);
        }
        throw insertErr;
      }

      // Dispatch push + in-app notification to the assigned Driver
      await dispatchUserNotification(db, {
        recipientRole: 'driver',
        recipientId: canonicalDriverId,
        recipientEmail: driverRow.email ? String(driverRow.email) : null,
        recipientPhone: String(driverRow.phone || ''),
        title: `New Ride Request • ₹${Number(estimatedFare) || 299}`,
        body: `${customerName || 'Customer'} requested ${serviceTitle || 'City Driver'} from ${pickupLocation}.`,
        type: 'booking_request',
        bookingId,
        link: '/driver/dashboard',
      });

      const newBooking = {
        ...(otherDetails || {}),
        id: bookingId,
        customerName: customerName || 'Customer',
        customerPhone,
        customerEmail: cleanCustomerEmail,
        customerId: cleanCustomerId,
        driverId: canonicalDriverId,
        driverName: String(driverRow.name),
        driverPhone: String(driverRow.phone),
        driverPhoto: String(driverRow.photo || ''),
        driverCode: canonicalDriverCode,
        driverLivingArea,
        serviceTitle: serviceTitle || 'City Driver',
        status: 'Pending',
        pickupLocation,
        pickupMapUrl: resolvedPickupMapUrl,
        destinationLocation: destinationLocation || '',
        date: date || '',
        time: time || '',
        notes: notes || '',
        estimatedFare: Number(estimatedFare) || 299,
        pickupOtp,
        endOtp,
        vehicleType,
        vehicleModel,
        paymentMethod: 'cash',
        paymentStatus: 'pending',
        createdAt: nowIso,
        updatedAt: nowIso,
        assignedAt: nowIso,
      };

      return res.status(201).json({
        success: true,
        booking: newBooking,
        message: 'Booking confirmed and driver assigned successfully.',
        requestId: reqId,
      });
    } catch (error: any) {
      console.error(`[API Create Booking Error ${reqId}]`, error.message || error);
      return res.status(500).json({
        success: false,
        error: error.message || 'Failed to process booking on server.',
        requestId: reqId,
      });
    }
  }

  return res.status(405).json({ success: false, error: 'Method not allowed.' });
}
