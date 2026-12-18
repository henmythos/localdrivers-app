import { initDb } from './_lib/db.js';
import { verifyAdminAuth, resolveRequestActor, normalizePhone10 } from './_lib/auth.js';
import { dispatchUserNotification } from './_lib/notifications.js';
import {
  loadAppFareSettings,
  buildPricingSnapshotFromSettings,
  calculateTripChargesCore,
  calculateEstimatedFareCore,
  type CorePricingSnapshot,
} from './_lib/billing.js';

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

  // GET: Fetch bookings (Role-Authorized: Admin, Assigned Driver, or Verified OTP Customer)
  if (req.method === 'GET') {
    try {
      const actor = await resolveRequestActor(req);
      if (actor.role === 'anonymous') {
        return res.status(401).json({
          success: false,
          error: 'Authentication required. Please sign in with Mobile OTP to view bookings.',
          requestId: reqId,
        });
      }

      const url = new URL(req.url, 'http://localhost');
      const idParam = url.searchParams.get('id') || req.query?.id;
      const phoneParam = url.searchParams.get('phone') || req.query?.phone;
      const emailParam = url.searchParams.get('email') || req.query?.email;
      const driverIdParam = url.searchParams.get('driverId') || req.query?.driverId;

      let sql = `SELECT * FROM bookings WHERE 1=1`;
      const args: any[] = [];

      if (actor.role === 'driver') {
        if (phoneParam || emailParam) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Drivers cannot query customer booking histories by phone or email.',
            requestId: reqId,
          });
        }
        if (driverIdParam && String(driverIdParam) !== actor.driverId) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Cannot inspect bookings assigned to another driver.',
            requestId: reqId,
          });
        }
        if (idParam) {
          sql += ` AND id = ?`;
          args.push(idParam);
        } else {
          sql += ` AND driver_id = ?`;
          args.push(actor.driverId);
        }
      } else if (actor.role === 'customer') {
        if (driverIdParam) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Customers cannot query driver booking queues.',
            requestId: reqId,
          });
        }
        if (phoneParam) {
          const requestedDigits = normalizePhone10(String(phoneParam));
          if (!requestedDigits || requestedDigits !== actor.phoneDigits10) {
            return res.status(403).json({
              success: false,
              error: 'Forbidden: You can only view bookings for your verified mobile number.',
              requestId: reqId,
            });
          }
        }
        if (emailParam) {
          const requestedEmail = String(emailParam).trim().toLowerCase();
          if (!actor.email || requestedEmail !== actor.email) {
            return res.status(403).json({
              success: false,
              error: 'Forbidden: Email filter does not match your authenticated session.',
              requestId: reqId,
            });
          }
        }

        if (idParam) {
          sql += ` AND id = ?`;
          args.push(idParam);
        } else {
          sql += ` AND (customer_phone LIKE ? OR replace(replace(replace(replace(replace(customer_phone, ' ', ''), '+', ''), '-', ''), '(', ''), ')', '') LIKE ?)`;
          args.push(`%${actor.phoneDigits10}`, `%${actor.phoneDigits10}`);
        }
      } else {
        if (idParam) {
          sql += ` AND id = ?`;
          args.push(idParam);
        } else if (driverIdParam) {
          const cleanCode = String(driverIdParam).replace(/^#/, '');
          sql += ` AND (driver_id = ? OR driver_code = ? OR driver_code = ?)`;
          args.push(driverIdParam, driverIdParam, cleanCode);
        } else if (phoneParam) {
          const cleanDigits = String(phoneParam).replace(/\D/g, '').slice(-10);
          sql += ` AND (customer_phone LIKE ? OR replace(replace(replace(replace(replace(customer_phone, ' ', ''), '+', ''), '-', ''), '(', ''), ')', '') LIKE ?)`;
          args.push(`%${cleanDigits}`, `%${cleanDigits}`);
        } else if (emailParam) {
          const cleanEmail = String(emailParam).trim().toLowerCase();
          sql += ` AND (LOWER(customer_email) = ? OR LOWER(data_json) LIKE ?)`;
          args.push(cleanEmail, `%"customeremail":"${cleanEmail}"%`);
        }
      }

      sql += ` ORDER BY created_at DESC;`;

      const result = await db.execute({ sql, args });
      if (idParam && result.rows.length > 0) {
        const targetRow = result.rows[0];
        if (actor.role === 'driver' && String(targetRow.driver_id) !== actor.driverId) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: This booking is not assigned to you.',
            requestId: reqId,
          });
        }
        if (
          actor.role === 'customer' &&
          normalizePhone10(String(targetRow.customer_phone || '')) !== actor.phoneDigits10
        ) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: This booking belongs to another customer mobile number.',
            requestId: reqId,
          });
        }
      }

      const bookings = result.rows.map(row => {
        let extraData: any = {};
        try {
          if (row.data_json) extraData = JSON.parse(String(row.data_json));
        } catch { }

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

        const rowStatus = String(row.status);
        const hideDriverPhone = actor.role === 'customer' && rowStatus === 'Pending';
        const hideOtpsFromDriver = actor.role === 'driver';
        const hideCustomerOtpsWhilePending = actor.role === 'customer' && (rowStatus === 'Pending' || rowStatus === 'Cancelled');

        // Spread extraData FIRST so authoritative SQL columns always win
        return {
          ...extraData,
          pickupMapUrl: resolvedPickupMapUrl,
          id: String(row.id),
          customerName: String(row.customer_name),
          customerPhone: String(row.customer_phone),
          driverId: String(row.driver_id),
          driverName: String(row.driver_name),
          driverPhone: hideDriverPhone ? '' : String(row.driver_phone || ''),
          driverPhoto: String(row.driver_photo || ''),
          driverCode: String(row.driver_code || ''),
          serviceTitle: String(row.service_title),
          status: rowStatus,
          pickupLocation: String(row.pickup_location),
          destinationLocation: String(row.destination_location),
          date: String(row.date || ''),
          time: String(row.time || ''),
          notes: String(row.notes || ''),
          estimatedFare: Number(row.estimated_fare) || 0,
          finalFare: row.final_fare != null ? Number(row.final_fare) : undefined,
          pickupOtp: (hideOtpsFromDriver || hideCustomerOtpsWhilePending) ? '' : String(row.pickup_otp || extraData.pickupOtp || ''),
          endOtp: (hideOtpsFromDriver || hideCustomerOtpsWhilePending) ? '' : String(row.end_otp || extraData.endOtp || ''),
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
          tripStartedAt: row.trip_start_time ? toIsoUtc(row.trip_start_time) : undefined,
          tripEndTime: row.trip_end_time ? toIsoUtc(row.trip_end_time) : undefined,
          tripCompletedAt: row.trip_end_time ? toIsoUtc(row.trip_end_time) : undefined,
          tripDurationMinutes: row.trip_duration_minutes != null ? Number(row.trip_duration_minutes) : undefined,
          waitingDurationMinutes: Number(row.waiting_duration_minutes) || 0,
          odometerStartKm: row.odometer_start_km != null ? Number(row.odometer_start_km) : extraData.odometerStartKm,
          odometerEndKm: row.odometer_end_km != null ? Number(row.odometer_end_km) : extraData.odometerEndKm,
          actualTraveledKm: row.actual_traveled_km != null ? Number(row.actual_traveled_km) : extraData.actualTraveledKm,
          nightCharges: row.night_charges != null ? Number(row.night_charges) : extraData.nightCharges,
          extraKmCharges: row.extra_km_charges != null ? Number(row.extra_km_charges) : extraData.extraKmCharges,
          disputeFlag: Boolean(row.dispute_flag || extraData.disputeFlag),
          disputeReason: row.dispute_reason ? String(row.dispute_reason) : (extraData.disputeReason || undefined),
          adminCorrectedBy: row.admin_corrected_by ? String(row.admin_corrected_by) : undefined,
          adminCorrectedAt: row.admin_corrected_at ? toIsoUtc(row.admin_corrected_at) : undefined,
          adminCorrectionReason: row.admin_correction_reason ? String(row.admin_correction_reason) : undefined,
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

  // POST: Create / Trip Lifecycle (Strictly Role-Authorized)
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const actor = await resolveRequestActor(req, body);
      if (actor.role === 'anonymous') {
        return res.status(401).json({
          success: false,
          error: 'Unauthorized: Please sign in via Mobile OTP before performing booking actions.',
          requestId: reqId,
        });
      }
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

        if (actor.role !== 'admin' && (actor.role !== 'driver' || actor.driverId !== bkgDriverId)) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Only the assigned driver or administrator can start this trip.',
          });
        }

        // Virtual 6-digit alphanumeric Pickup OTP Verification (strict non-empty check)
        const enteredOtp = String(otp || pickupOtp || '').trim().toUpperCase();
        const expectedOtp = String(booking.pickup_otp || '').trim().toUpperCase();
        if (actor.role !== 'admin' || body.adminOverride !== true) {
          if (!expectedOtp || !enteredOtp || enteredOtp !== expectedOtp) {
            return res.status(400).json({
              success: false,
              error: enteredOtp
                ? `Invalid Pickup OTP (${enteredOtp}). Please ask the customer for the correct 6-digit Virtual OTP.`
                : 'Customer 6-digit Pickup OTP is required to start the trip.',
            });
          }
        }

        const currentStartStatus = String(booking.status);
        if (!['Pending', 'Accepted', 'Driver Arriving'].includes(currentStartStatus)) {
          return res.status(409).json({
            success: false,
            error: `Cannot start trip from status '${currentStartStatus}'.`,
          });
        }

        const nowIso = new Date().toISOString();
        const startLat = location?.latitude || null;
        const startLon = location?.longitude || null;
        const rawOdoStart = body.odometerKm ?? body.odometerStartKm;
        const odometerStartKm =
          rawOdoStart !== undefined && rawOdoStart !== null && Number.isFinite(Number(rawOdoStart)) && Number(rawOdoStart) >= 0
            ? Number(rawOdoStart)
            : null;

        await db.execute({
          sql: `
            UPDATE bookings 
            SET status = 'In Progress',
                trip_start_time = ?,
                start_latitude = ?,
                start_longitude = ?,
                odometer_start_km = COALESCE(?, odometer_start_km),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status IN ('Pending', 'Accepted', 'Driver Arriving');
          `,
          args: [nowIso, startLat, startLon, odometerStartKm, bookingId],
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

        if (actor.role !== 'admin' && (actor.role !== 'driver' || actor.driverId !== bkgDriverId)) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Only the assigned driver (with customer End PIN) or administrator can complete this trip.',
          });
        }

        // Require non-empty End PIN before transitioning (non-admin)
        const enteredPin = String(endOtp || endPin || '').trim();
        const expectedPin = String(booking.end_otp || '').trim();
        if ((actor.role !== 'admin' || body.adminOverride !== true) && !enteredPin) {
          return res.status(400).json({
            success: false,
            error: 'Customer 6-digit End PIN is required to finish trip.',
          });
        }

        const currentCompleteStatus = String(booking.status);
        if (currentCompleteStatus !== 'In Progress' && !(actor.role === 'admin' && body.adminOverride === true)) {
          return res.status(409).json({
            success: false,
            error: `Cannot complete trip from status '${currentCompleteStatus}'. Trip must be In Progress first.`,
          });
        }

        if (actor.role !== 'admin' || body.adminOverride !== true) {
          if (!expectedPin || enteredPin !== expectedPin) {
            return res.status(400).json({
              success: false,
              error: `Invalid End PIN (${enteredPin}). Please ask customer for the correct 6-digit End PIN to finish trip.`,
            });
          }
        }

        const nowIso = new Date().toISOString();
        const endLat = location?.latitude || null;
        const endLon = location?.longitude || null;
        const startTimeStr = String(booking.trip_start_time || booking.created_at || nowIso);
        const startTimeMs = new Date(toIsoUtc(startTimeStr)).getTime();
        const endTimeMs = new Date(nowIso).getTime();

        let extraData: any = {};
        try {
          if (booking.data_json) extraData = JSON.parse(String(booking.data_json));
        } catch { }

        const rawOdoEnd = body.odometerKm ?? body.odometerEndKm;
        const odometerEndKm =
          rawOdoEnd !== undefined && rawOdoEnd !== null && Number.isFinite(Number(rawOdoEnd)) && Number(rawOdoEnd) >= 0
            ? Number(rawOdoEnd)
            : null;
        const odoStartKm = booking.odometer_start_km != null ? Number(booking.odometer_start_km) : null;
        let actualTraveledKm = 0;
        if (odoStartKm != null && odometerEndKm != null && odometerEndKm >= odoStartKm) {
          actualTraveledKm = Number((odometerEndKm - odoStartKm).toFixed(1));
        } else if (body.actualTraveledKm != null && Number(body.actualTraveledKm) > 0) {
          actualTraveledKm = Number(body.actualTraveledKm);
        } else if (extraData.actualTraveledKm && Number(extraData.actualTraveledKm) > 0) {
          actualTraveledKm = Number(extraData.actualTraveledKm);
        }

        // Load live authoritative fare settings & use shared Billing Engine (exact parity with frontend)
        const fareSettings = await loadAppFareSettings(db);
        const estimatedFare = Number(booking.estimated_fare) || 299;
        const serviceTitle = String(booking.service_title || 'City Driver');
        const snapshot: CorePricingSnapshot =
          extraData.pricingSnapshot || buildPricingSnapshotFromSettings(serviceTitle, fareSettings);

        const calc = calculateTripChargesCore(
          {
            serviceTitle,
            estimatedFare,
            tripStartedAt: toIsoUtc(startTimeStr),
            createdAt: toIsoUtc(booking.created_at || nowIso),
            tripCompletedAt: nowIso,
            actualTraveledKm,
            pricingSnapshot: snapshot,
          },
          endTimeMs
        );

        const durationMinutes = Math.max(1, Math.round(calc.elapsedSeconds / 60));
        const finalFare = Math.max(estimatedFare, calc.totalEstimatedOrFinal);

        // Platform Commission Fee (default 10%, configurable by Admin)
        const commissionFee = Math.round(finalFare * (fareSettings.commissionPercent / 100));

        const completeUpdate = await db.execute({
          sql: `
            UPDATE bookings 
            SET status = 'Completed',
                trip_end_time = ?,
                trip_duration_minutes = ?,
                final_fare = ?,
                commission_fee = ?,
                end_latitude = ?,
                end_longitude = ?,
                odometer_end_km = COALESCE(?, odometer_end_km),
                actual_traveled_km = ?,
                night_charges = ?,
                extra_km_charges = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status != 'Completed';
          `,
          args: [
            nowIso,
            durationMinutes,
            finalFare,
            commissionFee,
            endLat,
            endLon,
            odometerEndKm,
            actualTraveledKm,
            calc.nightCharges,
            calc.distanceBasedCharge,
            bookingId,
          ],
        });

        if (completeUpdate.rowsAffected === 0) {
          return res.status(409).json({
            success: false,
            error: 'Booking has already been completed.',
          });
        }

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

        const cashBkgRes = await db.execute({ sql: `SELECT id, driver_id, status FROM bookings WHERE id = ?;`, args: [bookingId] });
        if (cashBkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }
        const cashRow = cashBkgRes.rows[0];
        if (actor.role !== 'admin' && (actor.role !== 'driver' || actor.driverId !== String(cashRow.driver_id))) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Only the assigned driver or administrator can confirm cash collection.',
          });
        }

        if (String(cashRow.status) !== 'Completed') {
          return res.status(409).json({
            success: false,
            error: `Cannot confirm cash collection while trip status is '${cashRow.status}'. Complete the trip first.`,
          });
        }

        const nowIso = new Date().toISOString();
        await db.execute({
          sql: `
            UPDATE bookings 
            SET cash_collected = 1,
                cash_collected_at = COALESCE(cash_collected_at, ?),
                payment_status = 'paid',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status = 'Completed';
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

        if (actor.role !== 'admin' && (actor.role !== 'driver' || actor.driverId !== bkgDriverId)) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Only the assigned driver or administrator can accept this booking.',
          });
        }

        if (String(booking.status) !== 'Pending') {
          return res.status(409).json({
            success: false,
            error: `Cannot accept booking in status '${booking.status}'.`,
          });
        }

        const acceptRes = await db.execute({
          sql: `UPDATE bookings SET status = 'Accepted', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'Pending';`,
          args: [bookingId],
        });
        if (acceptRes.rowsAffected === 0) {
          return res.status(409).json({
            success: false,
            error: 'Booking is no longer Pending and could not be accepted.',
          });
        }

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
        const bkgCustomerPhone10 = normalizePhone10(String(booking.customer_phone || ''));
        const isAllowedToPass =
          actor.role === 'admin' ||
          (actor.role === 'driver' && actor.driverId === String(booking.driver_id)) ||
          (actor.role === 'customer' && bkgCustomerPhone10 === actor.phoneDigits10);
        if (!isAllowedToPass) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: You are not authorized to reassign or pass this booking.',
          });
        }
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
        } catch { }

        const rejectedDriverIds: string[] = Array.isArray(extraData.rejectedDriverIds)
          ? [...extraData.rejectedDriverIds]
          : [];
        if (!rejectedDriverIds.includes(oldDriverId)) {
          rejectedDriverIds.push(oldDriverId);
        }

        // Find next available online driver excluding all drivers who already passed/rejected,
        // filtering for service capability match (e.g. City Driver vs Outstation Driver)
        const excludePlaceholders = rejectedDriverIds.map(() => '?').join(', ');
        const candidatePoolRes = await db.execute({
          sql: `
            SELECT id, name, phone, photo, driver_code, services 
            FROM drivers 
            WHERE status = 'Approved' 
              AND is_online = 1 
              AND is_hold = 0 
              AND (current_work_status IS NULL OR current_work_status = 'available')
              AND id NOT IN (${excludePlaceholders})
            ORDER BY rating DESC
            LIMIT 25;
          `,
          args: rejectedDriverIds,
        });

        const requiredService = String(booking.service_title || 'City Driver');
        const nextDriverRow = candidatePoolRes.rows.find((d: any) => {
          try {
            const parsedServices = d.services ? JSON.parse(String(d.services)) : ['City Driver'];
            return Array.isArray(parsedServices) && parsedServices.includes(requiredService);
          } catch {
            return requiredService === 'City Driver';
          }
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
            sql: `UPDATE drivers SET current_work_status = ?, active_booking_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND active_booking_id = ?;`,
            args: [oldNextStatus, oldDriverId, bookingId],
          });
        }

        let claimedNextDrv: any = null;
        if (nextDriverRow) {
          const claimNextRes = await db.execute({
            sql: `
              UPDATE drivers 
              SET current_work_status = 'assigned', active_booking_id = ?, updated_at = CURRENT_TIMESTAMP 
              WHERE id = ? AND status = 'Approved' AND is_online = 1 AND is_hold = 0 AND (current_work_status IS NULL OR current_work_status = 'available');
            `,
            args: [bookingId, String(nextDriverRow.id)],
          });
          if (claimNextRes.rowsAffected > 0) {
            claimedNextDrv = nextDriverRow;
          }
        }

        if (claimedNextDrv) {
          const nextDrv = claimedNextDrv;
          const nextDrvId = String(nextDrv.id);
          const rejectedJson = JSON.stringify(rejectedDriverIds);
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
                  rejected_driver_ids = ?,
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
              rejectedJson,
              updatedDataJson,
              bookingId,
            ],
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
          sql: `UPDATE bookings SET status = 'Cancelled', cancellation_reason = ?, cancelled_by = 'driver', rejected_driver_ids = ?, data_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
          args: [passReason, JSON.stringify(rejectedDriverIds), cancelledDataJson, bookingId],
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
        const bkgCustomerPhone10 = normalizePhone10(String(booking.customer_phone || ''));
        const isAllowedToCancel =
          actor.role === 'admin' ||
          (actor.role === 'driver' && actor.driverId === bkgDriverId) ||
          (actor.role === 'customer' && bkgCustomerPhone10 === actor.phoneDigits10);
        if (!isAllowedToCancel) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: You are not authorized to cancel this booking.',
          });
        }
        if (String(booking.status) === 'Completed' && actor.role !== 'admin') {
          return res.status(409).json({
            success: false,
            error: 'Completed rides cannot be cancelled.',
          });
        }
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

      // 6. ACTION: RAISE DISPUTE (Customer, Driver, or Admin)
      if (action === 'raise_dispute') {
        const { bookingId, reason } = body;
        if (!bookingId || !reason || !String(reason).trim()) {
          return res.status(400).json({ success: false, error: 'bookingId and dispute reason are required.' });
        }
        const bkgRes = await db.execute({ sql: `SELECT * FROM bookings WHERE id = ?;`, args: [bookingId] });
        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }
        const booking = bkgRes.rows[0];
        const bkgCustomerPhone10 = normalizePhone10(String(booking.customer_phone || ''));
        const allowedDispute =
          actor.role === 'admin' ||
          (actor.role === 'driver' && actor.driverId === String(booking.driver_id)) ||
          (actor.role === 'customer' && bkgCustomerPhone10 === actor.phoneDigits10);
        if (!allowedDispute) {
          return res.status(403).json({ success: false, error: 'Forbidden: Not authorized to flag this booking.' });
        }

        const cleanDisputeReason = String(reason).trim();
        await db.execute({
          sql: `
            UPDATE bookings
            SET dispute_flag = 1,
                dispute_reason = ?,
                status = CASE WHEN status = 'Completed' THEN 'Disputed' ELSE status END,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [cleanDisputeReason, bookingId],
        });

        return res.status(200).json({
          success: true,
          bookingId,
          disputeFlag: true,
          disputeReason: cleanDisputeReason,
          message: 'Dispute recorded and escalated to platform operations.',
        });
      }

      // 7. ACTION: ADMIN TRIP CORRECTION (Persisted in Turso)
      if (action === 'admin_correct') {
        if (actor.role !== 'admin') {
          return res.status(403).json({ success: false, error: 'Forbidden: Administrator privileges required.' });
        }
        const { bookingId, changes = {}, reason = 'Administrative correction' } = body;
        if (!bookingId) {
          return res.status(400).json({ success: false, error: 'bookingId is required.' });
        }
        const bkgRes = await db.execute({ sql: `SELECT * FROM bookings WHERE id = ?;`, args: [bookingId] });
        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }
        const existing = bkgRes.rows[0];
        const nextStatus = changes.status ? String(changes.status) : String(existing.status);
        const nextFinalFare =
          changes.finalFare !== undefined && changes.finalFare !== null
            ? Number(changes.finalFare)
            : (existing.final_fare != null ? Number(existing.final_fare) : null);
        const nextCommission =
          nextFinalFare != null ? Math.round(nextFinalFare * 0.10) : Number(existing.commission_fee || 0);
        const nextPickup = changes.pickupLocation ? String(changes.pickupLocation) : String(existing.pickup_location);
        const nextDest = changes.destinationLocation !== undefined ? String(changes.destinationLocation) : String(existing.destination_location);
        const nextNotes = changes.notes !== undefined ? String(changes.notes) : String(existing.notes || '');
        const adminWho = process.env.ADMIN_USERNAME?.trim() || 'Admin';
        const correctedAtIso = new Date().toISOString();

        await db.execute({
          sql: `
            UPDATE bookings
            SET status = ?,
                final_fare = ?,
                commission_fee = ?,
                pickup_location = ?,
                destination_location = ?,
                notes = ?,
                dispute_flag = CASE WHEN ? = 'Completed' THEN 0 ELSE dispute_flag END,
                admin_corrected_by = ?,
                admin_corrected_at = ?,
                admin_correction_reason = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `,
          args: [
            nextStatus,
            nextFinalFare,
            nextCommission,
            nextPickup,
            nextDest,
            nextNotes,
            nextStatus,
            adminWho,
            correctedAtIso,
            String(reason).trim(),
            bookingId,
          ],
        });

        // If status changed to Completed or Cancelled, ensure active_booking_id on driver is released if pointing here
        if (nextStatus === 'Completed' || nextStatus === 'Cancelled') {
          const dRes = await db.execute({ sql: `SELECT is_online, active_booking_id FROM drivers WHERE id = ?;`, args: [String(existing.driver_id)] });
          if (dRes.rows.length > 0 && String(dRes.rows[0].active_booking_id) === String(bookingId)) {
            const availStatus = Boolean(dRes.rows[0].is_online) ? 'available' : 'offline';
            await db.execute({
              sql: `UPDATE drivers SET current_work_status = ?, active_booking_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
              args: [availStatus, String(existing.driver_id)],
            });
          }
        }

        return res.status(200).json({
          success: true,
          bookingId,
          status: nextStatus,
          finalFare: nextFinalFare,
          commissionFee: nextCommission,
          adminCorrectedBy: adminWho,
          adminCorrectedAt: correctedAtIso,
          adminCorrectionReason: String(reason).trim(),
          message: `Administrative correction saved for booking ${bookingId}.`,
        });
      }

      // 8. ACTION: ADMIN MANUAL DRIVER REASSIGNMENT (Atomic & Persisted)
      if (action === 'admin_reassign') {
        if (actor.role !== 'admin') {
          return res.status(403).json({ success: false, error: 'Forbidden: Administrator privileges required.' });
        }
        const { bookingId, newDriverId } = body;
        if (!bookingId || !newDriverId) {
          return res.status(400).json({ success: false, error: 'bookingId and newDriverId are required.' });
        }
        const bkgRes = await db.execute({ sql: `SELECT * FROM bookings WHERE id = ?;`, args: [bookingId] });
        if (bkgRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Booking not found.' });
        }
        const booking = bkgRes.rows[0];
        if (!['Pending', 'Accepted', 'Driver Arriving'].includes(String(booking.status))) {
          return res.status(409).json({ success: false, error: `Cannot reassign booking in status '${booking.status}'.` });
        }

        const newDrvRes = await db.execute({
          sql: `SELECT id, name, phone, photo, driver_code, status, is_hold FROM drivers WHERE id = ? LIMIT 1;`,
          args: [newDriverId],
        });
        if (newDrvRes.rows.length === 0) {
          return res.status(404).json({ success: false, error: 'Target driver not found.' });
        }
        const targetDrv = newDrvRes.rows[0];
        if (String(targetDrv.status) !== 'Approved' || Boolean(targetDrv.is_hold)) {
          return res.status(409).json({ success: false, error: 'Target driver must be Approved and not on Hold.' });
        }

        const claimTarget = await db.execute({
          sql: `UPDATE drivers SET current_work_status = 'assigned', active_booking_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND (current_work_status IS NULL OR current_work_status = 'available' OR active_booking_id = ?);`,
          args: [bookingId, String(targetDrv.id), bookingId],
        });
        if (claimTarget.rowsAffected === 0) {
          return res.status(409).json({ success: false, error: 'Target driver is currently busy on another active trip.' });
        }

        const oldDriverId = String(booking.driver_id);
        if (oldDriverId !== String(targetDrv.id)) {
          const oldDrv = await db.execute({ sql: `SELECT is_online, active_booking_id FROM drivers WHERE id = ?;`, args: [oldDriverId] });
          if (oldDrv.rows.length > 0 && String(oldDrv.rows[0].active_booking_id) === String(bookingId)) {
            const oldState = Boolean(oldDrv.rows[0].is_online) ? 'available' : 'offline';
            await db.execute({
              sql: `UPDATE drivers SET current_work_status = ?, active_booking_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
              args: [oldState, oldDriverId],
            });
          }
        }

        await db.execute({
          sql: `UPDATE bookings SET driver_id = ?, driver_name = ?, driver_phone = ?, driver_photo = ?, driver_code = ?, status = 'Pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
          args: [
            String(targetDrv.id),
            String(targetDrv.name),
            String(targetDrv.phone),
            String(targetDrv.photo || ''),
            String(targetDrv.driver_code || ''),
            bookingId,
          ],
        });

        await dispatchUserNotification(db, {
          recipientRole: 'driver',
          recipientId: String(targetDrv.id),
          recipientPhone: String(targetDrv.phone || ''),
          title: `Assigned by Admin • ₹${booking.estimated_fare || 400}`,
          body: `Pickup: ${booking.pickup_location}. Open Dashboard to accept.`,
          type: 'booking_request',
          bookingId,
          link: '/driver/dashboard',
        });

        return res.status(200).json({
          success: true,
          bookingId,
          driverId: String(targetDrv.id),
          driverName: String(targetDrv.name),
          status: 'Pending',
          message: `Booking ${bookingId} reassigned to ${targetDrv.name}.`,
        });
      }

      // 3. DEFAULT: CREATE / ASSIGN BOOKING (Atomic & Race-Safe, Verified Customer or Admin)
      if (actor.role === 'driver') {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Driver tokens cannot create customer bookings.',
        });
      }

      const {
        driverId,
        driverName: _ignoreDriverName,
        driverPhone: _ignoreDriverPhone,
        driverPhoto: _ignoreDriverPhoto,
        driverCode: _ignoreDriverCode,
        status: _ignoreStatus,
        customerName,
        customerPhone: rawCustomerPhone,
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

      let customerPhone = String(rawCustomerPhone || '').trim();
      if (actor.role === 'customer') {
        const bodyPhone10 = normalizePhone10(customerPhone);
        if (bodyPhone10 && bodyPhone10 !== actor.phoneDigits10) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Booking mobile number must match your verified OTP mobile number.',
          });
        }
        customerPhone = actor.phoneDigits10;
      }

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

      const resolvedServiceTitle = String(serviceTitle || 'City Driver');
      const fareSettings = await loadAppFareSettings(db);
      const pricingSnapshot = buildPricingSnapshotFromSettings(resolvedServiceTitle, fareSettings);
      const minHours =
        resolvedServiceTitle === 'Outstation Driver'
          ? Math.max(12, fareSettings.minimumHours)
          : fareSettings.minimumHours;
      const minBaseFare =
        resolvedServiceTitle === 'Outstation Driver'
          ? Math.min(fareSettings.outstationRatePerDay, Math.round(minHours * fareSettings.hourlyRate))
          : Math.round(minHours * fareSettings.hourlyRate);

      let authoritativeEstimatedFare = Math.max(minBaseFare, Number(estimatedFare) || minBaseFare);
      const hasRouteCalculationInputs =
        otherDetails.estimatedDistanceKm != null ||
        body.outboundDistanceKm != null ||
        otherDetails.expectedTotalDurationHours != null ||
        otherDetails.expectedDrivingMinutes != null;

      if (hasRouteCalculationInputs) {
        const estResult = calculateEstimatedFareCore({
          serviceType: resolvedServiceTitle,
          hourlyRate: fareSettings.hourlyRate,
          minimumHours: minHours,
          partialHourRule: 'ceil_hour',
          dailyRate24h: fareSettings.dailyRate24h,
          multiDayDiscountPercent: fareSettings.multiDayDiscountPercent,
          outstationRatePerDay: fareSettings.outstationRatePerDay,
          outstationIncludedKmPerDay: fareSettings.outstationIncludedKmPerDay,
          outstationExtraKmRate: fareSettings.outstationExtraKmRate,
          nightAllowance: fareSettings.nightAllowance,
          waitingChargePerHour: fareSettings.waitingChargePerHour,
          outboundDistanceKm: Number(body.outboundDistanceKm ?? otherDetails.estimatedDistanceKm ?? 0),
          outboundDurationMinutes: Number(body.outboundDurationMinutes ?? otherDetails.expectedDrivingMinutes ?? 0),
          returnDistanceKm: Number(body.returnDistanceKm ?? 0),
          returnDurationMinutes: Number(body.returnDurationMinutes ?? 0),
          isReturnTrip: Boolean(otherDetails.isReturnTrip),
          waitingHours: Number(otherDetails.expectedWaitingHours ?? 0),
          expectedTotalDurationHours:
            otherDetails.expectedTotalDurationHours != null ? Number(otherDetails.expectedTotalDurationHours) : undefined,
          returnJourneyOption: (otherDetails.returnJourneyOption as any) || 'one_way',
        });
        authoritativeEstimatedFare = Math.max(minBaseFare, estResult.totalEstimatedFare);
      }

      const dataJson = JSON.stringify({
        ...(otherDetails || {}),
        pricingSnapshot,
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
            resolvedServiceTitle,
            pickupLocation,
            destinationLocation || '',
            date || '',
            time || '',
            notes || '',
            authoritativeEstimatedFare,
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
        driverPhone: actor.role === 'customer' ? '' : String(driverRow.phone),
        driverPhoto: String(driverRow.photo || ''),
        driverCode: canonicalDriverCode,
        driverLivingArea,
        serviceTitle: resolvedServiceTitle,
        status: 'Pending',
        pickupLocation,
        pickupMapUrl: resolvedPickupMapUrl,
        destinationLocation: destinationLocation || '',
        date: date || '',
        time: time || '',
        notes: notes || '',
        estimatedFare: authoritativeEstimatedFare,
        pricingSnapshot,
        pickupOtp: actor.role === 'customer' ? '' : pickupOtp,
        endOtp: actor.role === 'customer' ? '' : endOtp,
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
