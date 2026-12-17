import { createClient as createWebClient } from '@libsql/client/web';
import { createClient as createNodeClient } from '@libsql/client';
import type { Client } from '@libsql/client';
import path from 'path';

let dbClient: Client | null = null;
let isInitialized = false;

export function getTursoUrl(): string {
  return (
    process.env.LOCALDRIVERS_TURSO_DATABASE_URL?.trim() ||
    process.env.TURSO_DATABASE_URL?.trim() ||
    process.env.VITE_TURSO_DATABASE_URL?.trim() ||
    ''
  );
}

export function getTursoToken(): string {
  return (
    process.env.LOCALDRIVERS_TURSO_AUTH_TOKEN?.trim() ||
    process.env.TURSO_AUTH_TOKEN?.trim() ||
    process.env.VITE_TURSO_AUTH_TOKEN?.trim() ||
    ''
  );
}

/**
 * Returns a libSQL client instance.
 * Prefers pure-web client for remote Turso HTTP/libSQL endpoints (no native bindings required).
 * Strictly fails closed on Vercel serverless to prevent data loss in ephemeral container storage.
 * Falls back to local SQLite file only during local development.
 */
export function getDb(): Client {
  if (dbClient) return dbClient;

  const rawUrl = getTursoUrl();
  const rawToken = getTursoToken();
  const isVercel = !!process.env.VERCEL;

  // If remote Turso URL is provided and valid, use pure-web client (zero native bindings)
  if (rawUrl && (rawUrl.startsWith('libsql://') || rawUrl.startsWith('https://'))) {
    try {
      dbClient = createWebClient({
        url: rawUrl,
        authToken: rawToken || undefined,
      }) as unknown as Client;
      return dbClient;
    } catch (err: any) {
      console.error(`[DB] Failed to create remote Turso client: ${err.message}.`);
      if (isVercel) {
        throw new Error(`[DB Remote Connection Failed] Could not initialize remote Turso client: ${err.message}`);
      }
    }
  }

  // On Vercel, ephemeral /tmp storage must NEVER silently absorb production data
  if (isVercel) {
    throw new Error(
      `[DB Configuration Error] Remote Turso database is not accessible or unconfigured on Vercel serverless. ` +
      `Ephemeral /tmp database fallback is strictly disabled in production to protect data integrity.`
    );
  }

  // Local development SQLite file fallback (only when NOT on Vercel)
  const dbDir = process.cwd();
  const dbPath = path.join(dbDir, 'localdrivers.db');
  const fileUrl = `file:${dbPath}`;

  dbClient = createNodeClient({
    url: fileUrl,
  });

  return dbClient;
}

/**
 * Ensures all required tables and indexes exist.
 * Guaranteed to never enter infinite recursive loops on connection errors.
 */
export async function initDb(): Promise<Client> {
  let db = getDb();

  if (isInitialized) return db;

  try {
    // 1. Drivers Table
    await db.execute(`
      CREATE TABLE IF NOT EXISTS drivers (
        id TEXT PRIMARY KEY,
        driver_code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        phone TEXT UNIQUE NOT NULL,
        email TEXT,
        password_hash TEXT,
        salt TEXT,
        photo TEXT,
        rating REAL DEFAULT 5.0,
        total_trips INTEGER DEFAULT 0,
        experience_years INTEGER DEFAULT 1,
        languages TEXT,
        services TEXT,
        vehicle_categories TEXT,
        status TEXT NOT NULL DEFAULT 'Pending',
        is_online INTEGER DEFAULT 0,
        is_hold INTEGER DEFAULT 0,
        pending_commission_fee REAL DEFAULT 0,
        starting_price REAL DEFAULT 299,
        distance_km REAL DEFAULT 2.5,
        latitude REAL DEFAULT 17.4126,
        longitude REAL DEFAULT 78.4071,
        area TEXT DEFAULT 'Hyderabad',
        city TEXT DEFAULT 'Hyderabad',
        verification_badge INTEGER DEFAULT 0,
        description TEXT,
        joined_date TEXT,
        rejection_reason TEXT,
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Safe column migrations on drivers table
    const safeAddColumns = [
      "ALTER TABLE drivers ADD COLUMN current_work_status TEXT DEFAULT 'available';",
      "ALTER TABLE drivers ADD COLUMN active_booking_id TEXT;",
      "ALTER TABLE drivers ADD COLUMN last_online_at TEXT;",
      "ALTER TABLE drivers ADD COLUMN last_location_at TEXT;",
      "ALTER TABLE drivers ADD COLUMN living_area TEXT DEFAULT 'Hyderabad';",
      "ALTER TABLE drivers ADD COLUMN outstation_notice_days INTEGER DEFAULT 1;",
      "ALTER TABLE drivers ADD COLUMN payment_link_url TEXT;",
      "ALTER TABLE drivers ADD COLUMN upi_id TEXT;",
      "ALTER TABLE drivers ADD COLUMN firebase_uid TEXT;",
      "ALTER TABLE drivers ADD COLUMN commission_settled_at TEXT;",
      "ALTER TABLE drivers ADD COLUMN commission_settled_by TEXT;"
    ];

    for (const alterSql of safeAddColumns) {
      try {
        await db.execute(alterSql);
      } catch (colErr: any) {
        if (!colErr.message?.includes('duplicate column')) {
          // console.warn('[DB Migration]', colErr.message);
        }
      }
    }

    // 2. Driver Documents Table
    await db.execute(`
      CREATE TABLE IF NOT EXISTS driver_documents (
        id TEXT PRIMARY KEY,
        driver_id TEXT NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Under Review',
        url TEXT NOT NULL,
        uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (driver_id) REFERENCES drivers(id) ON DELETE CASCADE
      );
    `);

    // 3. Bookings Table
    await db.execute(`
      CREATE TABLE IF NOT EXISTS bookings (
        id TEXT PRIMARY KEY,
        customer_name TEXT NOT NULL,
        customer_phone TEXT NOT NULL,
        driver_id TEXT NOT NULL,
        driver_name TEXT NOT NULL,
        driver_phone TEXT,
        driver_photo TEXT,
        driver_code TEXT,
        service_title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Pending',
        pickup_location TEXT NOT NULL,
        destination_location TEXT NOT NULL,
        pickup_coords TEXT,
        destination_coords TEXT,
        date TEXT,
        time TEXT,
        notes TEXT,
        estimated_fare REAL NOT NULL,
        final_fare REAL,
        trip_start_time TEXT,
        trip_end_time TEXT,
        trip_duration_minutes INTEGER,
        waiting_duration_minutes INTEGER DEFAULT 0,
        start_latitude REAL,
        start_longitude REAL,
        end_latitude REAL,
        end_longitude REAL,
        idempotency_key TEXT UNIQUE,
        data_json TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (driver_id) REFERENCES drivers(id)
      );
    `);

    // Safe column migrations on bookings table
    const safeAddBookingColumns = [
      "ALTER TABLE bookings ADD COLUMN pickup_otp TEXT;",
      "ALTER TABLE bookings ADD COLUMN end_otp TEXT;",
      "ALTER TABLE bookings ADD COLUMN cancellation_reason TEXT;",
      "ALTER TABLE bookings ADD COLUMN cancelled_by TEXT;",
      "ALTER TABLE bookings ADD COLUMN cancellation_details TEXT;",
      "ALTER TABLE bookings ADD COLUMN commission_fee REAL DEFAULT 0;",
      "ALTER TABLE bookings ADD COLUMN commission_settled INTEGER DEFAULT 0;",
      "ALTER TABLE bookings ADD COLUMN cash_collected INTEGER DEFAULT 0;",
      "ALTER TABLE bookings ADD COLUMN cash_collected_at TEXT;",
      "ALTER TABLE bookings ADD COLUMN payment_method TEXT DEFAULT 'cash';",
      "ALTER TABLE bookings ADD COLUMN payment_status TEXT DEFAULT 'pending';",
      "ALTER TABLE bookings ADD COLUMN vehicle_type TEXT;",
      "ALTER TABLE bookings ADD COLUMN vehicle_model TEXT;",
      "ALTER TABLE bookings ADD COLUMN customer_email TEXT;",
      "ALTER TABLE bookings ADD COLUMN customer_id TEXT;",
      "ALTER TABLE bookings ADD COLUMN odometer_start_km REAL;",
      "ALTER TABLE bookings ADD COLUMN odometer_end_km REAL;",
      "ALTER TABLE bookings ADD COLUMN actual_traveled_km REAL;",
      "ALTER TABLE bookings ADD COLUMN night_charges REAL DEFAULT 0;",
      "ALTER TABLE bookings ADD COLUMN extra_km_charges REAL DEFAULT 0;",
      "ALTER TABLE bookings ADD COLUMN dispute_flag INTEGER DEFAULT 0;",
      "ALTER TABLE bookings ADD COLUMN dispute_reason TEXT;",
      "ALTER TABLE bookings ADD COLUMN admin_corrected_by TEXT;",
      "ALTER TABLE bookings ADD COLUMN admin_corrected_at TEXT;",
      "ALTER TABLE bookings ADD COLUMN admin_correction_reason TEXT;",
      "ALTER TABLE bookings ADD COLUMN rejected_driver_ids TEXT;"
    ];

    for (const alterSql of safeAddBookingColumns) {
      try {
        await db.execute(alterSql);
      } catch (colErr: any) {
        if (!colErr.message?.includes('duplicate column')) {
          // console.warn('[DB Migration]', colErr.message);
        }
      }
    }

    // Indexes for high performance
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_drivers_phone ON drivers(phone);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_drivers_status ON drivers(status);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_driver_docs_driver_id ON driver_documents(driver_id);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_bookings_driver_id ON bookings(driver_id);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_bookings_customer_phone ON bookings(customer_phone);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_bookings_customer_email ON bookings(customer_email);`);

    // 4. Customers Table (Phone-first customer records; email nullable for OTP-only accounts)
    await db.execute(`
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE,
        name TEXT,
        phone TEXT,
        avatar_url TEXT,
        city TEXT DEFAULT 'Hyderabad',
        clerk_id TEXT,
        firebase_uid TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
    try {
      await db.execute("ALTER TABLE customers ADD COLUMN firebase_uid TEXT;");
    } catch {}
    // Non-destructive upgrade if legacy schema had NOT NULL on customers.email
    try {
      const colInfo = await db.execute(`PRAGMA table_info(customers);`);
      const emailCol = colInfo.rows.find((c: any) => String(c.name) === 'email');
      if (emailCol && Number(emailCol.notnull) === 1) {
        await db.execute(`DROP TABLE IF EXISTS customers_migrated;`);
        await db.execute(`
          CREATE TABLE customers_migrated (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE,
            name TEXT,
            phone TEXT,
            avatar_url TEXT,
            city TEXT DEFAULT 'Hyderabad',
            clerk_id TEXT,
            firebase_uid TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
          );
        `);
        await db.execute(`
          INSERT INTO customers_migrated (id, email, name, phone, avatar_url, city, clerk_id, firebase_uid, created_at, updated_at)
          SELECT id, CASE WHEN TRIM(COALESCE(email, '')) = '' THEN NULL ELSE LOWER(TRIM(email)) END, name, phone, avatar_url, city, clerk_id, firebase_uid, created_at, updated_at
          FROM customers;
        `);
        await db.execute(`DROP TABLE customers;`);
        await db.execute(`ALTER TABLE customers_migrated RENAME TO customers;`);
      }
    } catch {}
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);`);

    // 5. Admin Users Table
    await db.execute(`
      CREATE TABLE IF NOT EXISTS admin_users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        name TEXT,
        role TEXT DEFAULT 'ADMIN',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 6. App Settings Table (Real-time Fare & Commission Controls)
    await db.execute(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 7. Device FCM Push Tokens Table
    await db.execute(`
      CREATE TABLE IF NOT EXISTS device_tokens (
        token TEXT PRIMARY KEY,
        role TEXT DEFAULT 'customer',
        user_id TEXT,
        email TEXT,
        phone TEXT,
        platform TEXT DEFAULT 'android',
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_device_tokens_email ON device_tokens(email);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_device_tokens_phone ON device_tokens(phone);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_device_tokens_user_id ON device_tokens(user_id);`);

    // 8. User In-App & Push Notifications Table
    await db.execute(`
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        recipient_role TEXT DEFAULT 'customer',
        recipient_id TEXT,
        recipient_email TEXT,
        recipient_phone TEXT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        type TEXT DEFAULT 'info',
        booking_id TEXT,
        link TEXT,
        is_read INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_notifications_recipient_id ON notifications(recipient_id);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_notifications_recipient_email ON notifications(recipient_email);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_notifications_recipient_phone ON notifications(recipient_phone);`);

    isInitialized = true;
    return db;
  } catch (err: any) {
    console.error('[DB Init Error]:', err.message || err);

    // If remote Turso failed and we haven't tried local fallback yet
    const rawUrl = getTursoUrl();
    if (rawUrl && (rawUrl.startsWith('libsql://') || rawUrl.startsWith('https://')) && !process.env.VERCEL) {
      console.warn(`[DB] Switching to local SQLite development database.`);
      const dbPath = path.join(process.cwd(), 'localdrivers.db');
      dbClient = createNodeClient({ url: `file:${dbPath}` });
      isInitialized = false;

      // One-time local retry
      await dbClient.execute(`
        CREATE TABLE IF NOT EXISTS drivers (
          id TEXT PRIMARY KEY,
          driver_code TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          phone TEXT UNIQUE NOT NULL,
          email TEXT,
          password_hash TEXT,
          salt TEXT,
          photo TEXT,
          rating REAL DEFAULT 5.0,
          total_trips INTEGER DEFAULT 0,
          experience_years INTEGER DEFAULT 1,
          languages TEXT,
          services TEXT,
          vehicle_categories TEXT,
          status TEXT NOT NULL DEFAULT 'Pending',
          is_online INTEGER DEFAULT 0,
          is_hold INTEGER DEFAULT 0,
          pending_commission_fee REAL DEFAULT 0,
          starting_price REAL DEFAULT 299,
          distance_km REAL DEFAULT 2.5,
          latitude REAL DEFAULT 17.4126,
          longitude REAL DEFAULT 78.4071,
          area TEXT DEFAULT 'Hyderabad',
          city TEXT DEFAULT 'Hyderabad',
          verification_badge INTEGER DEFAULT 0,
          description TEXT,
          joined_date TEXT,
          rejection_reason TEXT,
          reviewed_by TEXT,
          reviewed_at TEXT,
          current_work_status TEXT DEFAULT 'available',
          active_booking_id TEXT,
          last_online_at TEXT,
          last_location_at TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      const safeAddColumnsLocal = [
        "ALTER TABLE drivers ADD COLUMN current_work_status TEXT DEFAULT 'available';",
        "ALTER TABLE drivers ADD COLUMN active_booking_id TEXT;",
        "ALTER TABLE drivers ADD COLUMN last_online_at TEXT;",
        "ALTER TABLE drivers ADD COLUMN last_location_at TEXT;",
        "ALTER TABLE drivers ADD COLUMN living_area TEXT DEFAULT 'Hyderabad';",
        "ALTER TABLE drivers ADD COLUMN outstation_notice_days INTEGER DEFAULT 1;",
        "ALTER TABLE drivers ADD COLUMN payment_link_url TEXT;",
        "ALTER TABLE drivers ADD COLUMN upi_id TEXT;",
        "ALTER TABLE drivers ADD COLUMN firebase_uid TEXT;",
        "ALTER TABLE drivers ADD COLUMN commission_settled_at TEXT;",
        "ALTER TABLE drivers ADD COLUMN commission_settled_by TEXT;"
      ];
      for (const alterSql of safeAddColumnsLocal) {
        try { await dbClient.execute(alterSql); } catch {}
      }

      await dbClient.execute(`
        CREATE TABLE IF NOT EXISTS driver_documents (
          id TEXT PRIMARY KEY,
          driver_id TEXT NOT NULL,
          type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'Under Review',
          url TEXT NOT NULL,
          uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await dbClient.execute(`
        CREATE TABLE IF NOT EXISTS bookings (
          id TEXT PRIMARY KEY,
          customer_name TEXT NOT NULL,
          customer_phone TEXT NOT NULL,
          driver_id TEXT NOT NULL,
          driver_name TEXT NOT NULL,
          driver_phone TEXT,
          driver_photo TEXT,
          driver_code TEXT,
          service_title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'Pending',
          pickup_location TEXT NOT NULL,
          destination_location TEXT NOT NULL,
          pickup_coords TEXT,
          destination_coords TEXT,
          date TEXT,
          time TEXT,
          notes TEXT,
          estimated_fare REAL NOT NULL,
          final_fare REAL,
          trip_start_time TEXT,
          trip_end_time TEXT,
          trip_duration_minutes INTEGER,
          waiting_duration_minutes INTEGER DEFAULT 0,
          start_latitude REAL,
          start_longitude REAL,
          end_latitude REAL,
          end_longitude REAL,
          idempotency_key TEXT UNIQUE,
          data_json TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      const safeAddBookingColumnsLocal = [
        "ALTER TABLE bookings ADD COLUMN pickup_otp TEXT;",
        "ALTER TABLE bookings ADD COLUMN end_otp TEXT;",
        "ALTER TABLE bookings ADD COLUMN cancellation_reason TEXT;",
        "ALTER TABLE bookings ADD COLUMN cancelled_by TEXT;",
        "ALTER TABLE bookings ADD COLUMN cancellation_details TEXT;",
        "ALTER TABLE bookings ADD COLUMN commission_fee REAL DEFAULT 0;",
        "ALTER TABLE bookings ADD COLUMN commission_settled INTEGER DEFAULT 0;",
        "ALTER TABLE bookings ADD COLUMN cash_collected INTEGER DEFAULT 0;",
        "ALTER TABLE bookings ADD COLUMN cash_collected_at TEXT;",
        "ALTER TABLE bookings ADD COLUMN payment_method TEXT DEFAULT 'cash';",
        "ALTER TABLE bookings ADD COLUMN payment_status TEXT DEFAULT 'pending';",
        "ALTER TABLE bookings ADD COLUMN vehicle_type TEXT;",
        "ALTER TABLE bookings ADD COLUMN vehicle_model TEXT;",
        "ALTER TABLE bookings ADD COLUMN customer_email TEXT;",
        "ALTER TABLE bookings ADD COLUMN customer_id TEXT;",
        "ALTER TABLE bookings ADD COLUMN odometer_start_km REAL;",
        "ALTER TABLE bookings ADD COLUMN odometer_end_km REAL;",
        "ALTER TABLE bookings ADD COLUMN actual_traveled_km REAL;",
        "ALTER TABLE bookings ADD COLUMN night_charges REAL DEFAULT 0;",
        "ALTER TABLE bookings ADD COLUMN extra_km_charges REAL DEFAULT 0;",
        "ALTER TABLE bookings ADD COLUMN dispute_flag INTEGER DEFAULT 0;",
        "ALTER TABLE bookings ADD COLUMN dispute_reason TEXT;",
        "ALTER TABLE bookings ADD COLUMN admin_corrected_by TEXT;",
        "ALTER TABLE bookings ADD COLUMN admin_corrected_at TEXT;",
        "ALTER TABLE bookings ADD COLUMN admin_correction_reason TEXT;",
        "ALTER TABLE bookings ADD COLUMN rejected_driver_ids TEXT;"
      ];
      for (const alterSql of safeAddBookingColumnsLocal) {
        try { await dbClient.execute(alterSql); } catch {}
      }

      await dbClient.execute(`
        CREATE TABLE IF NOT EXISTS customers (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE,
          name TEXT,
          phone TEXT,
          avatar_url TEXT,
          city TEXT DEFAULT 'Hyderabad',
          clerk_id TEXT,
          firebase_uid TEXT,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);
      try { await dbClient.execute("ALTER TABLE customers ADD COLUMN firebase_uid TEXT;"); } catch {}
      try {
        const colInfo = await dbClient.execute(`PRAGMA table_info(customers);`);
        const emailCol = colInfo.rows.find((c: any) => String(c.name) === 'email');
        if (emailCol && Number(emailCol.notnull) === 1) {
          await dbClient.execute(`DROP TABLE IF EXISTS customers_migrated;`);
          await dbClient.execute(`
            CREATE TABLE customers_migrated (
              id TEXT PRIMARY KEY,
              email TEXT UNIQUE,
              name TEXT,
              phone TEXT,
              avatar_url TEXT,
              city TEXT DEFAULT 'Hyderabad',
              clerk_id TEXT,
              firebase_uid TEXT,
              created_at TEXT DEFAULT CURRENT_TIMESTAMP,
              updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
          `);
          await dbClient.execute(`
            INSERT INTO customers_migrated (id, email, name, phone, avatar_url, city, clerk_id, firebase_uid, created_at, updated_at)
            SELECT id, CASE WHEN TRIM(COALESCE(email, '')) = '' THEN NULL ELSE LOWER(TRIM(email)) END, name, phone, avatar_url, city, clerk_id, firebase_uid, created_at, updated_at
            FROM customers;
          `);
          await dbClient.execute(`DROP TABLE customers;`);
          await dbClient.execute(`ALTER TABLE customers_migrated RENAME TO customers;`);
        }
      } catch {}
      try { await dbClient.execute(`CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);`); } catch {}
      try { await dbClient.execute(`CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);`); } catch {}
      try { await dbClient.execute(`CREATE INDEX IF NOT EXISTS idx_bookings_customer_email ON bookings(customer_email);`); } catch {}

      await dbClient.execute(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await dbClient.execute(`
        CREATE TABLE IF NOT EXISTS device_tokens (
          token TEXT PRIMARY KEY,
          role TEXT DEFAULT 'customer',
          user_id TEXT,
          email TEXT,
          phone TEXT,
          platform TEXT DEFAULT 'android',
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      await dbClient.execute(`
        CREATE TABLE IF NOT EXISTS notifications (
          id TEXT PRIMARY KEY,
          recipient_role TEXT DEFAULT 'customer',
          recipient_id TEXT,
          recipient_email TEXT,
          recipient_phone TEXT,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          type TEXT DEFAULT 'info',
          booking_id TEXT,
          link TEXT,
          is_read INTEGER DEFAULT 0,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
      `);

      isInitialized = true;
      return dbClient;
    }

    throw err;
  }
}
