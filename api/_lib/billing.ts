import type { Client } from '@libsql/client';

export interface CorePricingSnapshot {
  serviceType: string;
  baseHourlyRate: number;
  minimumHours: number;
  partialHourRule: 'ceil_hour' | 'exact_fraction' | '15_min_block';
  daily24hRate: number;
  overnightCharge: number;
  multiDayDiscountPercent: number;
  includedKmPerDay?: number;
  extraPerKmRate?: number;
  overtimePerHourRate?: number;
  taxPercent?: number;
}

export interface CoreTripCalcInput {
  serviceTitle: string;
  estimatedFare: number;
  tripStartedAt?: string;
  createdAt: string;
  tripCompletedAt?: string;
  actualTraveledKm?: number;
  pricingSnapshot?: CorePricingSnapshot;
}

export interface CoreTripCalcResult {
  elapsedSeconds: number;
  billableHours: number;
  timeBasedCharge: number;
  distanceBasedCharge: number;
  nightCharges: number;
  overtimeCharges: number;
  totalEstimatedOrFinal: number;
  isOver24Hours: boolean;
  daysElapsed: number;
}

export interface AppFareSettings {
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
}

export const DEFAULT_FARE_SETTINGS: AppFareSettings = {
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
};

export async function loadAppFareSettings(db: Client): Promise<AppFareSettings> {
  const settings: AppFareSettings = { ...DEFAULT_FARE_SETTINGS };
  try {
    const res = await db.execute(`SELECT key, value FROM app_settings;`);
    const map: Record<string, string> = {};
    for (const r of res.rows) {
      map[String(r.key)] = String(r.value);
    }
    if (map['hourly_rate']) settings.hourlyRate = Number(map['hourly_rate']) || 200;
    if (map['minimum_hours']) settings.minimumHours = Number(map['minimum_hours']) || 2;
    if (map['daily_rate_24h']) settings.dailyRate24h = Number(map['daily_rate_24h']) || 2000;
    if (map['outstation_rate_per_day']) settings.outstationRatePerDay = Number(map['outstation_rate_per_day']) || 2200;
    if (map['outstation_included_km']) settings.outstationIncludedKmPerDay = Number(map['outstation_included_km']) || 250;
    if (map['outstation_extra_km_rate']) settings.outstationExtraKmRate = Number(map['outstation_extra_km_rate']) || 12;
    if (map['waiting_charge_per_hour']) settings.waitingChargePerHour = Number(map['waiting_charge_per_hour']) || 99;
    if (map['night_allowance']) settings.nightAllowance = Number(map['night_allowance']) || 300;
    if (map['multi_day_discount_percent']) settings.multiDayDiscountPercent = Number(map['multi_day_discount_percent']) || 10;
    if (map['commission_percent']) settings.commissionPercent = Number(map['commission_percent']) || 10;
  } catch {}
  return settings;
}

export function buildPricingSnapshotFromSettings(
  serviceTitle: string,
  settings: AppFareSettings
): CorePricingSnapshot {
  const isOutstation = serviceTitle === 'Outstation Driver';
  return {
    serviceType: serviceTitle,
    baseHourlyRate: settings.hourlyRate,
    minimumHours: isOutstation ? Math.max(12, settings.minimumHours) : settings.minimumHours,
    partialHourRule: 'ceil_hour',
    daily24hRate: isOutstation ? settings.outstationRatePerDay : settings.dailyRate24h,
    overnightCharge: settings.nightAllowance,
    multiDayDiscountPercent: settings.multiDayDiscountPercent,
    includedKmPerDay: settings.outstationIncludedKmPerDay,
    extraPerKmRate: settings.outstationExtraKmRate,
    overtimePerHourRate: settings.waitingChargePerHour,
    taxPercent: 0,
  };
}

export function calculateTripChargesCore(
  booking: CoreTripCalcInput,
  currentTimeMs: number = Date.now()
): CoreTripCalcResult {
  const startTimeStr = booking.tripStartedAt || booking.createdAt;
  const startMs = new Date(startTimeStr).getTime();
  const safeStartMs = Number.isFinite(startMs) ? startMs : currentTimeMs;

  const endMs = booking.tripCompletedAt
    ? new Date(booking.tripCompletedAt).getTime()
    : currentTimeMs;
  const safeEndMs = Number.isFinite(endMs) ? endMs : currentTimeMs;

  const elapsedSeconds = Math.max(0, Math.floor((safeEndMs - safeStartMs) / 1000));
  const totalHoursExact = elapsedSeconds / 3600;
  const daysElapsed = Math.floor(elapsedSeconds / 86400);
  const isOver24Hours = daysElapsed >= 1;

  const snapshot: CorePricingSnapshot = booking.pricingSnapshot || {
    serviceType: booking.serviceTitle,
    baseHourlyRate: booking.estimatedFare > 2000 ? 250 : 200,
    minimumHours: booking.serviceTitle === 'Outstation Driver' ? 12 : 2,
    partialHourRule: 'ceil_hour',
    daily24hRate: 2000,
    overnightCharge: 300,
    multiDayDiscountPercent: 10,
    includedKmPerDay: 250,
    extraPerKmRate: 12,
    overtimePerHourRate: 99,
    taxPercent: 0,
  };

  let calculatedHours = totalHoursExact;
  if (snapshot.partialHourRule === 'ceil_hour') {
    calculatedHours = Math.ceil(totalHoursExact);
  } else if (snapshot.partialHourRule === '15_min_block') {
    calculatedHours = Math.ceil(totalHoursExact * 4) / 4;
  } else {
    calculatedHours = Number(totalHoursExact.toFixed(2));
  }

  const billableHours = Math.max(snapshot.minimumHours, calculatedHours);

  let timeBasedCharge = 0;
  if (daysElapsed >= 1) {
    const dailyBase = daysElapsed * snapshot.daily24hRate;
    const remainingHours = Math.max(0, billableHours - daysElapsed * 24);
    const remainingCharge = remainingHours * snapshot.baseHourlyRate;
    timeBasedCharge = dailyBase + remainingCharge;

    if (daysElapsed >= 2 && snapshot.multiDayDiscountPercent > 0) {
      const discount = (timeBasedCharge * snapshot.multiDayDiscountPercent) / 100;
      timeBasedCharge = Math.round(timeBasedCharge - discount);
    }
  } else {
    timeBasedCharge = Math.round(billableHours * snapshot.baseHourlyRate);
  }

  let distanceBasedCharge = 0;
  const actualKm = Number(booking.actualTraveledKm) || 0;
  const includedKm = (snapshot.includedKmPerDay || 250) * Math.max(1, daysElapsed);

  if (actualKm > includedKm && snapshot.extraPerKmRate) {
    const extraKm = actualKm - includedKm;
    distanceBasedCharge = Math.round(extraKm * snapshot.extraPerKmRate);
  }

  const startDate = new Date(safeStartMs);
  const endDate = new Date(safeEndMs);
  const spansNight = startDate.getHours() >= 22 || endDate.getHours() <= 6 || elapsedSeconds > 43200;
  const nightCharges = spansNight ? snapshot.overnightCharge : 0;

  const totalEstimatedOrFinal = timeBasedCharge + distanceBasedCharge + nightCharges;

  return {
    elapsedSeconds,
    billableHours,
    timeBasedCharge,
    distanceBasedCharge,
    nightCharges,
    overtimeCharges: 0,
    totalEstimatedOrFinal,
    isOver24Hours,
    daysElapsed,
  };
}

export function calculateEstimatedFareCore(params: {
  serviceType: string;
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
  const outboundDistanceKm = Number((params.outboundDistanceKm || 0).toFixed(1));
  const returnDistanceKm = params.isReturnTrip ? Number((params.returnDistanceKm || 0).toFixed(1)) : 0;
  const totalRoadDistanceKm = Number((outboundDistanceKm + returnDistanceKm).toFixed(1));

  const outboundDrivingMinutes = Math.round(params.outboundDurationMinutes || 0);
  const returnDrivingMinutes = params.isReturnTrip ? Math.round(params.returnDurationMinutes || 0) : 0;
  const totalDrivingMinutes = outboundDrivingMinutes + returnDrivingMinutes;
  const totalDrivingHours = Number((totalDrivingMinutes / 60).toFixed(1));

  const waitingHours = Math.max(0, Number(params.waitingHours || 0));

  const requiredDrivingAndWaitingHours = Number((totalDrivingHours + waitingHours).toFixed(1));
  const expectedTotalDurationHours = Math.max(
    params.minimumHours,
    params.expectedTotalDurationHours !== undefined && params.expectedTotalDurationHours > 0
      ? params.expectedTotalDurationHours
      : requiredDrivingAndWaitingHours
  );

  let roundedHours = expectedTotalDurationHours;
  if (params.partialHourRule === 'ceil_hour') {
    roundedHours = Math.ceil(expectedTotalDurationHours);
  } else if (params.partialHourRule === '15_min_block') {
    roundedHours = Math.ceil(expectedTotalDurationHours * 4) / 4;
  } else {
    roundedHours = Number(expectedTotalDurationHours.toFixed(2));
  }

  const billableHours = Math.max(params.minimumHours, roundedHours);
  const effectiveHourlyRate = params.hourlyRate || 200;

  let timeBasedCharge = 0;
  let billingMethod: 'hourly' | 'daily_package' | 'multi_day' | 'package' = 'hourly';

  if (billableHours >= 24) {
    const days = Math.floor(billableHours / 24);
    const remainingHours = billableHours % 24;
    const dailyRate = params.serviceType === 'Outstation Driver' ? params.outstationRatePerDay : params.dailyRate24h;
    let dailyBase = days * dailyRate;

    if (days >= 2 && params.multiDayDiscountPercent > 0) {
      dailyBase = Math.round(dailyBase * (1 - params.multiDayDiscountPercent / 100));
      billingMethod = 'multi_day';
    } else {
      billingMethod = 'daily_package';
    }

    const remainingCharge = Math.round(remainingHours * effectiveHourlyRate);
    timeBasedCharge = dailyBase + remainingCharge;
  } else if (billableHours === 12) {
    timeBasedCharge = Math.round(billableHours * effectiveHourlyRate);
    billingMethod = 'package';
  } else {
    timeBasedCharge = Math.round(billableHours * effectiveHourlyRate);
    billingMethod = 'hourly';
  }

  let distanceBasedCharge = 0;
  let includedKm = 0;
  let extraKm = 0;

  if (params.serviceType === 'Outstation Driver') {
    const days = Math.max(1, Math.ceil(billableHours / 24));
    includedKm = (params.outstationIncludedKmPerDay || 250) * days;
    if (totalRoadDistanceKm > includedKm) {
      extraKm = Number((totalRoadDistanceKm - includedKm).toFixed(1));
      distanceBasedCharge = Math.round(extraKm * (params.outstationExtraKmRate || 12));
    }
  }

  let nightCharges = 0;
  if (params.returnJourneyOption === 'different_date' || waitingHours >= 8 || billableHours >= 24) {
    nightCharges = params.nightAllowance || 0;
  }

  const taxesAndFees = 0;
  const totalEstimatedFare = timeBasedCharge + distanceBasedCharge + nightCharges + taxesAndFees;

  return {
    totalEstimatedFare,
    timeBasedCharge,
    distanceBasedCharge,
    nightCharges,
    taxesAndFees,
    billingMethod,
    billableHours,
    effectiveHourlyRate,
    outboundDistanceKm,
    returnDistanceKm,
    totalRoadDistanceKm,
    outboundDrivingMinutes,
    returnDrivingMinutes,
    totalDrivingMinutes,
    totalDrivingHours,
    waitingHours,
    expectedTotalDurationHours,
    includedKm,
    extraKm,
  };
}
