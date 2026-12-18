import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  X, CheckCircle2, Calendar, Clock, MapPin,
  Car, ShieldCheck, ArrowRight, ArrowLeft, Star, Plus, Trash2,
  ExternalLink, AlertCircle, Lock, Users
} from 'lucide-react';
import { Driver, ServiceType, Booking, TripStop, AdminPricingConfig, UserLocation } from '../../types';
import { bookingsService } from '../../services/bookings';
import { dbService } from '../../services/database';
import { routingService, RouteResult } from '../../services/routing';
import { gpsService } from '../../services/gps';
import { billingService } from '../../services/billing';
import { locationService, buildGoogleMapsLocationUrl } from '../../services/location';
import { LocationSearchInput } from './LocationSearchInput';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { useAuth } from '../../context/AuthContext';
import { PhoneOtpAuthBox } from '../common/PhoneOtpAuthBox';
import { faresService } from '../../services/fares';
import { resolveDriverPhoto, handleDriverPhotoError } from '../../utils/avatar';

interface BookingModalProps {
  driver: Driver;
  eligibleDrivers?: Driver[];
  preselectedService?: ServiceType;
  initialUserLocation?: UserLocation;
  initialPickup?: string;
  initialDrop?: string;
  initialStops?: TripStop[];
  initialDays?: number;
  initialPickupCoords?: { latitude: number; longitude: number };
  initialDropCoords?: { latitude: number; longitude: number };
  initialVehicleType?: string;
  initialTransmission?: 'Manual' | 'Automatic';
  initialVehicleModel?: string;
  initialDate?: string;
  initialTime?: string;
  onClose: () => void;
  onBookingComplete: (booking: Booking) => void;
}

export const BookingModal: React.FC<BookingModalProps> = ({
  driver,
  eligibleDrivers,
  preselectedService,
  initialUserLocation,
  initialPickup,
  initialDrop,
  initialStops,
  initialDays,
  initialPickupCoords,
  initialDropCoords,
  initialVehicleType,
  initialTransmission,
  initialVehicleModel,
  initialDate,
  initialTime,
  onClose,
  onBookingComplete,
}) => {
  const navigate = useNavigate();
  useBodyScrollLock(true, onClose);
  const { user, isSignedIn } = useAuth();
  const [step, setStep] = useState<number>(1);
  const [activeDriver, setActiveDriver] = useState<Driver>(driver);
  const [showDriverSwitcher, setShowDriverSwitcher] = useState(false);

  const resolveInitialService = (): ServiceType => {
    if (preselectedService === 'Outstation Driver' || (preselectedService as string) === 'Outstation') {
      return 'Outstation Driver';
    }
    if (preselectedService === 'City Driver' || (preselectedService as string) === 'City') {
      return 'City Driver';
    }
    return driver.services.includes('City Driver') ? 'City Driver' : (driver.services[0] || 'City Driver');
  };

  const [selectedService, setSelectedService] = useState<ServiceType>(resolveInitialService());
  const [, setLiveFaresVersion] = useState(0);

  useEffect(() => {
    faresService.getLiveFaresAsync().then(() => setLiveFaresVersion(v => v + 1)).catch(() => {});
  }, []);

  const adminConfig: AdminPricingConfig = dbService.getAdminPricingConfig();
  const serviceConfig = dbService.getServiceByTitle(selectedService);

  const [customerName, setCustomerName] = useState(() =>
    localStorage.getItem('localdrivers_customer_name') || ''
  );
  const [customerPhone, setCustomerPhone] = useState(() =>
    localStorage.getItem('localdrivers_verified_customer_phone') || ''
  );

  useEffect(() => {
    if (isSignedIn && user) {
      if (!customerName) {
        const fullName = user.fullName || user.firstName || '';
        if (fullName) setCustomerName(fullName);
      }
      const verifiedPhone = user.phoneDigits10 || (user.phoneNumber ? user.phoneNumber.replace(/\D/g, '').slice(-10) : '');
      if (!customerPhone && verifiedPhone) {
        setCustomerPhone(verifiedPhone);
      }
    }
  }, [isSignedIn, user]);

  // Locations & Coordinates
  const initialStoredLocation = initialUserLocation || locationService.getStoredLocation();
  const hasExplicitStoredPickup = Boolean(
    initialStoredLocation?.address &&
    initialStoredLocation.latitude &&
    initialStoredLocation.longitude
  );

  const [pickupLocation, setPickupLocation] = useState(() =>
    initialPickup || (hasExplicitStoredPickup ? initialStoredLocation.address : 'Road No. 36, Jubilee Hills, Hyderabad')
  );
  const [pickupCoords, setPickupCoords] = useState<{ latitude: number; longitude: number }>(() =>
    initialPickupCoords ||
    (hasExplicitStoredPickup
      ? { latitude: initialStoredLocation.latitude, longitude: initialStoredLocation.longitude }
      : { latitude: 17.4319, longitude: 78.4073 })
  );

  const [destinationLocation, setDestinationLocation] = useState(
    initialDrop || 'Inorbit Mall, Madhapur, Hyderabad'
  );
  const [destinationCoords, setDestinationCoords] = useState<{ latitude: number; longitude: number }>(
    initialDropCoords || { latitude: 17.4356, longitude: 78.3869 }
  );

  const [intermediateStops, setIntermediateStops] = useState<TripStop[]>(() => initialStops || []);
  const [isReturnTrip, setIsReturnTrip] = useState(false);
  const [isGpsLocating, setIsGpsLocating] = useState(false);

  // Schedule & Separate Duration
  const todayStr = new Date().toISOString().split('T')[0];
  const [date, setDate] = useState<string>(initialDate || todayStr);
  const [time, setTime] = useState<string>(() => {
    if (resolveInitialService() === 'Outstation Driver' && (!initialTime || initialTime.includes('ASAP'))) {
      return '10:00';
    }
    return initialTime || 'Instant ASAP (Within 15 Mins)';
  });

  const [plannedHours, setPlannedHours] = useState<number>(() => {
    if (resolveInitialService() === 'Outstation Driver') {
      return (initialDays && initialDays >= 1 ? initialDays : 1) * 24;
    }
    return adminConfig.minimumHours || 2;
  });

  const [returnJourneyOption, setReturnJourneyOption] = useState<'same_day' | 'after_waiting' | 'different_date' | 'one_way'>('one_way');
  const [waitingHours, setWaitingHours] = useState<number>(0);

  // Vehicle & Preferences
  const [transmission, setTransmission] = useState<'Manual' | 'Automatic'>(initialTransmission || 'Manual');
  const [vehicleType, setVehicleType] = useState<string>(initialVehicleType || 'Sedan');
  const [vehicleModel, setVehicleModel] = useState(initialVehicleModel || '');
  const [notes, setNotes] = useState('');

  // Road route distance estimate (computed locally without external network calls)
  const [routeResult, setRouteResult] = useState<RouteResult | null>(null);
  useEffect(() => {
    let isCancelled = false;
    const validStops = intermediateStops
      .filter(s => s.latitude !== 0 && s.longitude !== 0)
      .map(s => ({ latitude: s.latitude, longitude: s.longitude }));
    routingService.calculateRoadRoute(pickupCoords, destinationCoords, validStops, isReturnTrip).then((res) => {
      if (!isCancelled) setRouteResult(res);
    });
    return () => {
      isCancelled = true;
    };
  }, [pickupCoords, destinationCoords, intermediateStops, isReturnTrip]);

  // Booking response
  const [createdBooking, setCreatedBooking] = useState<Booking | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  const handleSelectServiceMode = (mode: ServiceType) => {
    setSelectedService(mode);
    if (mode === 'Outstation Driver') {
      if (time.includes('ASAP')) setTime('10:00');
      setPlannedHours(prev => (prev >= 12 ? prev : 24));
    } else {
      setPlannedHours(adminConfig.minimumHours || 2);
      setIsReturnTrip(false);
      setReturnJourneyOption('one_way');
      setWaitingHours(0);
    }
  };

  const handleUseGpsForPickup = async () => {
    setIsGpsLocating(true);
    try {
      const geo = await gpsService.captureEventLocation('Manual Refresh');
      if (geo.source === 'gps') {
        const resolved = await locationService.reverseGeocode(geo.latitude, geo.longitude);
        const resolvedAddr = resolved?.address || geo.address || `Current Location (${geo.latitude}, ${geo.longitude})`;
        setPickupCoords({ latitude: geo.latitude, longitude: geo.longitude });
        setPickupLocation(resolvedAddr);
        locationService.saveLocation({
          latitude: geo.latitude,
          longitude: geo.longitude,
          address: resolvedAddr,
          area: resolved?.area || resolvedAddr.split(',')[0] || 'Hyderabad',
          city: resolved?.city || 'Hyderabad',
          isFallback: false,
        });
      } else {
        alert(geo.address || 'Unable to capture live location. Please check location permissions or type your pickup address.');
      }
    } finally {
      setIsGpsLocating(false);
    }
  };

  const handleAddStop = () => {
    if (intermediateStops.length >= 4) return;
    setIntermediateStops(prev => [
      ...prev,
      { id: `stop-${Date.now()}-${Math.floor(Math.random() * 1000)}`, address: '', latitude: 0, longitude: 0 },
    ]);
  };

  const handleUpdateStop = (id: string, updates: Partial<TripStop>) => {
    setIntermediateStops(prev => prev.map(s => (s.id === id ? { ...s, ...updates } : s)));
  };

  const handleRemoveStop = (id: string) => {
    setIntermediateStops(prev => prev.filter(s => s.id !== id));
  };

  const outboundKm = routeResult?.outboundDistanceKm || 10;
  const returnKm = isReturnTrip ? (routeResult?.returnDistanceKm || 10) : 0;
  const outboundMins = routeResult?.durationMinutes
    ? Math.round(isReturnTrip ? routeResult.durationMinutes / 2 : routeResult.durationMinutes)
    : 30;
  const returnMins = isReturnTrip ? outboundMins : 0;

  const effectiveWaitingHours = isReturnTrip ? waitingHours : 0;
  const minRequiredHours = selectedService === 'Outstation Driver' ? 12 : (adminConfig.minimumHours || serviceConfig?.minimumHours || 2);
  const expectedTotalDurationHours = Math.max(
    minRequiredHours,
    plannedHours + effectiveWaitingHours
  );

  const estimatedFareResult = useMemo(() => {
    return billingService.calculateEstimatedFare({
      serviceType: selectedService,
      hourlyRate: adminConfig.hourlyRate || activeDriver.startingPrice || 200,
      minimumHours: minRequiredHours,
      partialHourRule: adminConfig.partialHourRule,
      dailyRate24h: adminConfig.dailyRate24h,
      multiDayDiscountPercent: adminConfig.multiDayDiscountPercent,
      outstationRatePerDay: adminConfig.outstationRatePerDay,
      outstationIncludedKmPerDay: adminConfig.outstationIncludedKmPerDay,
      outstationExtraKmRate: adminConfig.outstationExtraKmRate,
      nightAllowance: adminConfig.nightAllowance,
      waitingChargePerHour: adminConfig.waitingChargePerHour,
      outboundDistanceKm: outboundKm,
      outboundDurationMinutes: outboundMins,
      returnDistanceKm: returnKm,
      returnDurationMinutes: returnMins,
      isReturnTrip,
      waitingHours: effectiveWaitingHours,
      returnJourneyOption,
      expectedTotalDurationHours,
    });
  }, [
    selectedService, adminConfig, activeDriver.startingPrice, minRequiredHours,
    outboundKm, outboundMins, returnKm, returnMins, isReturnTrip,
    effectiveWaitingHours, returnJourneyOption, expectedTotalDurationHours
  ]);

  const switchableDrivers = useMemo(() => {
    const base = eligibleDrivers && eligibleDrivers.length > 0 ? eligibleDrivers : [activeDriver];
    return base.filter(d => d.isOnline && !d.isHold && d.currentWorkStatus !== 'on_trip' && d.currentWorkStatus !== 'assigned');
  }, [eligibleDrivers, activeDriver]);

  const generatedPickupMapUrl = buildGoogleMapsLocationUrl(
    pickupCoords?.latitude,
    pickupCoords?.longitude,
    pickupLocation
  );

  const handleConfirmBooking = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setSubmissionError(null);

    const vehicleDetail = vehicleModel.trim() ? `${vehicleModel.trim()} (${transmission})` : `${transmission} Transmission`;
    const fullNotes = `Vehicle: ${vehicleType} - ${vehicleDetail}${notes.trim() ? ` • ${notes.trim()}` : ''}`;

    const bookingPayload = {
      driverId: activeDriver.id,
      driverName: activeDriver.name,
      driverPhoto: activeDriver.photo,
      driverPhone: activeDriver.phone,
      driverCode: activeDriver.driverCode,
      serviceTitle: selectedService,
      customerName: customerName.trim() || 'Customer',
      customerPhone: customerPhone.replace(/\D/g, '').slice(-10),
      customerEmail: user?.email || undefined,
      customerId: user?.id || undefined,
      pickupLocation,
      destinationLocation,
      vehicleType,
      vehicleModel: vehicleModel.trim() || undefined,
      date,
      time,
      notes: fullNotes,
      estimatedFare: estimatedFareResult.totalEstimatedFare,

      pickupCoords,
      pickupMapUrl: generatedPickupMapUrl,
      destinationCoords,
      intermediateStops: intermediateStops.filter(s => s.latitude !== 0 && s.longitude !== 0),
      isReturnTrip,
      estimatedDistanceKm: estimatedFareResult.totalRoadDistanceKm,
      estimatedOutboundDistanceKm: estimatedFareResult.outboundDistanceKm,
      estimatedOutboundDurationMinutes: estimatedFareResult.outboundDrivingMinutes,
      estimatedReturnDurationMinutes: estimatedFareResult.returnDrivingMinutes,
      expectedWaitingHours: effectiveWaitingHours,
      expectedTotalDurationHours: estimatedFareResult.expectedTotalDurationHours,
      returnJourneyOption,
      billingMethod: estimatedFareResult.billingMethod,
      estimatedTimeBasedCharge: estimatedFareResult.timeBasedCharge,
      estimatedDistanceBasedCharge: estimatedFareResult.distanceBasedCharge,
      estimatedTaxesAndFees: estimatedFareResult.taxesAndFees,
      durationHours: estimatedFareResult.expectedTotalDurationHours,

      pricingSnapshot: {
        serviceType: selectedService,
        baseHourlyRate: adminConfig.hourlyRate || activeDriver.startingPrice || 200,
        hourlyRate: adminConfig.hourlyRate || activeDriver.startingPrice || 200,
        minimumHours: minRequiredHours,
        partialHourRule: adminConfig.partialHourRule,
        daily24hRate: selectedService === 'Outstation Driver' ? adminConfig.outstationRatePerDay : adminConfig.dailyRate24h,
        overnightCharge: adminConfig.nightAllowance,
        multiDayDiscountPercent: adminConfig.multiDayDiscountPercent,
        includedKmPerDay: adminConfig.outstationIncludedKmPerDay,
        extraPerKmRate: adminConfig.outstationExtraKmRate,
        waitingChargePerHour: adminConfig.waitingChargePerHour,
      },
    };

    try {
      const res = await bookingsService.createBookingAsync(bookingPayload);
      if (res.success && res.booking) {
        if (customerName.trim()) {
          localStorage.setItem('localdrivers_customer_name', customerName.trim());
        }
        const cleanPhone = customerPhone.replace(/\D/g, '').slice(-10);
        if (cleanPhone) {
          localStorage.setItem('localdrivers_verified_customer_phone', cleanPhone);
        }
        setCreatedBooking(res.booking);
        setStep(4);
        onBookingComplete(res.booking);
      } else {
        setSubmissionError(res.error || 'This driver is no longer available. Please pick another driver.');
      }
    } catch (err: any) {
      setSubmissionError(err.message || 'Unable to send booking request. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return createPortal(
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-start md:items-center justify-center p-2 sm:p-4 bg-slate-950/65 backdrop-blur-xs overflow-y-auto modal-overlay-container overscroll-contain"
    >
      <div
        className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-xl border border-slate-200 relative my-auto max-h-[94vh] flex flex-col overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Clean Brand Header */}
        <div className="bg-brand-600 text-white p-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={resolveDriverPhoto(activeDriver.photo, activeDriver.name)}
              onError={(e) => handleDriverPhotoError(e, activeDriver.name)}
              alt={activeDriver.name}
              className="w-11 h-11 rounded-xl object-cover border border-white/30 shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="font-bold text-sm text-white truncate">{activeDriver.name}</h3>
                {activeDriver.verificationBadge && (
                  <ShieldCheck className="w-4 h-4 text-emerald-300 shrink-0" />
                )}
              </div>
              <p className="text-[11px] text-brand-100 flex items-center gap-1.5 truncate">
                <span>{activeDriver.livingArea || activeDriver.area || 'Hyderabad'}</span>
                <span>•</span>
                <Star className="w-3 h-3 fill-amber-300 text-amber-300 inline shrink-0" />
                <span>{activeDriver.rating} ({activeDriver.totalTrips} trips)</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center text-white transition-colors cursor-pointer shrink-0"
            aria-label="Close booking modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Indicator */}
        {step < 4 && (
          <div className="bg-slate-50 border-b border-slate-200 px-4 py-2.5 flex items-center justify-between text-[11px] shrink-0">
            <div className="flex items-center gap-3 font-bold">
              {[
                { num: 1, label: 'Service' },
                { num: 2, label: 'Journey' },
                { num: 3, label: 'Confirm' },
              ].map((s) => (
                <button
                  key={s.num}
                  type="button"
                  disabled={s.num > step}
                  onClick={() => s.num < step && setStep(s.num)}
                  className={`flex items-center gap-1 ${
                    step === s.num
                      ? 'text-brand-700 font-extrabold'
                      : step > s.num
                      ? 'text-emerald-700 cursor-pointer'
                      : 'text-slate-400'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black ${
                      step === s.num
                        ? 'bg-brand-600 text-white'
                        : step > s.num
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {step > s.num ? '✓' : s.num}
                  </span>
                  <span>{s.label}</span>
                </button>
              ))}
            </div>
            <div className="text-right">
              <span className="text-slate-500 mr-1">Est.</span>
              <span className="text-sm font-black text-brand-700">₹{estimatedFareResult.totalEstimatedFare}</span>
            </div>
          </div>
        )}

        {/* Modal Body */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 overscroll-contain space-y-4">

          {/* STEP 1 — SELECT SERVICE */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h4 className="text-lg font-black text-slate-900">Select Driver Service</h4>
                <p className="text-xs text-slate-500 mt-0.5">Choose how you need a driver for your vehicle.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => handleSelectServiceMode('City Driver')}
                  className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                    selectedService === 'City Driver'
                      ? 'border-brand-600 bg-brand-50 text-slate-900 ring-2 ring-brand-500/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                      <Car className="w-4 h-4 text-brand-600" />
                      Now / In City
                    </span>
                    {selectedService === 'City Driver' && (
                      <CheckCircle2 className="w-4 h-4 text-brand-600" />
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-1.5">Local city errands, office, or family travel.</p>
                  <div className="mt-3 pt-2 border-t border-slate-200/70 text-xs font-extrabold text-brand-700">
                    ₹{adminConfig.hourlyRate || 200}/hr • Min {adminConfig.minimumHours || 2} hrs (₹{(adminConfig.hourlyRate || 200) * (adminConfig.minimumHours || 2)})
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectServiceMode('Outstation Driver')}
                  className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                    selectedService === 'Outstation Driver'
                      ? 'border-brand-600 bg-brand-50 text-slate-900 ring-2 ring-brand-500/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                      <MapPin className="w-4 h-4 text-brand-600" />
                      For Later / Outstation
                    </span>
                    {selectedService === 'Outstation Driver' && (
                      <CheckCircle2 className="w-4 h-4 text-brand-600" />
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-1.5">Highway and multi-day trips outside the city.</p>
                  <div className="mt-3 pt-2 border-t border-slate-200/70 text-xs font-extrabold text-brand-700">
                    ₹{(adminConfig.outstationRatePerDay || 2200).toLocaleString('en-IN')}/day • {adminConfig.outstationIncludedKmPerDay || 250} km/day included
                  </div>
                </button>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="w-full sm:w-auto px-6 py-3 bg-brand-600 hover:bg-brand-700 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Next: Journey Details</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 2 — JOURNEY DETAILS */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h4 className="text-lg font-black text-slate-900">Journey Details</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Enter pickup, destination, pickup schedule, and expected duration.
                </p>
              </div>

              {/* Single clean Pickup field + single Use Current Location control */}
              <div className="space-y-1">
                <LocationSearchInput
                  label="Pickup Location"
                  value={pickupLocation}
                  onChange={setPickupLocation}
                  onSelectLocation={(point) => {
                    setPickupCoords({ latitude: point.latitude, longitude: point.longitude });
                    setPickupLocation(point.address);
                  }}
                  onUseGps={handleUseGpsForPickup}
                  isGpsLoading={isGpsLocating}
                  dotColor="emerald"
                  showQuickPicks={true}
                  placeholder="Enter pickup area or paste Google Maps link..."
                />
                <div className="flex justify-end">
                  <a
                    href={generatedPickupMapUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-brand-700"
                  >
                    <span>Verify pickup pin on Maps</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>

              {/* Intermediate Stops */}
              {intermediateStops.map((stop, idx) => (
                <div key={stop.id} className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-700">Stop {idx + 1}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveStop(stop.id)}
                      className="text-slate-500 hover:text-red-600 flex items-center gap-1 text-[11px] font-bold cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  </div>
                  <LocationSearchInput
                    label=""
                    value={stop.address}
                    onChange={(val) => handleUpdateStop(stop.id, { address: val })}
                    onSelectLocation={(point) => {
                      handleUpdateStop(stop.id, {
                        address: point.address,
                        latitude: point.latitude,
                        longitude: point.longitude,
                      });
                    }}
                    dotColor="amber"
                    placeholder="Type stop location..."
                  />
                </div>
              ))}

              {/* Destination */}
              <LocationSearchInput
                label="Destination"
                value={destinationLocation}
                onChange={setDestinationLocation}
                onSelectLocation={(point) => {
                  setDestinationCoords({ latitude: point.latitude, longitude: point.longitude });
                  setDestinationLocation(point.address);
                }}
                dotColor="red"
                showQuickPicks={true}
                placeholder="Where are you heading?"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                {intermediateStops.length < 4 ? (
                  <button
                    type="button"
                    onClick={handleAddStop}
                    className="text-xs font-bold text-brand-600 hover:text-brand-800 flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-brand-50 border border-brand-200 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Stop</span>
                  </button>
                ) : <span />}

                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-800 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
                  <input
                    type="checkbox"
                    checked={isReturnTrip}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setIsReturnTrip(checked);
                      setReturnJourneyOption(checked ? 'same_day' : 'one_way');
                      if (!checked) setWaitingHours(0);
                    }}
                    className="rounded text-brand-600 focus:ring-brand-500 w-4 h-4 cursor-pointer"
                  />
                  <span>Round Trip (Return)</span>
                </label>
              </div>

              {isReturnTrip && (
                <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Return Plan</label>
                    <select
                      value={returnJourneyOption}
                      onChange={(e) => setReturnJourneyOption(e.target.value as any)}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                    >
                      <option value="same_day">Same Day Return</option>
                      <option value="after_waiting">Return After Waiting</option>
                      <option value="different_date">Next Day / Overnight</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Waiting Hours (Optional)</label>
                    <input
                      type="number"
                      min={0}
                      max={48}
                      value={waitingHours}
                      onChange={(e) => setWaitingHours(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                    />
                  </div>
                </div>
              )}

              {/* Pickup Date & Time (strictly separated from Duration) */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <span className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                  <Calendar className="w-4 h-4 text-brand-600" />
                  <span>Pickup Schedule</span>
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Pickup Date</label>
                    <input
                      type="date"
                      value={date}
                      min={todayStr}
                      onChange={(e) => setDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Pickup Time</label>
                    {selectedService === 'City Driver' ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setTime('Instant ASAP (Within 15 Mins)')}
                          className={`px-2.5 py-2 rounded-xl border text-[11px] font-extrabold shrink-0 cursor-pointer ${
                            time.includes('ASAP')
                              ? 'border-brand-600 bg-brand-600 text-white'
                              : 'border-slate-300 bg-white text-slate-700'
                          }`}
                        >
                          ASAP (15m)
                        </button>
                        <input
                          type="time"
                          value={time.includes(':') ? time : ''}
                          onChange={(e) => setTime(e.target.value || 'Instant ASAP (Within 15 Mins)')}
                          className="flex-1 min-w-0 px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold"
                        />
                      </div>
                    ) : (
                      <input
                        type="time"
                        value={time.includes(':') ? time : '10:00'}
                        onChange={(e) => setTime(e.target.value || '10:00')}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold"
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Expected Duration */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-brand-600" />
                    <span>Expected Trip Duration</span>
                  </span>
                  <span className="text-xs font-black text-brand-700">{expectedTotalDurationHours} hrs</span>
                </div>

                {selectedService === 'City Driver' ? (
                  <div className="grid grid-cols-5 gap-1.5">
                    {[2, 4, 6, 8, 12].map((hrs) => (
                      <button
                        key={hrs}
                        type="button"
                        onClick={() => setPlannedHours(hrs)}
                        className={`py-2 rounded-xl border text-xs font-bold cursor-pointer ${
                          plannedHours === hrs
                            ? 'border-brand-600 bg-brand-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {hrs} hrs
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-1.5">
                    {[
                      { label: '12 Hrs', hrs: 12 },
                      { label: '1 Day (24h)', hrs: 24 },
                      { label: '2 Days', hrs: 48 },
                      { label: '3 Days', hrs: 72 },
                    ].map((pkg) => (
                      <button
                        key={pkg.hrs}
                        type="button"
                        onClick={() => setPlannedHours(pkg.hrs)}
                        className={`py-2 px-1 rounded-xl border text-[11px] font-bold cursor-pointer ${
                          plannedHours === pkg.hrs
                            ? 'border-brand-600 bg-brand-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {pkg.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-1 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-4 py-2.5 text-slate-600 font-bold text-xs hover:bg-slate-100 rounded-xl flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  disabled={!pickupLocation.trim() || !destinationLocation.trim()}
                  className="px-6 py-3 bg-brand-600 hover:bg-brand-700 text-white font-extrabold text-xs rounded-xl flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  <span>Next: Preferences &amp; Confirm</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3 — PREFERENCES, FARE & DRIVER */}
          {step === 3 && (
            <div className="space-y-4">
              <div>
                <h4 className="text-lg font-black text-slate-900">Preferences &amp; Confirm</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Select your car type, review the fare breakdown, and request your driver.
                </p>
              </div>

              {/* Vehicle Category & Transmission */}
              <div className="space-y-2.5">
                <div className="grid grid-cols-4 gap-1.5">
                  {['Hatchback', 'Sedan', 'SUV', 'Luxury'].map((vCat) => (
                    <button
                      type="button"
                      key={vCat}
                      onClick={() => setVehicleType(vCat)}
                      className={`py-2 px-1 rounded-xl border text-xs font-bold cursor-pointer ${
                        vehicleType === vCat
                          ? 'border-brand-600 bg-brand-50 text-brand-700 ring-1 ring-brand-500'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {vCat}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {(['Manual', 'Automatic'] as const).map((gear) => (
                    <button
                      key={gear}
                      type="button"
                      onClick={() => setTransmission(gear)}
                      className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer ${
                        transmission === gear
                          ? 'border-brand-600 bg-brand-50 text-brand-700 ring-1 ring-brand-500'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {gear} Gear
                    </button>
                  ))}
                </div>

                <input
                  type="text"
                  value={vehicleModel}
                  onChange={(e) => setVehicleModel(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs"
                  placeholder="Car model (optional, e.g. Swift, Honda City, Creta)"
                />
              </div>

              {/* Selected Eligible Driver Card (+ optional quick switch) */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={resolveDriverPhoto(activeDriver.photo, activeDriver.name)}
                      onError={(e) => handleDriverPhotoError(e, activeDriver.name)}
                      alt={activeDriver.name}
                      className="w-10 h-10 rounded-xl object-cover border border-slate-200 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-black text-slate-900 truncate">
                        {activeDriver.name} <span className="font-mono text-brand-700">#{activeDriver.driverCode}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {activeDriver.livingArea || activeDriver.area || 'Hyderabad'} • ★ {activeDriver.rating} • {activeDriver.totalTrips} trips
                      </div>
                    </div>
                  </div>
                  {switchableDrivers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setShowDriverSwitcher((v) => !v)}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-[11px] font-bold text-brand-700 hover:bg-brand-50 flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>{showDriverSwitcher ? 'Hide' : 'Switch'}</span>
                    </button>
                  )}
                </div>

                {showDriverSwitcher && switchableDrivers.length > 1 && (
                  <div className="pt-2 border-t border-slate-200 max-h-40 overflow-y-auto space-y-1.5">
                    {switchableDrivers.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          setActiveDriver(d);
                          setShowDriverSwitcher(false);
                        }}
                        className={`w-full p-2 rounded-lg border text-left flex items-center justify-between text-xs cursor-pointer ${
                          d.id === activeDriver.id
                            ? 'border-brand-600 bg-brand-50 text-brand-900'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div className="min-w-0">
                          <span className="font-bold">{d.name}</span>
                          <span className="text-[11px] text-slate-500 ml-1.5">
                            ({d.livingArea || d.area || 'Hyderabad'} • {d.totalTrips} trips)
                          </span>
                        </div>
                        <span className="text-[11px] font-bold text-amber-600 shrink-0">★ {d.rating}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Transparent Fare Breakdown & Schedule Basis */}
              <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2 text-xs">
                <div className="flex justify-between items-center text-slate-600">
                  <span>Service Package:</span>
                  <span className="font-bold text-slate-900">
                    {selectedService === 'City Driver'
                      ? `In City (Hourly @ ₹${adminConfig.hourlyRate || 200}/hr)`
                      : estimatedFareResult.billableHours >= 24
                      ? `Outstation Daily (₹${adminConfig.outstationRatePerDay || 2200}/day)`
                      : `Outstation (${estimatedFareResult.billableHours}h @ ₹${adminConfig.hourlyRate || 200}/hr)`}
                  </span>
                </div>
                <div className="flex justify-between items-center text-slate-600">
                  <span>Pickup Schedule:</span>
                  <span className="font-bold text-slate-900">{date} • {time}</span>
                </div>
                <div className="flex justify-between items-center text-slate-600">
                  <span>Expected Duration:</span>
                  <span className="font-bold text-slate-900">
                    {estimatedFareResult.billableHours} Hours
                    {selectedService === 'Outstation Driver' && estimatedFareResult.includedKm > 0
                      ? ` (${estimatedFareResult.includedKm} km included)`
                      : ` (Min ${minRequiredHours} hrs)`}
                  </span>
                </div>
                <div className="flex justify-between items-center text-slate-600">
                  <span>Driver Time Charge:</span>
                  <span className="font-bold text-slate-900">₹{estimatedFareResult.timeBasedCharge}</span>
                </div>
                {estimatedFareResult.distanceBasedCharge > 0 && (
                  <div className="flex justify-between items-center text-slate-600">
                    <span>Extra Km Charge ({estimatedFareResult.extraKm} km @ ₹{adminConfig.outstationExtraKmRate}/km):</span>
                    <span className="font-bold text-slate-900">₹{estimatedFareResult.distanceBasedCharge}</span>
                  </div>
                )}
                {estimatedFareResult.nightCharges > 0 && (
                  <div className="flex justify-between items-center text-slate-600">
                    <span>Night / Overnight Allowance:</span>
                    <span className="font-bold text-slate-900">₹{estimatedFareResult.nightCharges}</span>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-200 flex justify-between items-center">
                  <div>
                    <span className="font-black text-slate-900 text-sm block">Estimated Fare</span>
                    <span className="text-[10px] text-slate-500">
                      Final fare subject to actual usage • Cash to driver on completion
                    </span>
                  </div>
                  <span className="text-2xl font-black text-brand-700">
                    ₹{estimatedFareResult.totalEstimatedFare}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 bg-slate-50 px-2.5 py-1.5 rounded-lg">
                  Waiting / overtime: ₹{adminConfig.waitingChargePerHour || 99}/hr after booked time
                  {selectedService === 'Outstation Driver' ? ` • Extra km: ₹${adminConfig.outstationExtraKmRate || 12}/km` : ''}
                </div>
              </div>

              {/* Mobile OTP Verification + Rider Name */}
              {!isSignedIn || !user ? (
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
                  <div>
                    <p className="text-xs font-bold text-slate-900">Verify Mobile Number (OTP) to Book</p>
                    <p className="text-[11px] text-slate-500">
                      Driver phone &amp; pickup OTP unlock after your driver accepts the request.
                    </p>
                  </div>
                  <PhoneOtpAuthBox
                    label="Send OTP"
                    verifyLabel="Verify & Continue"
                    defaultPhone={customerPhone}
                    onSuccess={(verifiedUser) => {
                      if (verifiedUser.phoneDigits10) {
                        setCustomerPhone(verifiedUser.phoneDigits10);
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Your Name</label>
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                      placeholder="Full name"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Verified Mobile</label>
                    <div className="px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-mono font-bold text-emerald-900 flex items-center justify-between">
                      <span>+91 {customerPhone}</span>
                      <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    </div>
                  </div>
                </div>
              )}

              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                placeholder="Notes for driver (optional)"
              />

              {submissionError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-center gap-2 font-medium">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{submissionError}</span>
                </div>
              )}

              <div className="pt-1 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="px-4 py-2.5 text-slate-600 font-bold text-xs hover:bg-slate-100 rounded-xl flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={handleConfirmBooking}
                  disabled={isSubmitting || !isSignedIn || !customerPhone || customerPhone.length < 10}
                  className="px-6 py-3 bg-brand-600 hover:bg-brand-700 text-white font-extrabold text-xs rounded-xl flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Sending Request...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Request Driver (₹{estimatedFareResult.totalEstimatedFare})</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* STEP 4 — WAITING SCREEN (STRICT PRIVACY: NO PICKUP OTP OR DRIVER PHONE WHILE PENDING) */}
          {step === 4 && createdBooking && (
            <div className="text-center py-3 space-y-4">
              <div className="w-14 h-14 bg-amber-50 text-amber-600 border border-amber-200 rounded-full flex items-center justify-center mx-auto">
                <Clock className="w-7 h-7" />
              </div>

              <div>
                <span className="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-amber-100 text-amber-900 mb-1.5">
                  {createdBooking.status === 'Pending' ? 'Finding / Waiting for Driver' : createdBooking.status}
                </span>
                <h4 className="text-xl font-black text-slate-900">
                  {createdBooking.status === 'Pending' ? 'Booking Request Sent' : 'Booking Confirmed'}
                </h4>
                <p className="text-xs text-slate-600 mt-1 max-w-sm mx-auto">
                  Waiting for <strong>{activeDriver.name}</strong> to accept your request. Pickup OTP and driver contact number will unlock as soon as the driver accepts.
                </p>
              </div>

              {createdBooking.status === 'Pending' && (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-center justify-center gap-2 max-w-sm mx-auto">
                  <Lock className="w-4 h-4 text-amber-600 shrink-0" />
                  <span className="font-semibold">Pickup OTP &amp; driver phone stay hidden until accepted</span>
                </div>
              )}

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-left max-w-sm mx-auto text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">Booking ID:</span>
                  <span className="font-mono font-bold text-slate-900">{createdBooking.id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Driver:</span>
                  <span className="font-bold text-slate-900">{activeDriver.name} (#{activeDriver.driverCode})</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Living Area:</span>
                  <span className="font-bold text-slate-800">{activeDriver.livingArea || activeDriver.area || 'Hyderabad'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Schedule:</span>
                  <span className="font-bold text-slate-900">{createdBooking.date} • {createdBooking.time}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200">
                  <span className="text-slate-500">Estimated Fare:</span>
                  <span className="font-black text-brand-700">₹{createdBooking.estimatedFare} (Pay Cash)</span>
                </div>
              </div>

              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    navigate(`/bookings/${createdBooking.id}`);
                  }}
                  className="w-full sm:w-auto px-6 py-3 bg-brand-600 hover:bg-brand-700 text-white font-extrabold text-xs rounded-xl cursor-pointer"
                >
                  Track Live Status &rarr;
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full sm:w-auto px-5 py-3 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs rounded-xl cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>,
    document.body
  );
};
