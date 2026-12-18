import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar, MapPin, Clock, Navigation, Phone, ShieldCheck, ChevronRight,
  RefreshCw, Car, Lock, LogOut, CheckCircle2, ShieldAlert, User, Mail
} from 'lucide-react';
import { Booking, BookingStatus } from '../types';
import { bookingsService } from '../services/bookings';
import { dbService } from '../services/database';
import { useAuth } from '../context/AuthContext';
import { PhoneOtpAuthBox } from '../components/common/PhoneOtpAuthBox';
import { resolveDriverPhoto, handleDriverPhotoError } from '../utils/avatar';

export const BookingsPage: React.FC = () => {
  const { user, isSignedIn, signOut } = useAuth();
  const signedInPhone10 = (user?.phoneDigits10 || user?.phoneNumber || '').replace(/\D/g, '').slice(-10);
  const [customerPhone, setCustomerPhone] = useState<string>(
    signedInPhone10 || localStorage.getItem('localdrivers_verified_customer_phone') || ''
  );
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  useEffect(() => {
    if (signedInPhone10 && signedInPhone10 !== customerPhone) {
      setCustomerPhone(signedInPhone10);
      localStorage.setItem('localdrivers_verified_customer_phone', signedInPhone10);
    }
  }, [signedInPhone10]);

  const loadBookings = async (phoneToUse?: string) => {
    dbService.cleanupDuplicateBookings();
    const targetPhone = (phoneToUse !== undefined ? phoneToUse : (signedInPhone10 || customerPhone)).replace(/\D/g, '').slice(-10);
    setIsLoading(true);

    try {
      let merged: Booking[] = [];
      const seenIds = new Set<string>();

      // Fetch by Verified / Active Phone Number
      if (targetPhone.length >= 10) {
        const byPhone = await bookingsService.getBookingsByCustomerPhoneAsync(targetPhone);
        for (const b of byPhone) {
          if (!seenIds.has(b.id)) {
            seenIds.add(b.id);
            merged.push(b);
          }
        }
      }

      // Fallback to local stored customer bookings if server returned no rows
      if (merged.length === 0) {
        const local = targetPhone.length >= 10
          ? bookingsService.getBookingsByCustomerPhone(targetPhone)
          : bookingsService.getCustomerBookings();
        merged = local;
      }

      setBookings(merged);
    } catch (err) {
      console.warn('[Customer Booking Hub] Fetch note:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadBookings();
    const unsubscribe = dbService.subscribe(() => {
      loadBookings();
    });
    // Poll every 5 seconds for status changes (skip when backgrounded)
    const pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (signedInPhone10 || customerPhone.trim().length >= 10) {
        loadBookings();
      }
    }, 5000);

    return () => {
      unsubscribe();
      clearInterval(pollInterval);
    };
  }, [customerPhone, signedInPhone10]);

  const handleClearSession = () => {
    dbService.cleanupDuplicateBookings();
    localStorage.removeItem('localdrivers_verified_customer_phone');
    setCustomerPhone('');
    setBookings([]);
    if (isSignedIn) {
      signOut().catch(() => { });
    }
  };

  const getStatusBadge = (status: BookingStatus) => {
    switch (status) {
      case 'Pending':
        return (
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
            Waiting for Driver Accept
          </span>
        );
      case 'Accepted':
        return (
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            Driver Confirmed
          </span>
        );
      case 'Driver Arriving':
        return (
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-blue-50 text-blue-800 border border-blue-200 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping" />
            Driver En Route
          </span>
        );
      case 'In Progress':
        return (
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
            Trip In Progress
          </span>
        );
      case 'Completed':
        return (
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
            Trip Completed
          </span>
        );
      case 'Cancelled':
        return (
          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-red-50 text-red-700 border border-red-200">
            Cancelled
          </span>
        );
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24 md:pb-12">

      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900">Customer Booking Hub</h1>
          <p className="text-xs text-slate-500 mt-1">
            Protected personal trip history and real-time dispatch tracker
          </p>
        </div>

        {customerPhone && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => loadBookings()}
              className="p-2 text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-xl transition-colors flex items-center gap-1 text-xs font-bold"
              title="Refresh status"
            >
              <RefreshCw className="w-4 h-4 text-brand-600" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              onClick={handleClearSession}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              Lock Session
            </button>
          </div>
        )}
      </div>

      {/* SECURE LOOKUP GUARD FORM (If Mobile OTP Not Verified) */}
      {!signedInPhone10 && !customerPhone ? (
        <div className="bg-white rounded-3xl p-6 sm:p-10 border border-slate-200/80 shadow-2xl max-w-lg mx-auto text-center space-y-6">
          <div className="w-14 h-14 bg-brand-50 text-brand-600 rounded-2xl flex items-center justify-center mx-auto shadow-inner border border-brand-100">
            <Lock className="w-7 h-7" />
          </div>

          <div>
            <h2 className="text-xl font-black text-slate-900">Protected Booking History</h2>
            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
              Verify your <strong>Mobile Number via SMS OTP</strong> to securely view your rides, live driver tracking, and trip receipts.
            </p>
          </div>

          <PhoneOtpAuthBox
            label="Send OTP"
            verifyLabel="Verify & Unlock Bookings"
            onSuccess={(verifiedUser) => {
              const p10 = (verifiedUser.phoneDigits10 || verifiedUser.phoneNumber || '').replace(/\D/g, '').slice(-10);
              if (p10) {
                localStorage.setItem('localdrivers_verified_customer_phone', p10);
                setCustomerPhone(p10);
                loadBookings(p10);
              }
            }}
          />

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-2xl text-left text-[11px] text-slate-500 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>
              OTP verification protects your booking records and pickup locations from unauthorized access.
            </span>
          </div>
        </div>
      ) : (
        /* VERIFIED BOOKINGS LIST */
        <div className="space-y-6">

          {/* Active Session Banner */}
          <div className="p-4 bg-brand-50/70 border border-brand-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-brand-900">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-brand-600 shrink-0" />
              <span>
                {signedInPhone10 ? (
                  <>OTP Verified Mobile: <strong className="font-mono font-bold text-brand-900">+91 {signedInPhone10}</strong></>
                ) : (
                  <>Customer Mobile Session: <strong className="font-mono text-brand-900">+91 {customerPhone}</strong></>
                )}
              </span>
            </div>
            {signedInPhone10 && (
              <Link
                to="/customer/profile"
                className="text-[11px] font-extrabold text-brand-700 bg-white hover:bg-brand-100 px-3 py-1 rounded-xl border border-brand-200 transition-colors self-start sm:self-auto"
              >
                View Customer Profile →
              </Link>
            )}
            <span className="text-[10px] font-bold text-brand-700 bg-brand-200/60 px-2 py-0.5 rounded uppercase">
              {bookings.length} {bookings.length === 1 ? 'Booking' : 'Bookings'}
            </span>
          </div>

          {bookings.length > 0 ? (
            <div className="space-y-4">
              {bookings.map(booking => (
                <div
                  key={booking.id}
                  className="bg-white rounded-3xl p-5 border border-slate-200/80 shadow-soft hover:shadow-card transition-all duration-200"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-black text-base text-brand-700">{booking.id}</span>
                      <span className="text-slate-300">•</span>
                      <span className="text-xs font-bold text-slate-700 bg-slate-100 px-2.5 py-0.5 rounded-lg">
                        {booking.serviceTitle}
                      </span>
                    </div>

                    {getStatusBadge(booking.status)}
                  </div>

                  {/* Driver & Details */}
                  <div className="py-4 grid grid-cols-1 sm:grid-cols-3 gap-4">

                    <div className="flex items-center gap-3">
                      <img
                        src={resolveDriverPhoto(booking.driverPhoto, booking.driverName)}
                        onError={(e) => handleDriverPhotoError(e, booking.driverName)}
                        alt={booking.driverName}
                        className="w-12 h-12 rounded-2xl object-cover border border-slate-200 shadow-xs shrink-0"
                      />
                      <div>
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">Assigned Driver</span>
                        <div className="flex items-center gap-1">
                          <span className="font-bold text-slate-900 text-sm">{booking.driverName}</span>
                          <span className="text-[10px] font-bold font-mono bg-brand-50 text-brand-900 px-1 rounded border border-brand-200">
                            #{booking.driverCode || 'A1B2C3'}
                          </span>
                        </div>
                        {booking.status === 'Pending' ? (
                          <span className="text-[11px] text-amber-800 font-mono font-bold block mt-0.5 flex items-center gap-1 bg-amber-50 px-2 py-0.5 rounded border border-amber-200/60">
                            <Lock className="w-3 h-3 text-amber-600 shrink-0" />
                            +91 9876* ***** (Hidden until driver accepts)
                          </span>
                        ) : (
                          <a
                            href={`tel:${booking.driverPhone}`}
                            className="text-xs text-emerald-700 font-extrabold flex items-center gap-1 hover:underline mt-0.5"
                          >
                            <Phone className="w-3.5 h-3.5 text-emerald-600" />
                            {booking.driverPhone} (Call Driver)
                          </a>
                        )}
                      </div>
                    </div>

                    {/* Locations */}
                    <div className="space-y-1.5 text-xs sm:col-span-2">
                      <div className="flex items-start gap-2">
                        <MapPin className="w-4 h-4 text-brand-600 shrink-0 mt-0.5" />
                        <span className="text-slate-700 font-medium"><strong>Pickup:</strong> {booking.pickupLocation}</span>
                      </div>
                      <div className="flex items-start gap-2">
                        <Navigation className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <span className="text-slate-700 font-medium"><strong>Destination:</strong> {booking.destinationLocation}</span>
                      </div>
                    </div>

                  </div>

                  {/* Footer info */}
                  <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-4 text-slate-500">
                      <span className="flex items-center gap-1 font-medium">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        {booking.date}
                      </span>
                      <span className="flex items-center gap-1 font-medium">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        {booking.time}
                      </span>
                    </div>

                    <div className="flex items-center justify-between w-full sm:w-auto gap-4">
                      <div className="text-right">
                        <span className="text-[10px] text-slate-400 font-bold block uppercase">Fare Estimate</span>
                        <span className="text-lg font-black text-slate-900">₹{booking.estimatedFare}</span>
                      </div>

                      <Link
                        to={`/bookings/${booking.id}`}
                        className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition-colors flex items-center gap-1"
                      >
                        View Details
                        <ChevronRight className="w-4 h-4" />
                      </Link>
                    </div>
                  </div>

                </div>
              ))}
            </div>
          ) : (
            <div className="py-16 text-center bg-white rounded-3xl border border-slate-200 space-y-3">
              <Calendar className="w-12 h-12 text-slate-300 mx-auto" />
              <h3 className="font-bold text-slate-800 text-lg">No Bookings Found for {customerPhone}</h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                No active or completed booking requests match this mobile number.
              </p>
              <Link
                to="/find-drivers"
                className="inline-block px-6 py-3 bg-brand-600 text-white font-bold text-xs rounded-xl shadow-md"
              >
                Find & Book Drivers Near You
              </Link>
            </div>
          )}

        </div>
      )}

    </div>
  );
};

export default BookingsPage;
