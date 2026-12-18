import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft, Calendar, Clock, MapPin, Navigation, Phone,
  ShieldCheck, CheckCircle2, AlertCircle, ShieldAlert,
  Lock, AlertTriangle, Play, Square,
  Receipt, ExternalLink, X, Key
} from 'lucide-react';
import { Booking } from '../types';
import { bookingsService, parseUtcTimestampMs } from '../services/bookings';
import { dbService } from '../services/database';
import { authService } from '../services/auth';
import { billingService, formatDuration } from '../services/billing';
import { gpsService } from '../services/gps';
import { buildGoogleMapsLocationUrl, buildGoogleMapsDirectionsUrl } from '../services/location';
import { ReportDriverModal } from '../components/common/ReportDriverModal';
import { PhoneOtpAuthBox } from '../components/common/PhoneOtpAuthBox';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useAuth } from '../context/AuthContext';
import { resolveDriverPhoto, handleDriverPhotoError } from '../utils/avatar';

export const BookingDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, isLoaded, isSignedIn } = useAuth();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [showReportModal, setShowReportModal] = useState(false);

  // Security Access Verification State
  const [isAuthorized, setIsAuthorized] = useState(false);

  // End Trip Confirmation Modal State
  const [showEndTripModal, setShowEndTripModal] = useState(false);
  const [odometerInput, setOdometerInput] = useState('');
  const [isEndingTrip, setIsEndingTrip] = useState(false);

  // Dispute Modal State
  const [showDisputeModal, setShowDisputeModal] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');

  // Cancellation Modal State
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('Plans changed / no longer required');
  const [isCancelling, setIsCancelling] = useState(false);

  useBodyScrollLock(showEndTripModal || showDisputeModal || showCancelModal, () => {
    setShowEndTripModal(false);
    setShowDisputeModal(false);
    setShowCancelModal(false);
  });

  const [nowTimestamp, setNowTimestamp] = useState(Date.now());
  const passedAssignmentKeysRef = useRef<Set<string>>(new Set());

  const loadBooking = async () => {
    if (id) {
      const live = await bookingsService.getBookingByIdAsync(id);
      if (live) {
        setBooking(live);
        checkAuthorization(live);
        return;
      }
      const found = bookingsService.getBookingById(id);
      if (found) {
        setBooking(found);
        checkAuthorization(found);
      }
    }
  };

  const checkAuthorization = (targetBooking: Booking) => {
    const authState = authService.getAuthState();

    // 1. Admin is always authorized
    if (authState.isAdminAuthenticated) {
      setIsAuthorized(true);
      return;
    }

    // 2. Assigned driver is authorized
    if (authState.isDriverAuthenticated && authState.driver && authState.driver.id === targetBooking.driverId) {
      setIsAuthorized(true);
      return;
    }

    // 3. Verified Phone OTP customer matches booking customerPhone
    const signedInPhone10 = (user?.phoneDigits10 || user?.phoneNumber || '').replace(/\D/g, '').slice(-10);
    const bookingPhone10 = (targetBooking.customerPhone || '').replace(/\D/g, '').slice(-10);
    if (signedInPhone10 && bookingPhone10 && signedInPhone10 === bookingPhone10) {
      setIsAuthorized(true);
      return;
    }

    setIsAuthorized(false);
  };

  useEffect(() => {
    loadBooking();
    const unsubscribe = dbService.subscribe(() => {
      loadBooking();
    });
    const interval = setInterval(() => {
      setNowTimestamp(Date.now());
    }, 1000);
    // Live server status polling every 5s (skip when backgrounded)
    const pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadBooking();
    }, 5000);

    return () => {
      unsubscribe();
      clearInterval(interval);
      clearInterval(pollInterval);
    };
  }, [id]);

  // Re-evaluate & reload booking once Firebase Auth finishes hydrating or changes
  useEffect(() => {
    if (!isLoaded) return;
    if (isSignedIn) {
      loadBooking();
    } else if (booking) {
      checkAuthorization(booking);
    }
  }, [user, isLoaded, isSignedIn]);

  useEffect(() => {
    if (booking && isLoaded) {
      checkAuthorization(booking);
    }
  }, [booking, isLoaded, user]);

  // Auto-pass if still pending after 60s (guarded against repeated calls)
  useEffect(() => {
    if (booking && booking.status === 'Pending') {
      const assignKey = `${booking.id}:${booking.assignedAt || booking.createdAt}`;
      if (passedAssignmentKeysRef.current.has(assignKey)) return;

      const assignedTime = parseUtcTimestampMs(booking.assignedAt || booking.createdAt);
      const elapsedSeconds = Math.floor((nowTimestamp - assignedTime) / 1000);
      if (elapsedSeconds >= 60) {
        passedAssignmentKeysRef.current.add(assignKey);
        bookingsService
          .passToNextDriverAsync(booking.id)
          .then(() => loadBooking())
          .catch(() => {
            passedAssignmentKeysRef.current.delete(assignKey);
          });
      }
    }
  }, [nowTimestamp, booking]);

  // Customer End Trip Action (Passes customer End PIN if allowed; server enforces driver completion)
  const handleEndTripSubmit = async () => {
    if (!booking) return;
    setIsEndingTrip(true);

    try {
      const endLocation = await gpsService.captureEventLocation('Trip End');
      const odometerVal = odometerInput.trim() ? Number(odometerInput.trim()) : undefined;

      const res = await bookingsService.completeTripAsync(booking.id, endLocation, 'customer', odometerVal, booking.endOtp);
      if (!res.success && res.error) {
        alert(res.error);
      }
      loadBooking();
    } catch (err) {
      console.error('Failed to complete trip:', err);
    } finally {
      setIsEndingTrip(false);
      setShowEndTripModal(false);
    }
  };

  // Customer Dispute Submit (persisted to server DB)
  const handleDisputeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!booking || !disputeReason.trim()) return;
    const res = await bookingsService.raiseDisputeAsync(booking.id, disputeReason.trim());
    if (!res.success && res.error) {
      alert(res.error);
      return;
    }
    setShowDisputeModal(false);
    setDisputeReason('');
    loadBooking();
  };

  // Customer Cancel Booking (PDF Rule 2)
  const handleCancelBooking = async () => {
    if (!booking) return;
    setIsCancelling(true);
    try {
      const res = await bookingsService.cancelBookingAsync(booking.id, cancelReason, 'customer');
      if (!res.success && res.error) {
        alert(res.error);
      }
      setShowCancelModal(false);
      await loadBooking();
    } catch (err: any) {
      alert(err.message || 'Failed to cancel booking.');
    } finally {
      setIsCancelling(false);
    }
  };

  const authSnapshot = authService.getAuthState();
  const hasAnySession = isSignedIn || authSnapshot.isAdminAuthenticated || authSnapshot.isDriverAuthenticated;

  if (!booking && !hasAnySession) {
    return (
      <div className="max-w-xl mx-auto px-4 py-12">
        <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 text-center space-y-5">
          <div className="w-12 h-12 bg-brand-50 text-brand-700 rounded-xl flex items-center justify-center mx-auto border border-brand-100">
            <Lock className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Verify Mobile Number to View Booking</h1>
            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
              Sign in with your booking&apos;s <strong>Mobile Number via SMS OTP</strong> to access Booking <strong className="font-mono text-brand-700">#{id}</strong>.
            </p>
          </div>
          <PhoneOtpAuthBox
            label="Send OTP"
            verifyLabel="Verify & Open Booking"
            onSuccess={() => {
              loadBooking();
            }}
          />
          <div className="pt-2">
            <Link to="/bookings" className="text-xs font-bold text-slate-500 hover:text-slate-800">
              Return to My Bookings
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!booking) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h2 className="text-xl font-bold text-slate-800">Booking Request Not Found</h2>
        <p className="text-xs text-slate-500 mt-1 mb-4">Invalid booking identifier or insufficient permissions for this session.</p>
        <Link to="/bookings" className="px-4 py-2 bg-brand-600 text-white font-bold text-xs rounded-xl">
          Back to Bookings
        </Link>
      </div>
    );
  }

  // Security Access Barrier Page (Authenticated session belongs to a different phone/user)
  if (!isAuthorized) {
    return (
      <div className="max-w-xl mx-auto px-4 py-12">
        <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 text-center space-y-5">
          <div className="w-12 h-12 bg-red-50 text-red-600 rounded-xl flex items-center justify-center mx-auto border border-red-100">
            <Lock className="w-6 h-6" />
          </div>

          <div>
            <h1 className="text-xl font-bold text-slate-900">Protected Booking Record</h1>
            <p className="text-xs text-slate-500 mt-2 leading-relaxed">
              Your current session does not match Booking <strong className="font-mono text-brand-700">#{booking.id}</strong>. Sign in with the customer mobile number associated with this ride via SMS OTP.
            </p>
          </div>

          <PhoneOtpAuthBox
            label="Send OTP"
            verifyLabel="Verify Mobile & View Booking"
            onSuccess={() => {
              loadBooking();
            }}
          />

          <div className="pt-2">
            <Link to="/bookings" className="text-xs font-bold text-slate-500 hover:text-slate-800">
              Return to My Bookings
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Live Timer Calculation
  const isTripActive = booking.status === 'In Progress';
  const isAcceptedOrArriving = booking.status === 'Accepted' || booking.status === 'Driver Arriving';
  const canCancel = booking.status === 'Pending' || isAcceptedOrArriving;
  const liveBilling = billingService.calculateTripCharges(booking, nowTimestamp);
  const pickupMapsLink =
    booking.pickupMapUrl ||
    buildGoogleMapsLocationUrl(booking.pickupCoords?.latitude, booking.pickupCoords?.longitude, booking.pickupLocation);
  const directionsMapsLink = buildGoogleMapsDirectionsUrl(
    booking.destinationCoords?.latitude,
    booking.destinationCoords?.longitude,
    booking.destinationLocation,
    booking.pickupCoords?.latitude,
    booking.pickupCoords?.longitude,
    booking.intermediateStops
  );
  const remainingPendingSec = booking.status === 'Pending'
    ? Math.max(0, 60 - Math.floor((nowTimestamp - parseUtcTimestampMs(booking.assignedAt || booking.createdAt)) / 1000))
    : 0;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 md:pb-12 space-y-5">

      {/* Top Navigation & Actions */}
      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to bookings</span>
        </button>

        <div className="flex items-center gap-2">
          {canCancel && (
            <button
              onClick={() => setShowCancelModal(true)}
              className="px-3 py-1.5 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 rounded-xl border border-slate-200 transition-colors cursor-pointer"
            >
              Cancel Booking
            </button>
          )}
          <button
            onClick={() => setShowReportModal(true)}
            className="inline-flex items-center gap-1 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 px-3 py-1.5 rounded-xl border border-red-200 transition-colors cursor-pointer"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Report Issue</span>
          </button>
        </div>
      </div>

      {/* 1. ESSENTIAL SUMMARY HEADER */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="bg-brand-600 text-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-brand-100 block">
              {booking.serviceTitle}
            </span>
            <h1 className="text-xl sm:text-2xl font-black font-mono mt-0.5">{booking.id}</h1>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            {booking.status === 'Pending' && (
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-amber-400 text-amber-950 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-950 animate-ping" />
                Finding Driver ({remainingPendingSec}s)
              </span>
            )}
            {isAcceptedOrArriving && (
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-500 text-white flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                {booking.status}
              </span>
            )}
            {isTripActive && (
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-400 text-emerald-950 flex items-center gap-1.5">
                <Play className="w-3.5 h-3.5 fill-current" />
                Trip In Progress
              </span>
            )}
            {booking.status === 'Completed' && (
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-white/20 text-white border border-white/30">
                Completed
              </span>
            )}
            {booking.status === 'Disputed' && (
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-red-500 text-white flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                Under Dispute
              </span>
            )}
            {booking.status === 'Cancelled' && (
              <span className="px-3 py-1.5 rounded-full text-xs font-bold bg-slate-800 text-slate-200">
                Cancelled
              </span>
            )}
          </div>
        </div>

        {/* Core Route, Schedule & Fare Overview (Shown Once at Top) */}
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="flex items-start gap-2">
              <MapPin className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Pickup</span>
                <span className="font-bold text-slate-900">{booking.pickupLocation}</span>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Navigation className="w-4 h-4 text-brand-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Destination</span>
                <span className="font-bold text-slate-900">{booking.destinationLocation}</span>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Pickup Schedule</span>
              <span className="font-bold text-slate-900 flex items-center gap-1 mt-0.5">
                <Calendar className="w-3.5 h-3.5 text-brand-600 shrink-0" />
                {booking.date} • {booking.time}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Expected Duration</span>
              <span className="font-bold text-slate-900 flex items-center gap-1 mt-0.5">
                <Clock className="w-3.5 h-3.5 text-brand-600 shrink-0" />
                {booking.expectedTotalDurationHours || booking.durationHours || 2} Hours ({booking.billingMethod || 'Hourly'})
              </span>
            </div>
            <div className="col-span-2 sm:col-span-1 sm:text-right">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">
                {booking.status === 'Completed' ? 'Final Fare' : 'Estimated Fare'}
              </span>
              <span className="text-xl font-black text-brand-700">
                ₹{booking.status === 'Completed' ? (booking.finalFare || liveBilling.totalEstimatedOrFinal) : booking.estimatedFare}
              </span>
              <span className="text-[10px] text-slate-500 block">
                {booking.status === 'Completed' ? 'Cash to driver' : 'Subject to actual usage'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 2A. PENDING WAITING CARD — STRICT PRIVACY: ZERO OTP / ZERO DRIVER PHONE */}
      {booking.status === 'Pending' && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 space-y-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-black text-slate-900">
                Waiting for {booking.driverName} to accept
              </h2>
              <p className="text-xs text-slate-700 leading-relaxed">
                Your booking request is currently <strong>Pending</strong>. Your Virtual Pickup OTP and {booking.driverName}&apos;s mobile number remain hidden and unlock automatically as soon as the driver accepts.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-amber-200/70 text-xs">
            <span className="text-amber-900 font-semibold flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5" />
              Driver coming from {booking.driverLivingArea || 'Hyderabad'}
            </span>
            <button
              onClick={() => setShowCancelModal(true)}
              className="px-3.5 py-1.5 bg-white hover:bg-red-50 text-red-700 font-bold rounded-xl border border-amber-300 transition-colors cursor-pointer"
            >
              Cancel Request
            </button>
          </div>
        </div>
      )}

      {/* 2B. CANCELLED BANNER */}
      {booking.status === 'Cancelled' && (
        <div className="p-4 rounded-2xl bg-slate-100 border border-slate-300 text-slate-800 space-y-1">
          <div className="flex items-center gap-2 font-black text-sm text-slate-900">
            <AlertCircle className="w-4 h-4 text-slate-600" />
            <span>Booking Cancelled</span>
          </div>
          <p className="text-xs text-slate-600">
            <strong>Reason:</strong> {booking.cancellationReason || 'Ride was cancelled'}
            {booking.cancelledBy ? ` • Cancelled by ${booking.cancelledBy}` : ''}
          </p>
        </div>
      )}

      {/* 2C. DRIVER CONTACT + PICKUP OTP (ONLY WHEN ACCEPTED OR DRIVER ARRIVING) */}
      {isAcceptedOrArriving && (
        <div className="space-y-4">
          {booking.pickupOtp && (
            <div className="bg-brand-600 text-white rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-brand-100 mb-1">
                  <Key className="w-3.5 h-3.5" />
                  <span>Step 1 Verification • Virtual Pickup OTP</span>
                </div>
                <h2 className="text-base font-black">Share this code with your driver at pickup</h2>
                <p className="text-xs text-brand-100 mt-0.5">
                  Give this 6-character OTP to {booking.driverName} to verify arrival and start the trip timer.
                </p>
              </div>
              <div className="bg-white/15 border border-white/25 px-5 py-3 rounded-xl text-center shrink-0">
                <span className="text-[10px] uppercase font-bold text-brand-100 block">Pickup OTP</span>
                <span className="text-3xl font-black font-mono tracking-widest block mt-0.5 select-all">
                  {booking.pickupOtp}
                </span>
              </div>
            </div>
          )}

          {booking.endOtp && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex items-center justify-between gap-3">
              <div>
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-800 block">
                  Step 2 Completion • Confidential End PIN
                </span>
                <p className="text-xs text-emerald-900 mt-0.5">
                  Keep private until your ride finishes; share only to stop the timer and generate the final bill.
                </p>
              </div>
              <span className="font-mono text-xl font-black text-emerald-950 bg-white px-3.5 py-2 rounded-xl border border-emerald-300 shrink-0 select-all">
                {booking.endOtp}
              </span>
            </div>
          )}
        </div>
      )}

      {/* 2D. LIVE TRIP TIMER & END PIN (ACTIVE TRIP) */}
      {isTripActive && (
        <div className="bg-white rounded-2xl p-5 border-2 border-brand-600 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <span className="text-[10px] font-black uppercase tracking-wider text-brand-700 bg-brand-50 px-2.5 py-0.5 rounded-full border border-brand-200 inline-block mb-1">
                Live Authoritative Trip Timer
              </span>
              <div className="text-3xl font-black font-mono text-slate-900">
                {liveBilling.formattedElapsed}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Started: {booking.tripStartedAt ? new Date(booking.tripStartedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : 'Active'}
              </p>
            </div>

            <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 sm:text-right">
              <span className="text-[11px] text-slate-500 font-semibold block">Provisional Amount</span>
              <span className="text-2xl font-black text-brand-700">₹{liveBilling.totalEstimatedOrFinal}</span>
              <span className="text-[10px] text-slate-500 block">
                {liveBilling.billableHours} billable hrs @ ₹{booking.pricingSnapshot?.baseHourlyRate || 200}/hr
              </span>
            </div>
          </div>

          {booking.endOtp && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <span className="text-[10px] font-extrabold uppercase text-emerald-800 block">
                  End Trip PIN (Share with Driver to Complete Ride)
                </span>
                <p className="text-[11px] text-emerald-900 mt-0.5">
                  Driver enters this PIN to calculate the official server final bill.
                </p>
              </div>
              <span className="font-mono text-2xl font-black text-emerald-950 bg-white px-4 py-2 rounded-xl border border-emerald-300 shrink-0 select-all">
                {booking.endOtp}
              </span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-[11px] text-slate-600">
              Timer runs continuously through driving, destination waiting, and return travel until completion.
            </p>
            <button
              onClick={() => setShowEndTripModal(true)}
              className="w-full sm:w-auto px-5 py-3 bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs rounded-xl flex items-center justify-center gap-2 shrink-0 cursor-pointer"
            >
              <Square className="w-4 h-4 fill-white text-white" />
              <span>End Trip</span>
            </button>
          </div>
        </div>
      )}

      {/* 3. DRIVER PROFILE CARD */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <img
              src={resolveDriverPhoto(booking.driverPhoto, booking.driverName)}
              onError={(e) => handleDriverPhotoError(e, booking.driverName)}
              alt={booking.driverName}
              className="w-14 h-14 rounded-2xl object-cover border border-slate-200 shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h3 className="font-extrabold text-slate-900 text-base truncate">{booking.driverName}</h3>
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="text-[11px] font-mono font-bold text-brand-700 bg-brand-50 px-2 py-0.5 rounded border border-brand-200">
                  #{booking.driverCode || 'DRV'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Living Area: <strong className="text-slate-800">{booking.driverLivingArea || 'Hyderabad'}</strong>
              </p>
              {booking.status !== 'Pending' && booking.driverPhone && (
                <a
                  href={`tel:${booking.driverPhone}`}
                  className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl transition-colors"
                >
                  <Phone className="w-3.5 h-3.5" />
                  <span>Call Driver ({booking.driverPhone})</span>
                </a>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 4. FINAL ITEMIZED BILL (Completed) */}
      {booking.status === 'Completed' && (
        <div className="bg-white rounded-2xl p-5 border border-emerald-200 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <Receipt className="w-5 h-5 text-emerald-700" />
              <div>
                <h3 className="font-black text-slate-900 text-base">Final Itemized Bill</h3>
                <p className="text-xs text-slate-500">Same authoritative fare shown on both customer &amp; driver apps</p>
              </div>
            </div>
            <span className="text-2xl font-black text-emerald-700">
              ₹{booking.finalFare || liveBilling.totalEstimatedOrFinal}
            </span>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Elapsed / Billable Duration:</span>
              <span className="font-bold text-slate-900">
                {formatDuration(booking.elapsedSeconds || 0)} ({booking.billableHours || liveBilling.billableHours} billable hrs @ ₹{booking.pricingSnapshot?.baseHourlyRate || 200}/hr)
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Time-based Charge:</span>
              <span className="font-bold text-slate-900">₹{booking.timeBasedCharge || liveBilling.timeBasedCharge}</span>
            </div>
            {(booking.distanceBasedCharge || 0) > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Extra Km Charge:</span>
                <span className="font-bold text-slate-900">₹{booking.distanceBasedCharge}</span>
              </div>
            )}
            {(booking.nightCharges || 0) > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Night Driving Allowance:</span>
                <span className="font-bold text-slate-900">₹{booking.nightCharges}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-600 pt-2 border-t border-slate-100">
              <span>Payment Status:</span>
              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                booking.cashCollected
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                  : 'bg-amber-100 text-amber-800 border border-amber-200'
              }`}>
                {booking.cashCollected ? 'Cash Collected & Confirmed' : `Pay ₹${booking.finalFare || liveBilling.totalEstimatedOrFinal} Cash to Driver`}
              </span>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
            <span className="text-[11px] text-slate-500">
              Distance: {booking.actualTraveledKm ? `${booking.actualTraveledKm} km` : `${booking.estimatedDistanceKm || 10} km est.`}
            </span>
            <button
              onClick={() => setShowDisputeModal(true)}
              className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
            >
              Dispute Bill / Report Issue
            </button>
          </div>
        </div>
      )}

      {/* 5. SECONDARY DETAILS (Vehicle, Stops, Notes, Pricing Rules, Optional Map Links) */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200 space-y-3 text-xs">
        <div className="flex items-center justify-between border-b border-slate-100 pb-2">
          <h3 className="font-extrabold text-slate-900 text-sm">Trip &amp; Pricing Details</h3>
          <span className="text-[11px] font-bold text-slate-500">
            {booking.estimatedDistanceKm || 10} km route • {booking.isReturnTrip ? 'Round Trip' : 'One-Way'}
          </span>
        </div>

        {(booking.vehicleType || booking.vehicleModel) && (
          <div className="flex justify-between text-slate-600">
            <span>Vehicle:</span>
            <span className="font-bold text-slate-900">
              {booking.vehicleType || 'Car'}{booking.vehicleModel ? ` • ${booking.vehicleModel}` : ''}
            </span>
          </div>
        )}

        {booking.intermediateStops && booking.intermediateStops.length > 0 && (
          <div className="space-y-1">
            <span className="text-slate-500 font-semibold block">Intermediate Stops:</span>
            <ul className="list-disc list-inside text-slate-800 font-medium space-y-0.5">
              {booking.intermediateStops.map((s, idx) => (
                <li key={s.id || idx}>{s.address}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="text-slate-600 space-y-1 pt-1">
          <div>
            <strong>Pricing Basis:</strong> {booking.billingMethod || 'Hourly'} • Included: {booking.serviceTitle === 'Outstation Driver' ? `${booking.pricingSnapshot?.includedKmPerDay || 250} km/day` : `Min ${booking.pricingSnapshot?.minimumHours || 2} hrs`}
          </div>
          {booking.notes && (
            <div className="text-slate-500"><strong>Notes:</strong> {booking.notes}</div>
          )}
        </div>

        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-4 text-[11px]">
          <a
            href={pickupMapsLink}
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-brand-600 hover:underline inline-flex items-center gap-1"
          >
            <span>Pickup Pin on Maps</span>
            <ExternalLink className="w-3 h-3" />
          </a>
          <a
            href={directionsMapsLink}
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-slate-600 hover:underline inline-flex items-center gap-1"
          >
            <span>View Full Route on Maps</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>

      {/* DISPUTE STATUS BANNER */}
      {booking.status === 'Disputed' && (
        <div className="p-4 bg-red-50 rounded-2xl border border-red-200 text-red-900 text-xs space-y-1">
          <span className="font-black flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-red-600" />
            Dispute Flagged for Administration Review
          </span>
          <p className="text-red-800">
            Reason: {booking.disputeReason || 'Customer reported a billing or trip discrepancy.'}
          </p>
        </div>
      )}

      {/* END TRIP CONFIRMATION MODAL */}
      {showEndTripModal && createPortal(
        <div 
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowEndTripModal(false);
          }}
          className="fixed inset-0 z-50 flex items-start md:items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in overflow-y-auto overscroll-contain"
        >
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 my-auto max-h-[92vh] flex flex-col overflow-y-auto overscroll-contain animate-in zoom-in-95">
            <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto shrink-0">
              <Square className="w-6 h-6 fill-red-600" />
            </div>

            <div className="text-center shrink-0">
              <h3 className="text-lg font-black text-slate-900">End Service via Driver End PIN</h3>
              <p className="text-xs text-slate-500 mt-1">
                Share your 6-digit End PIN <strong className="font-mono text-emerald-700">{booking.endOtp || '------'}</strong> with your driver so both screens lock the exact same final bill.
              </p>
            </div>

            <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-500">Elapsed Time:</span>
                <span className="font-mono font-bold text-slate-900">{liveBilling.formattedElapsed}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Provisional Bill:</span>
                <span className="font-extrabold text-brand-700">₹{liveBilling.totalEstimatedOrFinal}</span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Optional Final Odometer Reading (km)
              </label>
              <input
                type="number"
                value={odometerInput}
                onChange={e => setOdometerInput(e.target.value)}
                placeholder="e.g. 45280"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono"
              />
              <span className="text-[10px] text-slate-400 mt-1 block">
                Provide if verified actual kilometers are required for billing.
              </span>
            </div>

            <div className="flex gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowEndTripModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Continue Trip
              </button>
              <button
                type="button"
                disabled={isEndingTrip}
                onClick={handleEndTripSubmit}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold shadow-md disabled:opacity-50"
              >
                {isEndingTrip ? 'Recording GPS...' : 'Confirm & End Trip'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* DISPUTE MODAL */}
      {showDisputeModal && createPortal(
        <div 
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDisputeModal(false);
          }}
          className="fixed inset-0 z-50 flex items-start md:items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in overflow-y-auto overscroll-contain"
        >
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 my-auto max-h-[92vh] flex flex-col overflow-y-auto overscroll-contain animate-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 shrink-0">
              <h3 className="font-black text-slate-900 text-base">Raise Billing Dispute</h3>
              <button onClick={() => setShowDisputeModal(false)} className="text-slate-400 hover:text-slate-600 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleDisputeSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Reason for Dispute
                </label>
                <textarea
                  required
                  rows={3}
                  value={disputeReason}
                  onChange={e => setDisputeReason(e.target.value)}
                  placeholder="Explain discrepancy regarding hours, route, or driver charges..."
                  className="w-full p-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-brand-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowDisputeModal(false)}
                  className="px-4 py-2 border rounded-xl text-slate-600 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-extrabold rounded-xl"
                >
                  Submit Dispute
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* REPORT DRIVER MODAL */}
      {showReportModal && (
        <ReportDriverModal
          isOpen={showReportModal}
          onClose={() => setShowReportModal(false)}
          driverId={booking.driverId}
          driverName={booking.driverName}
          driverCode={booking.driverCode || 'A1B2C3'}
          bookingId={booking.id}
        />
      )}

      {/* CUSTOMER CANCELLATION MODAL (PDF Rule 2: Structured Reasons) */}
      {showCancelModal && createPortal(
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowCancelModal(false);
          }}
          className="fixed inset-0 z-50 flex items-start md:items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in overflow-y-auto overscroll-contain"
        >
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 my-auto max-h-[92vh] flex flex-col overflow-y-auto overscroll-contain animate-in zoom-in-95">
            <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto shrink-0">
              <AlertTriangle className="w-6 h-6 stroke-[2.2]" />
            </div>

            <div className="text-center shrink-0">
              <h3 className="text-lg font-black text-slate-900">Cancel Booking?</h3>
              <p className="text-xs text-slate-500 mt-1">
                Please let us know why you need to cancel. Your feedback helps maintain driver accountability.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-black text-slate-800">
                Reason for Cancellation *
              </label>
              {[
                'Plans changed / no longer required',
                'Driver delayed / not responding to calls',
                'Booked by mistake / wrong date or time',
                'Found alternate transportation',
                'Emergency / unforeseen issue',
              ].map((reasonOption) => (
                <label
                  key={reasonOption}
                  onClick={() => setCancelReason(reasonOption)}
                  className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer transition-all ${
                    cancelReason === reasonOption
                      ? 'border-brand-600 bg-brand-50 text-brand-900 font-black ring-1 ring-brand-500'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="cancelReason"
                    checked={cancelReason === reasonOption}
                    onChange={() => setCancelReason(reasonOption)}
                    className="text-brand-600 focus:ring-brand-500"
                  />
                  <span>{reasonOption}</span>
                </label>
              ))}
            </div>

            <div className="flex gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Keep Booking
              </button>
              <button
                type="button"
                disabled={isCancelling}
                onClick={handleCancelBooking}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold shadow-md disabled:opacity-50"
              >
                {isCancelling ? 'Cancelling...' : 'Confirm Cancellation'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

    </div>
  );
};
