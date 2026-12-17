import { dbService } from './database';
import { Booking, BookingStatus, GeoLocation, AdminPricingConfig } from '../types';
import { apiClient } from './apiClient';
import { authService } from './auth';

const MY_BOOKINGS_STORAGE_KEY = 'localdrivers_customer_booking_ids';

async function getOptionalCustomerAuthHeaders(): Promise<Record<string, string>> {
  return authService.getActorAuthHeaders('customer');
}

async function getActorHeaders(preferredRole?: 'admin' | 'driver' | 'customer'): Promise<Record<string, string>> {
  return authService.getActorAuthHeaders(preferredRole);
}

// Parse ISO-8601 or SQLite 'YYYY-MM-DD HH:MM:SS' (UTC) timestamps accurately across all timezones
export function parseUtcTimestampMs(ts?: string): number {
  if (!ts) return Date.now();
  const str = String(ts).trim();
  if (!str) return Date.now();
  const normalized =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str) && !str.endsWith('Z')
      ? str.replace(' ', 'T') + 'Z'
      : str;
  const parsed = new Date(normalized).getTime();
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

export const bookingsService = {
  // Server-authoritative dispatch rotation is managed via explicit 60s countdown / pass action;
  // avoid mutating live server bookings during read calls.
  checkAndAutoPassPendingBookings(): void {
    // No-op: prevents local clock/timezone drift from silently reassigning live bookings on read
  },

  // Get all bookings (for Admin)
  getAllBookings(): Booking[] {
    this.checkAndAutoPassPendingBookings();
    return dbService.getBookings();
  },

  // Fetch live bookings from server
  async getAllBookingsAsync(): Promise<Booking[]> {
    const res = await apiClient.get<{ bookings: Booking[] }>('/api/bookings', {
      headers: authService.getAdminAuthHeaders(),
      fallbackErrorMessage: 'Unable to retrieve live bookings from server.',
    });

    if (res.success && res.data && Array.isArray(res.data.bookings)) {
      return res.data.bookings;
    }
    return this.getAllBookings();
  },

  // Get booking details by ID
  getBookingById(id: string): Booking | undefined {
    this.checkAndAutoPassPendingBookings();
    return dbService.getBookingById(id);
  },

  // Get booking details by ID from server with fallback to local cache
  async getBookingByIdAsync(id: string): Promise<Booking | null> {
    const headers = await getActorHeaders();
    const res = await apiClient.get<{ booking?: Booking; bookings?: Booking[] }>(
      `/api/bookings?id=${encodeURIComponent(id)}`,
      {
        headers,
        fallbackErrorMessage: 'Unable to retrieve booking details from server.',
      }
    );

    if (res.success && res.data) {
      const b = res.data.booking || (Array.isArray(res.data.bookings) ? res.data.bookings[0] : null);
      if (b) {
        try {
          dbService.upsertBooking(b, false);
        } catch {}
        return b;
      }
    }

    const local = dbService.getBookingById(id);
    return local || null;
  },

  // Get customer local bookings filtered by verified customer phone number
  getBookingsByCustomerPhone(phone: string): Booking[] {
    this.checkAndAutoPassPendingBookings();
    dbService.cleanupDuplicateBookings();
    const cleanPhoneDigits = phone.replace(/\D/g, '');
    if (!cleanPhoneDigits || cleanPhoneDigits.length < 10) return [];
    
    const allBookings = dbService.getBookings();
    return allBookings.filter(b => {
      const bDigits = b.customerPhone.replace(/\D/g, '');
      return bDigits.endsWith(cleanPhoneDigits) || cleanPhoneDigits.endsWith(bDigits);
    });
  },

  // Fetch customer bookings live from server by phone number
  async getBookingsByCustomerPhoneAsync(phone: string): Promise<Booking[]> {
    const cleanPhoneDigits = phone.replace(/\D/g, '').slice(-10);
    if (!cleanPhoneDigits || cleanPhoneDigits.length < 10) return [];

    const headers = await getOptionalCustomerAuthHeaders();
    const res = await apiClient.get<{ bookings: Booking[] }>(
      `/api/bookings?phone=${encodeURIComponent(cleanPhoneDigits)}`,
      {
        headers,
        fallbackErrorMessage: 'Unable to retrieve live bookings for customer.',
      }
    );

    if (res.success && res.data && Array.isArray(res.data.bookings)) {
      res.data.bookings.forEach(b => {
        try {
          dbService.upsertBooking(b, false);
        } catch {}
      });
      dbService.cleanupDuplicateBookings();
      return res.data.bookings;
    }

    return this.getBookingsByCustomerPhone(phone);
  },

  // Fetch customer bookings live from server by email
  async getBookingsByCustomerEmailAsync(email: string): Promise<Booking[]> {
    if (!email || !email.trim()) return [];
    const cleanEmail = email.trim().toLowerCase();
    const headers = await getOptionalCustomerAuthHeaders();

    const res = await apiClient.get<{ bookings: Booking[] }>(
      `/api/bookings?email=${encodeURIComponent(cleanEmail)}`,
      {
        headers,
        fallbackErrorMessage: 'Unable to retrieve customer bookings by email.',
      }
    );

    if (res.success && res.data && Array.isArray(res.data.bookings)) {
      res.data.bookings.forEach(b => {
        try {
          dbService.upsertBooking(b, false);
        } catch {}
      });
      dbService.cleanupDuplicateBookings();
      return res.data.bookings;
    }

    // Fallback: match in local storage
    const all = dbService.getBookings();
    return all.filter(b => b.customerEmail?.toLowerCase() === cleanEmail);
  },

  // Get customer local bookings remembered on device
  getCustomerBookings(verifiedPhone?: string): Booking[] {
    this.checkAndAutoPassPendingBookings();
    dbService.cleanupDuplicateBookings();
    if (verifiedPhone) {
      return this.getBookingsByCustomerPhone(verifiedPhone);
    }

    const savedPhone = localStorage.getItem('localdrivers_verified_customer_phone');
    if (savedPhone) {
      return this.getBookingsByCustomerPhone(savedPhone);
    }

    const rawIds = localStorage.getItem(MY_BOOKINGS_STORAGE_KEY);
    const savedIds: string[] = rawIds ? JSON.parse(rawIds) : [];
    if (savedIds.length === 0) return [];
    
    const allBookings = dbService.getBookings();
    return allBookings.filter(b => savedIds.includes(b.id));
  },

  // Get driver bookings from local cache
  getDriverBookings(driverId: string): Booking[] {
    this.checkAndAutoPassPendingBookings();
    return dbService.getBookingsForDriver(driverId);
  },

  // Fetch driver bookings live from server
  async getDriverBookingsAsync(driverId: string): Promise<Booking[]> {
    const headers = await getActorHeaders('driver');
    const res = await apiClient.get<{ bookings: Booking[] }>(
      `/api/bookings?driverId=${encodeURIComponent(driverId)}`,
      {
        headers,
        fallbackErrorMessage: 'Unable to retrieve live bookings for driver.',
      }
    );

    if (res.success && res.data && Array.isArray(res.data.bookings)) {
      res.data.bookings.forEach(b => {
        try {
          dbService.upsertBooking(b, false);
        } catch {}
      });
      return res.data.bookings;
    }
    return this.getDriverBookings(driverId);
  },

  // Driver Accept Booking (Persists to Server)
  async acceptBookingAsync(id: string): Promise<{ success: boolean; error?: string }> {
    const headers = await getActorHeaders('driver');
    const res = await apiClient.post<{ success: boolean; error?: string }>(
      '/api/bookings',
      { action: 'accept', bookingId: id },
      { headers, fallbackErrorMessage: 'Failed to accept booking on server.' }
    );
    if (res.success && res.data?.success) {
      dbService.updateBookingStatus(id, 'Accepted');
      return { success: true };
    }
    return { success: false, error: res.error || res.data?.error };
  },

  // Driver Pass / Reject Booking to next online driver (Persists to Server with structured reason)
  async passToNextDriverAsync(id: string, reason?: string): Promise<{ success: boolean; reassigned?: boolean; status?: string; error?: string }> {
    const headers = await getActorHeaders();
    const res = await apiClient.post<{ success: boolean; reassigned?: boolean; status?: string; error?: string }>(
      '/api/bookings',
      { action: 'pass', bookingId: id, reason: reason || 'Driver passed booking request' },
      { headers, fallbackErrorMessage: 'Failed to pass booking on server.' }
    );
    if (res.success && res.data?.status === 'Cancelled') {
      dbService.updateBookingStatus(id, 'Cancelled');
    } else if (res.success && res.data?.reassigned) {
      dbService.reassignBookingToNextDriver(id);
    }
    return {
      success: res.success,
      reassigned: res.data?.reassigned,
      status: res.data?.status,
      error: res.error || res.data?.error,
    };
  },

  // Create a new booking (Customer) with server persistence and race safety
  async createBookingAsync(
    bookingInput: Omit<Booking, 'id' | 'createdAt' | 'updatedAt' | 'status'>
  ): Promise<{ success: boolean; booking?: Booking; error?: string }> {
    const idempotencyKey = `bkg-idem-${bookingInput.driverId}-${bookingInput.customerPhone.replace(/\D/g, '')}-${Date.now()}`;
    const headers = await getOptionalCustomerAuthHeaders();

    const res = await apiClient.post<{ success: boolean; booking?: Booking; error?: string }>(
      '/api/bookings',
      {
        ...bookingInput,
        idempotencyKey,
      },
      {
        headers,
        fallbackErrorMessage: 'Could not submit your booking right now. Please try again.',
      }
    );

    if (res.success && res.data?.booking) {
      const serverBooking = res.data.booking;
      // Save locally to dbService for reactive UI updates safely
      try {
        dbService.upsertBooking({
          ...bookingInput,
          ...serverBooking,
        }, true);
      } catch {}

      localStorage.setItem('localdrivers_verified_customer_phone', bookingInput.customerPhone);
      const rawIds = localStorage.getItem(MY_BOOKINGS_STORAGE_KEY);
      const savedIds: string[] = rawIds ? JSON.parse(rawIds) : [];
      if (!savedIds.includes(serverBooking.id)) {
        savedIds.unshift(serverBooking.id);
        localStorage.setItem(MY_BOOKINGS_STORAGE_KEY, JSON.stringify(savedIds));
      }

      return { success: true, booking: serverBooking };
    }

    return {
      success: false,
      error: res.error || res.data?.error || 'Booking could not be assigned. The driver may have become unavailable.',
    };
  },

  // Synchronous create booking fallback
  createBooking(bookingInput: Omit<Booking, 'id' | 'createdAt' | 'updatedAt' | 'status'>): Booking {
    const booking = dbService.createBooking(bookingInput);

    // Save verified customer phone and local storage IDs
    localStorage.setItem('localdrivers_verified_customer_phone', booking.customerPhone);
    const rawIds = localStorage.getItem(MY_BOOKINGS_STORAGE_KEY);
    const savedIds: string[] = rawIds ? JSON.parse(rawIds) : [];
    if (!savedIds.includes(booking.id)) {
      savedIds.unshift(booking.id);
      localStorage.setItem(MY_BOOKINGS_STORAGE_KEY, JSON.stringify(savedIds));
    }

    // Call server asynchronously
    this.createBookingAsync(bookingInput).catch(console.error);

    return booking;
  },

  // Driver / Admin status updates
  updateStatus(id: string, status: BookingStatus): Booking | undefined {
    return dbService.updateBookingStatus(id, status);
  },

  // Start Trip (Authoritative Server Timestamp, Location Capture & 6-digit Virtual OTP Verification)
  async startTripAsync(
    id: string,
    location?: GeoLocation,
    odometerStartKm?: number,
    otp?: string
  ): Promise<{ success: boolean; booking?: Booking; error?: string }> {
    const headers = await getActorHeaders('driver');
    const res = await apiClient.post<{ success: boolean; bookingId: string; tripStartTime: string; status: string; endOtp?: string; error?: string }>(
      '/api/bookings',
      {
        action: 'start',
        bookingId: id,
        location,
        odometerKm: odometerStartKm,
        otp,
        pickupOtp: otp,
      },
      {
        headers,
        fallbackErrorMessage: 'Failed to start trip on server. Please check your connection.',
      }
    );

    if (res.success && res.data?.success) {
      const localBooking = dbService.startTrip(id, location, odometerStartKm);
      if (res.data.endOtp) {
        dbService.updateBooking(id, { endOtp: res.data.endOtp });
      }
      return { success: true, booking: localBooking };
    }

    return { success: false, error: res.error || res.data?.error };
  },

  startTrip(id: string, location?: GeoLocation, odometerStartKm?: number, otp?: string): Booking | undefined {
    // Send to server asynchronously
    this.startTripAsync(id, location, odometerStartKm, otp).catch(console.error);
    return dbService.startTrip(id, location, odometerStartKm);
  },

  // Complete Trip (Authoritative duration calculation, 6-digit End PIN verification & 10% commission hold)
  async completeTripAsync(
    id: string,
    location?: GeoLocation,
    completedBy: 'customer' | 'driver' = 'customer',
    odometerEndKm?: number,
    endOtp?: string
  ): Promise<{ success: boolean; booking?: Booking; finalFare?: number; commissionFee?: number; error?: string }> {
    const headers = await getActorHeaders('driver');
    const res = await apiClient.post<{
      success: boolean;
      bookingId: string;
      tripDurationMinutes: number;
      finalFare: number;
      commissionFee?: number;
      isHold?: boolean;
      error?: string;
    }>(
      '/api/bookings',
      {
        action: 'complete',
        bookingId: id,
        location,
        odometerKm: odometerEndKm,
        completedBy,
        endOtp,
        endPin: endOtp,
      },
      {
        headers,
        fallbackErrorMessage: 'Failed to complete trip on server. Please check your connection.',
      }
    );

    if (res.success && res.data?.success) {
      const localBooking = dbService.completeTrip(id, location, completedBy, odometerEndKm);
      if (res.data.finalFare != null) {
        dbService.updateBooking(id, {
          finalFare: res.data.finalFare,
          commissionFee: res.data.commissionFee || Math.round(res.data.finalFare * 0.10),
        });
      }
      return {
        success: true,
        booking: localBooking,
        finalFare: res.data.finalFare,
        commissionFee: res.data.commissionFee,
      };
    }

    return { success: false, error: res.error || res.data?.error };
  },

  // Confirm Cash Received (Unified shared state: customer & driver see same bill -> driver confirms cash received)
  async confirmCashAsync(id: string): Promise<{ success: boolean; error?: string }> {
    const headers = await getActorHeaders('driver');
    const res = await apiClient.post<{ success: boolean; error?: string }>(
      '/api/bookings',
      { action: 'confirm_cash', bookingId: id },
      { headers, fallbackErrorMessage: 'Failed to confirm cash receipt on server.' }
    );

    if (res.success && res.data?.success) {
      dbService.updateBooking(id, {
        cashCollected: true,
        cashCollectedAt: new Date().toISOString(),
        paymentStatus: 'paid',
      });
      return { success: true };
    }

    return { success: false, error: res.error || res.data?.error };
  },

  completeTrip(
    id: string,
    location?: GeoLocation,
    completedBy: 'customer' | 'driver' = 'customer',
    odometerEndKm?: number,
    endOtp?: string
  ): Booking | undefined {
    // Send to server asynchronously
    this.completeTripAsync(id, location, completedBy, odometerEndKm, endOtp).catch(console.error);
    return dbService.completeTrip(id, location, completedBy, odometerEndKm);
  },

  // Cancel Booking (Server-Authoritative Status & Driver Assignment Release with Structured Reason)
  async cancelBookingAsync(
    id: string,
    reason?: string,
    cancelledBy: 'customer' | 'driver' | 'admin' = 'customer',
    details?: string
  ): Promise<{ success: boolean; error?: string }> {
    const headers = await getActorHeaders(cancelledBy === 'driver' ? 'driver' : cancelledBy === 'admin' ? 'admin' : 'customer');
    const res = await apiClient.post<{ success: boolean; error?: string }>(
      '/api/bookings',
      {
        action: 'cancel',
        bookingId: id,
        reason: reason || 'Cancelled by user',
        cancelledBy,
        details,
      },
      { headers, fallbackErrorMessage: 'Failed to cancel booking on server.' }
    );
    if (res.success && res.data?.success) {
      dbService.updateBooking(id, {
        status: 'Cancelled',
        cancellationReason: reason,
        cancelledBy,
        cancellationDetails: details,
      });
      return { success: true };
    }
    return { success: false, error: res.error || res.data?.error };
  },

  // Raise dispute (persisted to server DB)
  async raiseDisputeAsync(id: string, reason: string): Promise<{ success: boolean; booking?: Booking; error?: string }> {
    const headers = await getActorHeaders();
    const res = await apiClient.post<{ success: boolean; disputeFlag?: boolean; disputeReason?: string; error?: string }>(
      '/api/bookings',
      { action: 'raise_dispute', bookingId: id, reason },
      { headers, fallbackErrorMessage: 'Failed to submit billing dispute.' }
    );
    if (res.success && res.data?.success) {
      const local = dbService.raiseTripDispute(id, reason);
      return { success: true, booking: local };
    }
    return { success: false, error: res.error || res.data?.error };
  },

  raiseDispute(id: string, reason: string): Booking | undefined {
    this.raiseDisputeAsync(id, reason).catch(console.error);
    return dbService.raiseTripDispute(id, reason);
  },

  // Admin manual correction with audit record (persisted to server DB)
  async adminCorrectTripAsync(
    id: string,
    changes: Partial<Booking>,
    adminEmail: string,
    reason: string
  ): Promise<{ success: boolean; booking?: Booking; error?: string }> {
    const res = await apiClient.post<{
      success: boolean;
      status?: BookingStatus;
      finalFare?: number;
      commissionFee?: number;
      error?: string;
    }>(
      '/api/bookings',
      { action: 'admin_correct', bookingId: id, changes, reason },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to save administrative correction.',
      }
    );
    if (res.success && res.data?.success) {
      const local = dbService.adminCorrectTrip(id, changes, adminEmail, reason);
      return { success: true, booking: local };
    }
    return { success: false, error: res.error || res.data?.error };
  },

  adminCorrectTrip(
    id: string,
    changes: Partial<Booking>,
    adminEmail: string,
    reason: string
  ): Booking | undefined {
    this.adminCorrectTripAsync(id, changes, adminEmail, reason).catch(console.error);
    return dbService.adminCorrectTrip(id, changes, adminEmail, reason);
  },

  async adminReassignBookingAsync(id: string, newDriverId: string): Promise<{ success: boolean; error?: string }> {
    const res = await apiClient.post<{ success: boolean; error?: string }>(
      '/api/bookings',
      { action: 'admin_reassign', bookingId: id, newDriverId },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to reassign booking on server.',
      }
    );
    return { success: Boolean(res.success && res.data?.success), error: res.error || res.data?.error };
  },

  // Driver rejects/passes or 20s timeout passes to next online driver
  passToNextDriver(id: string): Booking | undefined {
    return dbService.reassignBookingToNextDriver(id);
  },

  // Admin Pricing Config
  getPricingConfig(): AdminPricingConfig {
    return dbService.getAdminPricingConfig();
  },

  updatePricingConfig(updates: Partial<AdminPricingConfig>): AdminPricingConfig {
    return dbService.updateAdminPricingConfig(updates);
  }
};
