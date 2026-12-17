// Authoritative Server-Driven Trip Timer & Hourly/Daily Billing Calculation Engine

import { Booking, AdminPricingConfig } from '../types';
import {
  calculateTripChargesCore,
  calculateEstimatedFareCore,
} from '../../api/_lib/billing.js';

export interface TripCalculationResult {
  elapsedSeconds: number;
  formattedElapsed: string; // "HH:MM:SS" or "X Days HH:MM:SS"
  billableHours: number;
  timeBasedCharge: number;
  distanceBasedCharge: number;
  nightCharges: number;
  overtimeCharges: number;
  totalEstimatedOrFinal: number;
  isOver24Hours: boolean;
  daysElapsed: number;
}

export const DEFAULT_ADMIN_PRICING_CONFIG: AdminPricingConfig = {
  hourlyRate: 200,
  minimumHours: 2,
  minimumBookingDurationHours: 2,
  partialHourRule: 'ceil_hour',
  dailyRate24h: 2000,
  multiDayDiscountPercent: 10,
  outstationRatePerDay: 2200,
  outstationIncludedKmPerDay: 250,
  outstationExtraKmRate: 12,
  waitingChargePerHour: 99,
  nightAllowance: 300,
  reminderIntervalMinutes: 60,
  locationFreshnessMinutes: 30,
};

// Format elapsed seconds into standard human-readable format
export const formatDuration = (totalSeconds: number): string => {
  if (totalSeconds < 0) totalSeconds = 0;
  const days = Math.floor(totalSeconds / 86400);
  const remainingSecs = totalSeconds % 86400;
  const hours = Math.floor(remainingSecs / 3600);
  const minutes = Math.floor((remainingSecs % 3600) / 60);
  const seconds = remainingSecs % 60;

  const pad = (n: number) => String(n).padStart(2, '0');

  if (days > 0) {
    return `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
};

export class BillingService {
  // Authoritative calculation of elapsed time and itemized charges (shared with server)
  public calculateTripCharges(
    booking: Booking,
    currentTimeMs: number = Date.now()
  ): TripCalculationResult {
    const core = calculateTripChargesCore(booking, currentTimeMs);
    return {
      ...core,
      formattedElapsed: formatDuration(core.elapsedSeconds),
    };
  }

  // Pre-trip transparent fare estimation (shared with server)
  public calculateEstimatedFare(params: {
    serviceType: any;
    hourlyRate: number;
    minimumHours: number;
    partialHourRule: 'ceil_hour' | 'exact_fraction' | '15_min_block';
    dailyRate24h: number;
    multiDayDiscountPercent: number;
    outstationRatePerDay: number;
    outstationIncludedKmPerDay: number;
    outstationExtraKmRate: number;
    nightAllowance: number;
    waitingChargePerHour: number;
    outboundDistanceKm: number;
    outboundDurationMinutes: number;
    returnDistanceKm: number;
    returnDurationMinutes: number;
    isReturnTrip: boolean;
    waitingHours: number;
    expectedTotalDurationHours?: number;
    returnJourneyOption: 'same_day' | 'after_waiting' | 'different_date' | 'one_way';
  }) {
    return calculateEstimatedFareCore({
      ...params,
      serviceType: String(params.serviceType || 'City Driver'),
    });
  }
}

export const billingService = new BillingService();
