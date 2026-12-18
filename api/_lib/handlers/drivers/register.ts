import { initDb } from '../../db.js';
import { uploadFileBuffer, parseDataUrl } from '../../storage.js';
import { hashPassword, verifyAdminAuth, verifyFirebasePhoneToken, extractBearerOrBodyToken } from '../../auth.js';

function generateDriverCode(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const numbers = '123456789';
  const l1 = letters.charAt(Math.floor(Math.random() * letters.length));
  const n1 = numbers.charAt(Math.floor(Math.random() * numbers.length));
  const l2 = letters.charAt(Math.floor(Math.random() * letters.length));
  const n2 = numbers.charAt(Math.floor(Math.random() * numbers.length));
  const l3 = letters.charAt(Math.floor(Math.random() * letters.length));
  const n3 = numbers.charAt(Math.floor(Math.random() * numbers.length));
  return `${l1}${n1}${l2}${n2}${l3}${n3}`;
}

export default async function handler(req: any, res: any) {
  const reqId = `reg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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

    const {
      name,
      phone,
      email,
      password,
      area = 'Hyderabad',
      city = 'Hyderabad',
      experienceYears = 1,
      languages = ['Telugu', 'Hindi'],
      services = ['City Driver'],
      vehicleCategories = ['Manual', 'Automatic'],
      description = '',
      documents = [],
      photo = '',
    } = body;

    // 0. Require Admin JWT OR verified Firebase Mobile OTP Token (authoritative mobile number; never trust client phone)
    let verifiedPhone10 = '';
    let verifiedFirebaseUid = '';
    const isAdminCaller = verifyAdminAuth(req);
    const authToken = extractBearerOrBodyToken(req, body);

    if (!isAdminCaller) {
      if (!authToken) {
        return res.status(401).json({
          success: false,
          error: 'Mobile OTP verification is required to submit driver partner onboarding.',
          requestId: reqId,
        });
      }
      const phoneCheck = await verifyFirebasePhoneToken(req, body);
      if (!phoneCheck.ok) {
        return res.status(401).json({
          success: false,
          error: phoneCheck.error,
          requestId: reqId,
        });
      }
      verifiedPhone10 = phoneCheck.identity.phoneDigits10;
      verifiedFirebaseUid = phoneCheck.identity.uid;
    }

    // 1. Validation
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Full Name is required for driver partner registration.',
        requestId: reqId,
      });
    }

    const submittedDigits = (phone || '').toString().replace(/\D/g, '').slice(-10);
    if (verifiedPhone10 && submittedDigits && submittedDigits !== verifiedPhone10) {
      return res.status(403).json({
        success: false,
        error: 'Submitted mobile number does not match your verified OTP mobile number.',
        requestId: reqId,
      });
    }

    const cleanPhoneDigits = verifiedPhone10 || (phone || '').toString().replace(/\D/g, '');
    if (!cleanPhoneDigits || cleanPhoneDigits.length < 10) {
      return res.status(400).json({
        success: false,
        error: 'A valid 10-digit mobile number is required.',
        requestId: reqId,
      });
    }

    const standardPhone = cleanPhoneDigits.length === 10
      ? `+91 ${cleanPhoneDigits.slice(0, 5)} ${cleanPhoneDigits.slice(5)}`
      : (cleanPhoneDigits.length > 10 ? `+91 ${cleanPhoneDigits.slice(-10, -5)} ${cleanPhoneDigits.slice(-5)}` : `+${cleanPhoneDigits}`);

    const resolvedEmail = email ? String(email).trim().toLowerCase() : '';

    const maskedPhone = `******${cleanPhoneDigits.slice(-4)}`;
    console.log(`[API Register ${reqId}] Processing application for: ${name.trim().slice(0, 15)} (Phone: ${maskedPhone})`);

    // 2. Check for existing driver with same normalized mobile number (or email if explicitly supplied)
    const last10 = cleanPhoneDigits.slice(-10);
    const hasRealEmail = Boolean(resolvedEmail && resolvedEmail.includes('@') && !resolvedEmail.endsWith('@localdrivers.in'));
    const existingCheck = hasRealEmail
      ? await db.execute({
          sql: `SELECT id, driver_code, status, name FROM drivers WHERE 
            phone = ? OR 
            replace(replace(replace(phone, ' ', ''), '+', ''), '-', '') LIKE ? OR
            LOWER(email) = ?;`,
          args: [standardPhone, `%${last10}%`, resolvedEmail]
        })
      : await db.execute({
          sql: `SELECT id, driver_code, status, name FROM drivers WHERE 
            phone = ? OR 
            replace(replace(replace(phone, ' ', ''), '+', ''), '-', '') LIKE ?;`,
          args: [standardPhone, `%${last10}%`]
        });

    let driverId = `drv-${Date.now()}`;
    let driverCode = generateDriverCode();
    let isUpdate = false;

    if (existingCheck.rows.length > 0) {
      const existing: any = existingCheck.rows[0];
      if (existing.status === 'Approved') {
        return res.status(409).json({
          success: false,
          error: `An active account for ${existing.name} with this mobile number already exists and is Approved. Please proceed to Driver Login.`,
          requestId: reqId,
        });
      }
      // Allow updating / re-submitting pending or rejected application idempotently
      driverId = String(existing.id);
      driverCode = String(existing.driver_code || generateDriverCode());
      isUpdate = true;
    }

    // 3. Process Profile Photo & Documents concurrently for fast mobile uploads
    const uploadTimestamp = new Date().toISOString();
    const photoUploadPromise = (async () => {
      if (photo && photo.startsWith('data:')) {
        const parsed = parseDataUrl(photo);
        if (parsed) {
          const ext = parsed.contentType.split('/')[1] || 'jpg';
          const key = `driver-photos/${driverId}-selfie.${ext}`;
          const upload = await uploadFileBuffer(key, parsed.buffer, parsed.contentType);
          return upload.url;
        }
      }
      return photo || '';
    })();

    const savedPhotoUrl = await photoUploadPromise;

    const docList: Array<{ id?: string; type?: string; url?: string }> = Array.isArray(documents) ? documents : [];
    const processedDocuments = await Promise.all(
      docList.map(async (doc, i: number) => {
        let docUrl = doc.url || '';

        if (docUrl && docUrl.startsWith('data:')) {
          // Avoid uploading identical selfie twice when Profile Photo Selfie matches main photo
          if (doc.type === 'Profile Photo Selfie' && photo && docUrl === photo && savedPhotoUrl && !savedPhotoUrl.startsWith('data:')) {
            docUrl = savedPhotoUrl;
          } else {
            const parsed = parseDataUrl(docUrl);
            if (parsed) {
              const ext = parsed.contentType.split('/')[1] || 'jpg';
              const cleanDocType = (doc.type || `doc-${i}`).replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
              const key = `driver-documents/${driverId}-${cleanDocType}.${ext}`;
              const upload = await uploadFileBuffer(key, parsed.buffer, parsed.contentType);
              docUrl = upload.url;
            }
          }
        }

        const docId = doc.id || `doc-${driverId}-${i + 1}`;
        return {
          id: docId,
          type: doc.type || 'Document',
          status: 'Under Review',
          url: docUrl,
          uploadedAt: uploadTimestamp,
        };
      })
    );

    // Ensure photo selfie is in documents list
    if (savedPhotoUrl && !processedDocuments.some(d => d.type === 'Profile Photo Selfie')) {
      processedDocuments.unshift({
        id: `doc-${driverId}-selfie`,
        type: 'Profile Photo Selfie',
        status: 'Under Review',
        url: savedPhotoUrl,
        uploadedAt: uploadTimestamp,
      });
    }

    // 4. Password hashing
    let passwordHash = '';
    let salt = '';
    if (password && typeof password === 'string' && password.trim().length >= 4) {
      const hashed = hashPassword(password.trim());
      passwordHash = hashed.hash;
      salt = hashed.salt;
    } else {
      // Default initial hash from mobile number
      const hashed = hashPassword(cleanPhoneDigits.slice(-10));
      passwordHash = hashed.hash;
      salt = hashed.salt;
    }

    const nowIso = new Date().toISOString();
    const today = nowIso.split('T')[0];
    const livingArea = String(body.livingArea || area || 'Hyderabad').trim();
    const outstationNoticeDays = Number(body.outstationNoticeDays) || 1;

    // 5. Database write
    if (isUpdate) {
      await db.execute({
        sql: `UPDATE drivers SET
          name = ?,
          phone = ?,
          email = ?,
          password_hash = COALESCE(?, password_hash),
          salt = COALESCE(?, salt),
          photo = ?,
          experience_years = ?,
          languages = ?,
          services = ?,
          vehicle_categories = ?,
          status = 'Pending',
          area = ?,
          living_area = ?,
          outstation_notice_days = ?,
          city = ?,
          description = ?,
          firebase_uid = COALESCE(NULLIF(?, ''), firebase_uid),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?;`,
        args: [
          name.trim(),
          standardPhone,
          resolvedEmail,
          passwordHash || null,
          salt || null,
          savedPhotoUrl || '',
          Number(experienceYears) || 1,
          JSON.stringify(languages),
          JSON.stringify(services),
          JSON.stringify(vehicleCategories),
          livingArea,
          livingArea,
          outstationNoticeDays,
          city.trim(),
          description.trim(),
          verifiedFirebaseUid,
          driverId
        ]
      });

      // Only replace documents if new documents are explicitly provided
      if (processedDocuments.length > 0) {
        await db.execute({
          sql: `DELETE FROM driver_documents WHERE driver_id = ?;`,
          args: [driverId]
        });
      }
    } else {
      await db.execute({
        sql: `INSERT INTO drivers (
          id, driver_code, name, phone, email, password_hash, salt, photo,
          rating, total_trips, experience_years, languages, services,
          vehicle_categories, status, is_online, is_hold, pending_commission_fee,
          starting_price, distance_km, latitude, longitude, area, living_area,
          outstation_notice_days, city,
          verification_badge, description, firebase_uid, joined_date, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?,
          5.0, 0, ?, ?, ?,
          ?, 'Pending', 0, 0, 0,
          299, 2.5, 17.4126, 78.4071, ?, ?,
          ?, ?,
          0, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        );`,
        args: [
          driverId,
          driverCode,
          name.trim(),
          standardPhone,
          resolvedEmail,
          passwordHash,
          salt,
          savedPhotoUrl || '',
          Number(experienceYears) || 1,
          JSON.stringify(languages),
          JSON.stringify(services),
          JSON.stringify(vehicleCategories),
          livingArea,
          livingArea,
          outstationNoticeDays,
          city.trim(),
          description.trim(),
          verifiedFirebaseUid,
          today
        ]
      });
    }

    // Insert processed documents
    for (const doc of processedDocuments) {
      await db.execute({
        sql: `INSERT INTO driver_documents (id, driver_id, type, status, url, uploaded_at)
              VALUES (?, ?, ?, ?, ?, ?);`,
        args: [doc.id, driverId, doc.type, doc.status, doc.url, doc.uploadedAt]
      });
    }

    console.log(`[API Register ${reqId}] SUCCESS: Driver ${driverCode} saved to database.`);

    return res.status(200).json({
      success: true,
      driverId,
      driverCode,
      status: 'Pending',
      message: 'Driver registration submitted successfully. Your profile is now under verification review by Admin.',
      requestId: reqId,
    });
  } catch (error: any) {
    console.error(`[API Register Error ${reqId}]:`, error.message || error);
    return res.status(500).json({
      success: false,
      error: "We couldn't submit your driver application right now. Your information has not been confirmed as submitted. Please try again shortly.",
      requestId: reqId,
    });
  }
}
