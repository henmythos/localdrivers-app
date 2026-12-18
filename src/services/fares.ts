import { apiClient } from './apiClient';
import { authService } from './auth';
import { dbService } from './database';

export interface PlatformFares {
  hourlyRate: number;
  minimumHours: number;
  dailyRate24h: number;
  outstationRatePerDay: number;
  outstationIncludedKmPerDay: number;
  outstationExtraKmRate: number;
  waitingChargePerHour: number;
  nightAllowance: number;
  multiDayDiscountPercent: number;
  commissionPercent: number;
  adminUpiId: string;
}

export const DEFAULT_PLATFORM_FARES: PlatformFares = {
  hourlyRate: 200,
  minimumHours: 2,
  dailyRate24h: 2000,
  outstationRatePerDay: 2200,
  outstationIncludedKmPerDay: 250,
  outstationExtraKmRate: 12,
  waitingChargePerHour: 99,
  nightAllowance: 300,
  multiDayDiscountPercent: 10,
  commissionPercent: 10,
  adminUpiId: 'localdrivers.in@okaxis',
};

let lastLiveFaresFetchMs = 0;
let cachedLiveFaresPromise: Promise<PlatformFares> | null = null;
const FARES_TTL_MS = 60_000;

export const faresService = {
  getCachedFares(): PlatformFares {
    const cfg = dbService.getAdminPricingConfig();
    const storedCommission = Number(localStorage.getItem('localdrivers_commission_percent')) || 10;
    const storedUpi = localStorage.getItem('localdrivers_admin_upi_id') || DEFAULT_PLATFORM_FARES.adminUpiId;
    return {
      hourlyRate: cfg.hourlyRate || DEFAULT_PLATFORM_FARES.hourlyRate,
      minimumHours: cfg.minimumHours || DEFAULT_PLATFORM_FARES.minimumHours,
      dailyRate24h: cfg.dailyRate24h || DEFAULT_PLATFORM_FARES.dailyRate24h,
      outstationRatePerDay: cfg.outstationRatePerDay || DEFAULT_PLATFORM_FARES.outstationRatePerDay,
      outstationIncludedKmPerDay: cfg.outstationIncludedKmPerDay || DEFAULT_PLATFORM_FARES.outstationIncludedKmPerDay,
      outstationExtraKmRate: cfg.outstationExtraKmRate || DEFAULT_PLATFORM_FARES.outstationExtraKmRate,
      waitingChargePerHour: cfg.waitingChargePerHour || DEFAULT_PLATFORM_FARES.waitingChargePerHour,
      nightAllowance: cfg.nightAllowance || DEFAULT_PLATFORM_FARES.nightAllowance,
      multiDayDiscountPercent: cfg.multiDayDiscountPercent ?? DEFAULT_PLATFORM_FARES.multiDayDiscountPercent,
      commissionPercent: storedCommission,
      adminUpiId: storedUpi,
    };
  },

  applyFaresLocally(fares: Partial<PlatformFares>): PlatformFares {
    const merged: PlatformFares = {
      ...this.getCachedFares(),
      ...fares,
    };
    dbService.updateAdminPricingConfig({
      hourlyRate: merged.hourlyRate,
      minimumHours: merged.minimumHours,
      minimumBookingDurationHours: merged.minimumHours,
      dailyRate24h: merged.dailyRate24h,
      outstationRatePerDay: merged.outstationRatePerDay,
      outstationIncludedKmPerDay: merged.outstationIncludedKmPerDay,
      outstationExtraKmRate: merged.outstationExtraKmRate,
      waitingChargePerHour: merged.waitingChargePerHour,
      nightAllowance: merged.nightAllowance,
      multiDayDiscountPercent: merged.multiDayDiscountPercent,
    });
    localStorage.setItem('localdrivers_commission_percent', String(merged.commissionPercent));
    if (merged.adminUpiId) {
      localStorage.setItem('localdrivers_admin_upi_id', merged.adminUpiId);
    }

    // Keep service categories in sync so all screens show updated Admin rates immediately
    const services = dbService.getServices();
    const citySrv = services.find(s => s.title === 'City Driver');
    if (citySrv) {
      dbService.updateServiceCategory({
        ...citySrv,
        startingPrice: merged.hourlyRate,
        extraHourRate: merged.hourlyRate,
        minimumHours: merged.minimumHours,
        nightAllowance: merged.nightAllowance,
      });
    }
    const outSrv = services.find(s => s.title === 'Outstation Driver');
    if (outSrv) {
      dbService.updateServiceCategory({
        ...outSrv,
        startingPrice: merged.outstationRatePerDay,
        outstationPerKmRate: merged.outstationExtraKmRate,
        nightAllowance: merged.nightAllowance,
      });
    }

    return merged;
  },

  async getLiveFaresAsync(forceRefresh = false): Promise<PlatformFares> {
    const now = Date.now();
    if (!forceRefresh && lastLiveFaresFetchMs > 0 && now - lastLiveFaresFetchMs < FARES_TTL_MS) {
      return this.getCachedFares();
    }
    if (!forceRefresh && cachedLiveFaresPromise) {
      return cachedLiveFaresPromise;
    }

    cachedLiveFaresPromise = apiClient
      .get<{ success: boolean; fares?: Partial<PlatformFares> }>('/api/fares', {
        fallbackErrorMessage: 'Could not load live platform fares.',
      })
      .then((res) => {
        lastLiveFaresFetchMs = Date.now();
        if (res.success && res.data?.fares) {
          return this.applyFaresLocally(res.data.fares);
        }
        return this.getCachedFares();
      })
      .finally(() => {
        cachedLiveFaresPromise = null;
      });

    return cachedLiveFaresPromise;
  },

  async updateLiveFaresAsync(
    updates: Partial<PlatformFares>
  ): Promise<{ success: boolean; fares?: PlatformFares; error?: string }> {
    const merged = this.applyFaresLocally(updates);
    const res = await apiClient.post<{ success: boolean; fares?: Partial<PlatformFares>; error?: string }>(
      '/api/fares',
      merged,
      {
        headers: authService.getAdminAuthHeaders(),
        fallbackErrorMessage: 'Failed to save platform fares to server.',
      }
    );

    if (res.success && res.data?.success) {
      return { success: true, fares: merged };
    }
    return {
      success: false,
      fares: merged,
      error: res.error || res.data?.error || 'Failed to persist fares to server.',
    };
  },
};
