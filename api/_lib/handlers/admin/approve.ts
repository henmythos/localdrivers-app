import { initDb } from '../../db.js';
import { verifyAdminAuth } from '../../auth.js';
import { dispatchUserNotification } from '../../notifications.js';

export default async function handler(req: any, res: any) {
  const reqId = `app-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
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

  if (!verifyAdminAuth(req)) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Administrator access required.',
      requestId: reqId,
    });
  }

  try {
    const db = await initDb();
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { action, isHold } = body;
    const driverId = body.driverId || body.id;

    if (!driverId) {
      return res.status(400).json({
        success: false,
        error: 'Driver ID is required.',
        requestId: reqId,
      });
    }

    // Check if driver exists
    const cleanCode = String(driverId).replace(/^#/, '');
    const driverCheck = await db.execute({
      sql: `SELECT id, name, phone, email, status FROM drivers WHERE id = ? OR driver_code = ? OR driver_code = ?;`,
      args: [driverId, driverId, cleanCode]
    });

    if (driverCheck.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: `Driver with ID ${driverId} not found.`,
        requestId: reqId,
      });
    }

    const driverRow = driverCheck.rows[0];
    const canonicalDriverId = String(driverRow.id);
    const driverName = driverRow.name;

    // 1. ACTION: HOLD / UNHOLD
    if (action === 'hold') {
      const holdVal = isHold ? 1 : 0;
      await db.execute({
        sql: `UPDATE drivers SET is_hold = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
        args: [holdVal, canonicalDriverId],
      });

      await dispatchUserNotification(db, {
        recipientRole: 'driver',
        recipientId: canonicalDriverId,
        recipientEmail: driverRow.email ? String(driverRow.email) : null,
        recipientPhone: driverRow.phone ? String(driverRow.phone) : null,
        title: holdVal ? 'Account Placed On Hold' : 'Account Hold Lifted',
        body: holdVal
          ? 'Your driver profile is temporarily paused. Please check Admin instructions or commission status.'
          : 'Your account hold has been lifted. You can go online and accept rides again.',
        type: holdVal ? 'driver_hold' : 'driver_unhold',
        link: '/driver/dashboard',
      });

      return res.status(200).json({
        success: true,
        driverId: canonicalDriverId,
        isHold: Boolean(holdVal),
        message: holdVal ? `Driver ${driverName} placed on hold.` : `Driver ${driverName} removed from hold.`,
        requestId: reqId,
      });
    }

    // 2. ACTION: SETTLE COMMISSION & LIFT HOLD (Blueprint 10% Platform Fee Clearance)
    if (action === 'settle_commission' || action === 'clear_commission') {
      const settledBy = process.env.ADMIN_USERNAME?.trim() || 'Admin';
      const settledAtIso = new Date().toISOString();
      await db.execute({
        sql: `
          UPDATE drivers SET
            is_hold = 0,
            pending_commission_fee = 0,
            status = 'Approved',
            commission_settled_at = ?,
            commission_settled_by = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?;
        `,
        args: [settledAtIso, settledBy, canonicalDriverId],
      });
      await db.execute({
        sql: `UPDATE bookings SET commission_settled = 1, updated_at = CURRENT_TIMESTAMP WHERE driver_id = ? AND commission_fee > 0;`,
        args: [canonicalDriverId],
      });

      await dispatchUserNotification(db, {
        recipientRole: 'driver',
        recipientId: canonicalDriverId,
        recipientEmail: driverRow.email ? String(driverRow.email) : null,
        recipientPhone: driverRow.phone ? String(driverRow.phone) : null,
        title: 'Commission Settled • Ready for Rides',
        body: 'Admin verified your 10% platform commission payment. Your hold is cleared!',
        type: 'commission_settled',
        link: '/driver/dashboard',
      });

      return res.status(200).json({
        success: true,
        driverId: canonicalDriverId,
        isHold: false,
        pendingCommissionFee: 0,
        settledAt: settledAtIso,
        settledBy,
        message: `Commission payment verified and hold lifted for driver ${driverName}. Driver is now active and ready for new dispatches.`,
        requestId: reqId,
      });
    }

    // 2b. ACTION: UPDATE INDIVIDUAL KYC DOCUMENT VERIFICATION STATUS
    if (action === 'verify_document') {
      const { docId, docStatus } = body;
      if (!docId || !['Verified', 'Rejected', 'Under Review'].includes(String(docStatus))) {
        return res.status(400).json({
          success: false,
          error: 'Valid docId and docStatus (Verified, Rejected, Under Review) are required.',
          requestId: reqId,
        });
      }

      await db.execute({
        sql: `UPDATE driver_documents SET status = ? WHERE id = ? AND driver_id = ?;`,
        args: [String(docStatus), String(docId), canonicalDriverId],
      });

      const allDocsRes = await db.execute({
        sql: `SELECT status FROM driver_documents WHERE driver_id = ?;`,
        args: [canonicalDriverId],
      });
      const allVerified =
        allDocsRes.rows.length > 0 && allDocsRes.rows.every((r: any) => String(r.status) === 'Verified');

      if (allVerified) {
        await db.execute({
          sql: `UPDATE drivers SET verification_badge = 1, status = 'Approved', is_hold = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
          args: [canonicalDriverId],
        });
      } else {
        await db.execute({
          sql: `UPDATE drivers SET verification_badge = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?;`,
          args: [canonicalDriverId],
        });
      }

      return res.status(200).json({
        success: true,
        driverId: canonicalDriverId,
        docId: String(docId),
        docStatus: String(docStatus),
        allVerified,
        message: `Document updated to ${docStatus} for ${driverName}.`,
        requestId: reqId,
      });
    }

    // 3. ACTION: SET CUSTOM PAYMENT LINK OR UPI ID FOR COMMISSION COLLECTION
    if (action === 'set_payment_details') {
      const { paymentLinkUrl, upiId, pendingCommissionFee, isHold: setHoldFlag } = body;
      const fields: string[] = ['payment_link_url = ?', 'upi_id = ?', 'updated_at = CURRENT_TIMESTAMP'];
      const args: any[] = [
        paymentLinkUrl ? String(paymentLinkUrl).trim() : null,
        upiId ? String(upiId).trim() : null,
      ];

      if (pendingCommissionFee !== undefined) {
        fields.push('pending_commission_fee = ?');
        args.push(Math.max(0, Number(pendingCommissionFee) || 0));
      }
      if (typeof setHoldFlag === 'boolean') {
        fields.push('is_hold = ?');
        args.push(setHoldFlag ? 1 : 0);
      }

      args.push(canonicalDriverId);

      await db.execute({
        sql: `UPDATE drivers SET ${fields.join(', ')} WHERE id = ?;`,
        args,
      });

      return res.status(200).json({
        success: true,
        driverId: canonicalDriverId,
        paymentLinkUrl,
        upiId,
        pendingCommissionFee: pendingCommissionFee !== undefined ? Math.max(0, Number(pendingCommissionFee) || 0) : undefined,
        isHold: typeof setHoldFlag === 'boolean' ? setHoldFlag : undefined,
        message: `Payment collection link/UPI saved for driver ${driverName}.`,
        requestId: reqId,
      });
    }

    // 4. DEFAULT ACTION: APPROVE DRIVER
    const reviewedBy = process.env.ADMIN_USERNAME?.trim() || 'Admin';
    await db.execute({
      sql: `UPDATE drivers SET
        status = 'Approved',
        verification_badge = 1,
        is_online = 1,
        is_hold = 0,
        pending_commission_fee = 0,
        reviewed_by = ?,
        reviewed_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?;`,
      args: [reviewedBy, canonicalDriverId]
    });

    // Mark all documents as verified
    await db.execute({
      sql: `UPDATE driver_documents SET
        status = 'Verified'
      WHERE driver_id = ?;`,
      args: [canonicalDriverId]
    });

    await dispatchUserNotification(db, {
      recipientRole: 'driver',
      recipientId: canonicalDriverId,
      recipientEmail: driverRow.email ? String(driverRow.email) : null,
      recipientPhone: driverRow.phone ? String(driverRow.phone) : null,
      title: 'Driver Account Approved!',
      body: `Welcome aboard, ${driverName}! Open the Driver Dashboard to go online and start receiving ride requests.`,
      type: 'driver_approved',
      link: '/driver/dashboard',
    });

    return res.status(200).json({
      success: true,
      message: `Driver ${driverName} has been approved. They are now active for customer discovery and eligible to log in.`,
      requestId: reqId,
    });
  } catch (error: any) {
    console.error(`[API Approve/Hold Driver Error ${reqId}]`, error.message || error);
    return res.status(500).json({
      success: false,
      error: 'Failed to process driver action in database.',
      requestId: reqId,
    });
  }
}
