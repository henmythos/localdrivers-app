import { dbService } from './database';
import { authService } from './auth';
import { Driver, FilterState, UserLocation } from '../types';

export function calculateHaversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  if (!lat1 || !lon1 || !lat2 || !lon2) return 0;
  const R = 6371; // Radius of Earth in km
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) *
      Math.cos(lat2 * (Math.PI / 180)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const dist = R * c;
  return Math.round(dist * 10) / 10;
}

import { apiClient } from './apiClient';

export const driversService = {
  // --- LIVE API CALLS FOR PRODUCTION DATABASE ---

  // Get genuine pending drivers from production database for Admin Approvals
  async getPendingDriversAsync(): Promise<Driver[]> {
    const res = await apiClient.get<{ drivers: Driver[] }>('/api/admin/pending-drivers', {
      headers: authService.getAdminAuthHeaders(),
      fallbackErrorMessage: 'Unable to retrieve pending drivers from server.',
    });

    if (res.success && res.data && Array.isArray(res.data.drivers)) {
      return res.data.drivers;
    }

    console.warn('[Drivers Service] Could not fetch pending drivers from API, checking local storage:', res.error);
    return dbService.getPendingDrivers();
  },

  // Get all drivers from production database for Admin Console
  async getAllDriversAsync(): Promise<Driver[]> {
    const res = await apiClient.get<{ drivers: Driver[] }>('/api/admin/all-drivers', {
      headers: authService.getAdminAuthHeaders(),
      fallbackErrorMessage: 'Unable to retrieve drivers list from server.',
    });

    if (res.success && res.data && Array.isArray(res.data.drivers)) {
      for (const d of res.data.drivers) {
        try {
          dbService.upsertDriver(d, false);
        } catch {}
      }
      return res.data.drivers;
    }

    console.warn('[Drivers Service] Could not fetch all drivers from API:', res.error);
    return dbService.getDrivers();
  },

  // Get all approved drivers for customer discovery
  async getApprovedDriversAsync(): Promise<Driver[]> {
    const res = await apiClient.get<{ drivers: Driver[] }>('/api/drivers?status=Approved', {
      fallbackErrorMessage: 'Unable to retrieve approved drivers from server.',
    });

    if (res.success && res.data && Array.isArray(res.data.drivers)) {
      // Synchronize into local storage cache
      for (const d of res.data.drivers) {
        try {
          dbService.upsertDriver(d, false);
        } catch {}
      }
      return res.data.drivers;
    }

    console.warn('[Drivers Service] API discovery query failed, falling back to local database:', res.error);
    return dbService.getApprovedDrivers();
  },

  // Fetch single driver profile by stable ID from server
  async getDriverByIdAsync(id: string): Promise<Driver | null> {
    const authState = authService.getAuthState();
    const isAdmin = authState.isAdminAuthenticated;
    const isSelfDriver = authState.isDriverAuthenticated && authState.driver?.id === id;

    const endpoint = isAdmin
      ? `/api/admin/all-drivers?id=${encodeURIComponent(id)}`
      : `/api/drivers?id=${encodeURIComponent(id)}`;
    const headers = isAdmin
      ? authService.getAdminAuthHeaders()
      : isSelfDriver
      ? authService.getDriverAuthHeaders()
      : undefined;

    const res = await apiClient.get<{ driver?: Driver; drivers?: Driver[] }>(endpoint, {
      headers,
      fallbackErrorMessage: 'Unable to retrieve driver profile from server.',
    });

    if (res.success && res.data) {
      const driver = res.data.driver || (Array.isArray(res.data.drivers) ? res.data.drivers[0] : null);
      if (driver) {
        try {
          dbService.upsertDriver(driver, false);
        } catch {}
        return driver;
      }
    }

    console.warn(`[Drivers Service] Server query for driver ${id} returned:`, res.error);
    // Fallback to local storage if available
    const local = dbService.getDriverById(id);
    return local || null;
  },

  // Toggle Driver Online / Offline with Server Persistence
  async toggleOnlineAsync(
    id: string,
    isOnline: boolean,
    location?: any
  ): Promise<{ success: boolean; driver?: Driver; error?: string; message?: string }> {
    const headers = await authService.getActorAuthHeaders('driver');
    const res = await apiClient.post<{
      success: boolean;
      driverId: string;
      isOnline: boolean;
      status: string;
      currentWorkStatus: string;
      isBookable: boolean;
      message?: string;
      error?: string;
    }>('/api/drivers', {
      driverId: id,
      isOnline,
      latitude: location?.latitude,
      longitude: location?.longitude,
    }, {
      headers,
      fallbackErrorMessage: 'Could not update online status. Please check your network connection.',
    });

    if (res.success && res.data?.success) {
      // Update local cache
      const updated = dbService.toggleDriverOnline(id, res.data.isOnline, location);
      if (updated) {
        dbService.updateDriverProfile(id, {
          currentWorkStatus: res.data.currentWorkStatus as any,
          lastOnlineAt: new Date().toISOString(),
        });
      }
      return {
        success: true,
        driver: updated || undefined,
        message: res.data.message,
      };
    }

    return {
      success: false,
      error: res.error || res.data?.error || 'Failed to update online status on server.',
    };
  },

  // Register driver with real database persistence
  async registerDriverAsync(
    input: Parameters<typeof dbService.registerDriver>[0] & { idToken?: string; firebaseToken?: string }
  ): Promise<{ success: boolean; driverId?: string; driverCode?: string; error?: string }> {
    const token = input.idToken || input.firebaseToken || (await authService.getFirebaseTokenAsync());
    if (!token) {
      return {
        success: false,
        error: 'Mobile OTP verification is required. Please verify your phone number and try again.',
      };
    }
    const res = await apiClient.post<{ success: boolean; driverId?: string; driverCode?: string; error?: string }>(
      '/api/drivers/register',
      input,
      {
        headers: { Authorization: `Bearer ${token}` },
        timeoutMs: 45000,
        fallbackErrorMessage:
          "We couldn't submit your driver application right now. Your information has not been confirmed as submitted. Please try again shortly.",
      }
    );

    if (res.success && res.data?.success) {
      // Synchronize with local storage only after backend confirmation
      try {
        const { idToken: _omitIdToken, firebaseToken: _omitFbToken, ...driverInput } = input;
        dbService.upsertDriver({
          ...driverInput,
          id: res.data.driverId || `drv-${Date.now()}`,
          driverCode: res.data.driverCode || 'ABC123',
          status: 'Pending',
          isOnline: false,
          isHold: false,
          pendingCommissionFee: 0,
          verificationBadge: false,
          rating: 5.0,
          totalTrips: 0,
          joinedDate: new Date().toISOString().split('T')[0],
        }, true);
      } catch (syncErr: any) {
        console.warn('[Drivers Service] Local storage sync note:', syncErr.message);
      }
      return {
        success: true,
        driverId: res.data.driverId,
        driverCode: res.data.driverCode,
      };
    }

    return {
      success: false,
      error:
        res.error ||
        "We couldn't submit your driver application right now. Your information has not been confirmed as submitted. Please try again shortly.",
    };
  },

  // Approve driver in production database
  async approveDriverAsync(id: string): Promise<boolean> {
    const res = await apiClient.post<{ success: boolean }>(
      '/api/admin/approve',
      { driverId: id },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to approve driver on server.',
      }
    );

    if (res.success) {
      dbService.approveDriver(id);
      return true;
    }

    console.error('[Drivers Service] Approve API error:', res.error);
    return false;
  },

  // Reject driver in production database
  async rejectDriverAsync(id: string, reason?: string): Promise<boolean> {
    const res = await apiClient.post<{ success: boolean }>(
      '/api/admin/reject',
      { driverId: id, reason },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to record driver rejection on server.',
      }
    );

    if (res.success) {
      dbService.rejectDriver(id, reason);
      return true;
    }

    console.error('[Drivers Service] Reject API error:', res.error);
    return false;
  },

  // --- SYNCHRONOUS BACKWARDS-COMPATIBLE HELPERS ---

  getApprovedDrivers(): Driver[] {
    return dbService.getApprovedDrivers();
  },

  getAllDrivers(): Driver[] {
    return dbService.getDrivers();
  },

  getPendingDrivers(): Driver[] {
    return dbService.getPendingDrivers();
  },

  getDriverById(id: string): Driver | undefined {
    return dbService.getDriverById(id);
  },

  // Filter drivers based on customer criteria & sort by distance
  filterDrivers(drivers: Driver[], filters: FilterState, userLocation?: UserLocation): Driver[] {
    const processed = drivers.map(driver => {
      let computedDistance = driver.distanceKm;
      if (
        userLocation &&
        userLocation.latitude &&
        userLocation.longitude &&
        driver.latitude &&
        driver.longitude
      ) {
        const calculated = calculateHaversineDistance(
          userLocation.latitude,
          userLocation.longitude,
          driver.latitude,
          driver.longitude
        );
        if (typeof calculated === 'number' && !isNaN(calculated)) {
          computedDistance = calculated;
        }
      }
      return { ...driver, distanceKm: computedDistance };
    });

    const filtered = processed.filter(driver => {
      if (filters.searchQuery.trim()) {
        const query = filters.searchQuery.toLowerCase();
        const matchesName = driver.name.toLowerCase().includes(query);
        const matchesArea = (driver.livingArea || driver.area || '').toLowerCase().includes(query);
        const matchesCity = driver.city.toLowerCase().includes(query);
        const matchesCode = (driver.driverCode || '').toLowerCase().includes(query);
        if (!matchesName && !matchesArea && !matchesCity && !matchesCode) return false;
      }

      if (filters.service && filters.service !== 'All') {
        if (!driver.services.includes(filters.service as any)) return false;
      }

      if (filters.maxDistance && driver.distanceKm > filters.maxDistance) {
        return false;
      }

      if (filters.minExperience && driver.experienceYears < filters.minExperience) {
        return false;
      }

      if (filters.minRating && driver.rating < filters.minRating) {
        return false;
      }

      if (filters.availableOnly && (!driver.isOnline || driver.isHold || driver.currentWorkStatus === 'on_trip' || driver.currentWorkStatus === 'assigned' || Boolean(driver.activeBookingId))) {
        return false;
      }

      return true;
    });

    // Preserve backend Fisher-Yates equal-visibility rotation (PDF Rule 4)
    return filtered;
  },

  // Update Approved Driver Preferences, Living Area & Outstation Notice Days on Server
  async updatePreferencesAsync(
    driverId: string,
    updates: {
      livingArea?: string;
      services?: string[];
      vehicleCategories?: string[];
      outstationNoticeDays?: number;
      latitude?: number;
      longitude?: number;
    }
  ): Promise<{ success: boolean; error?: string }> {
    const headers = await authService.getActorAuthHeaders('driver');
    const res = await apiClient.post<{ success: boolean; error?: string }>(
      '/api/drivers',
      {
        action: 'update_preferences',
        driverId,
        ...updates,
      },
      { headers, fallbackErrorMessage: 'Failed to save driving preferences to server.' }
    );

    if (res.success && res.data?.success) {
      dbService.updateDriverProfile(driverId, {
        ...(updates.livingArea ? { livingArea: updates.livingArea, area: updates.livingArea } : {}),
        ...(updates.services ? { services: updates.services as any } : {}),
        ...(updates.vehicleCategories ? { vehicleCategories: updates.vehicleCategories as any } : {}),
        ...(updates.outstationNoticeDays !== undefined ? { outstationNoticeDays: updates.outstationNoticeDays } : {}),
      });
      return { success: true };
    }
    return { success: false, error: res.error || res.data?.error };
  },

  // Admin actions (synchronous fallback)
  approveDriver(id: string): Driver | undefined {
    this.approveDriverAsync(id).catch(console.error);
    return dbService.updateDriverStatus(id, 'Approved');
  },

  rejectDriver(id: string, reason?: string): Driver | undefined {
    this.rejectDriverAsync(id, reason).catch(console.error);
    return dbService.updateDriverStatus(id, 'Rejected');
  },

  async toggleHoldAsync(id: string, isHold: boolean): Promise<boolean> {
    const res = await apiClient.post<{ success: boolean }>(
      '/api/admin/approve',
      { driverId: id, action: 'hold', isHold },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to update hold status on server.',
      }
    );

    dbService.toggleDriverHold(id, isHold);
    return res.success;
  },

  toggleHold(id: string, isHold: boolean): Driver | undefined {
    this.toggleHoldAsync(id, isHold).catch(console.error);
    return dbService.toggleDriverHold(id, isHold);
  },

  payCommissionFee(id: string, amount: number = 50): Driver | undefined {
    this.settleCommissionAsync(id).catch(console.error);
    return dbService.payDriverCommissionFee(id, amount);
  },

  async settleCommissionAsync(id: string): Promise<boolean> {
    const res = await apiClient.post<{ success: boolean; message?: string }>(
      '/api/admin/approve',
      { driverId: id, action: 'settle_commission' },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to settle commission and lift hold on server.',
      }
    );

    if (res.success) {
      dbService.updateDriverProfile(id, {
        isHold: false,
        pendingCommissionFee: 0,
        status: 'Approved',
      });
      return true;
    }
    return false;
  },

  async setPaymentDetailsAsync(
    id: string,
    paymentLinkUrl?: string,
    upiId?: string,
    pendingCommissionFee?: number,
    isHold?: boolean
  ): Promise<boolean> {
    const res = await apiClient.post<{ success: boolean; message?: string }>(
      '/api/admin/approve',
      { driverId: id, action: 'set_payment_details', paymentLinkUrl, upiId, pendingCommissionFee, isHold },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to set payment details on server.',
      }
    );

    if (res.success) {
      dbService.updateDriverProfile(id, {
        paymentLinkUrl,
        upiId,
        ...(pendingCommissionFee !== undefined ? { pendingCommissionFee } : {}),
        ...(typeof isHold === 'boolean' ? { isHold } : {}),
      });
      return true;
    }
    return false;
  },

  // Driver actions
  toggleOnline(id: string, isOnline: boolean, location?: any): Driver | undefined {
    return dbService.toggleDriverOnline(id, isOnline, location);
  },

  async updateProfileAsync(
    id: string,
    updates: Partial<Driver> & { documentUpdate?: { type: string; url: string } }
  ): Promise<{ success: boolean; driver?: Driver; error?: string }> {
    const headers = await authService.getActorAuthHeaders('driver');
    const res = await apiClient.post<{ success: boolean; error?: string }>(
      '/api/drivers',
      {
        action: 'update_preferences',
        driverId: id,
        name: updates.name,
        area: updates.area,
        livingArea: updates.livingArea || updates.area,
        experienceYears: updates.experienceYears,
        description: updates.description,
        services: updates.services,
        vehicleCategories: updates.vehicleCategories,
        documentUpdate: updates.documentUpdate,
      },
      { headers, fallbackErrorMessage: 'Failed to save driver profile to server.' }
    );
    if (res.success && res.data?.success) {
      const updated = dbService.updateDriverProfile(id, updates);
      return { success: true, driver: updated };
    }
    return { success: false, error: res.error || res.data?.error };
  },

  async verifyDocumentAsync(
    driverId: string,
    docId: string,
    docStatus: 'Verified' | 'Rejected' | 'Under Review'
  ): Promise<{ success: boolean; allVerified?: boolean; error?: string }> {
    const res = await apiClient.post<{ success: boolean; allVerified?: boolean; error?: string }>(
      '/api/admin/approve',
      { action: 'verify_document', driverId, docId, docStatus },
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to update KYC document status.',
      }
    );
    return {
      success: Boolean(res.success && res.data?.success),
      allVerified: res.data?.allVerified,
      error: res.error || res.data?.error,
    };
  },

  updateProfile(id: string, updates: Partial<Driver>): Driver | undefined {
    this.updateProfileAsync(id, updates).catch(console.error);
    return dbService.updateDriverProfile(id, updates);
  },

  registerDriver(input: Parameters<typeof dbService.registerDriver>[0]): Driver {
    this.registerDriverAsync(input).catch(console.error);
    return dbService.registerDriver(input);
  }
};
