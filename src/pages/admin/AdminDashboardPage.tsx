import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { 
  Users, CheckSquare, ShieldCheck, Calendar, CheckCircle2, 
  UserCheck, AlertCircle, ChevronRight, LogOut, Grid, Settings, Star 
} from 'lucide-react';
import { Driver, Booking } from '../../types';
import { authService } from '../../services/auth';
import { driversService } from '../../services/drivers';
import { bookingsService } from '../../services/bookings';
import { dbService } from '../../services/database';
import { resolveDriverPhoto, handleDriverPhotoError } from '../../utils/avatar';

export const AdminDashboardPage: React.FC = () => {
  const navigate = useNavigate();

  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);

  const loadData = async () => {
    const state = authService.getAuthState();
    if (!state.isAdminAuthenticated) {
      navigate('/admin/login');
      return;
    }
    try {
      const liveDrivers = await driversService.getAllDriversAsync();
      setDrivers(liveDrivers);
    } catch {
      setDrivers(driversService.getAllDrivers());
    }
    try {
      const liveBookings = await bookingsService.getAllBookingsAsync();
      setBookings(liveBookings);
    } catch {
      setBookings(bookingsService.getAllBookings());
    }
  };

  useEffect(() => {
    loadData();
    const unsubscribe = dbService.subscribe(() => {
      loadData();
    });
    return () => unsubscribe();
  }, []);

  const pendingDrivers = drivers.filter(d => d.status === 'Pending');
  const approvedDrivers = drivers.filter(d => d.status === 'Approved');
  const activeBookings = bookings.filter(b => b.status === 'Pending' || b.status === 'Accepted' || b.status === 'Driver Arriving' || b.status === 'In Progress');
  const completedBookings = bookings.filter(b => b.status === 'Completed');
  const disputedBookings = bookings.filter(b => b.status === 'Disputed' || b.disputeFlag);

  // Total Platform Fees Collected
  const totalCommissionCollected = bookings.reduce((sum, b) => {
    if (b.status === 'Completed') {
      return sum + (b.commissionFee || 0);
    }
    return sum;
  }, 0);

  const handleLogout = () => {
    authService.logoutAdmin();
    navigate('/admin/login');
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24 md:pb-12">
      
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900">Admin Operations Dashboard</h1>
          <p className="text-xs text-slate-500 mt-1">
            Platform telemetry, driver partner approvals & booking overview
          </p>
        </div>

        <button
          onClick={handleLogout}
          className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-xs rounded-xl transition-colors flex items-center gap-1.5"
        >
          <LogOut className="w-4 h-4" />
          Logout Admin
        </button>
      </div>

      {/* Stats Cards (6 metrics requested in Blueprint Feature 4.3.2) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 mb-8">
        
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-soft">
          <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider block">Total Drivers</span>
          <div className="text-2xl font-black text-slate-900 mt-1">{drivers.length}</div>
        </div>

        <Link to="/admin/drivers/pending" className="bg-purple-50 p-4 rounded-2xl border border-purple-200 shadow-soft hover:shadow-card transition-all group">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-purple-700 font-extrabold uppercase tracking-wider block">Pending KYC</span>
            <span className="w-2 h-2 rounded-full bg-purple-600 animate-ping" />
          </div>
          <div className="text-2xl font-black text-purple-900 mt-1 flex items-center justify-between">
            <span>{pendingDrivers.length}</span>
            <ChevronRight className="w-4 h-4 text-purple-600 group-hover:translate-x-1 transition-transform" />
          </div>
        </Link>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-soft">
          <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider block">Approved Drivers</span>
          <div className="text-2xl font-black text-emerald-600 mt-1">{approvedDrivers.length}</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-soft">
          <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider block">Live Active Rides</span>
          <div className="text-2xl font-black text-brand-600 mt-1">{activeBookings.length}</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-soft">
          <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider block">Completed Rides</span>
          <div className="text-2xl font-black text-slate-900 mt-1">{completedBookings.length}</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-emerald-200 bg-emerald-50/50 shadow-soft">
          <span className="text-[10px] text-emerald-800 font-extrabold uppercase tracking-wider block">Platform Fees Collected</span>
          <div className="text-2xl font-black text-emerald-700 mt-1">₹{totalCommissionCollected.toLocaleString('en-IN')}</div>
        </div>

      </div>

      {/* QUICK PENDING APPROVAL ALERT BANNER */}
      {pendingDrivers.length > 0 && (
        <div className="bg-gradient-to-r from-purple-900 via-indigo-900 to-slate-900 text-white rounded-3xl p-6 shadow-xl mb-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-purple-500/30 border border-purple-400/40 flex items-center justify-center shrink-0">
              <CheckSquare className="w-6 h-6 text-purple-300" />
            </div>
            <div>
              <h3 className="font-extrabold text-white text-lg">
                {pendingDrivers.length} Driver Applications Awaiting Verification
              </h3>
              <p className="text-xs text-purple-200 mt-0.5">
                Review and approve new partners to expand customer availability in Hyderabad.
              </p>
            </div>
          </div>

          <Link
            to="/admin/drivers/pending"
            className="px-6 py-3 bg-purple-500 hover:bg-purple-600 text-white font-extrabold text-xs rounded-xl shadow-lg transition-all shrink-0"
          >
            Review Applications Now
          </Link>
        </div>
      )}

      {/* DISPUTED TRIPS ALERT BANNER */}
      {disputedBookings.length > 0 && (
        <div className="bg-gradient-to-r from-red-950 via-rose-900 to-slate-900 text-white rounded-3xl p-6 shadow-xl mb-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border border-rose-800/40">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/30 border border-rose-400/40 flex items-center justify-center shrink-0">
              <AlertCircle className="w-6 h-6 text-rose-300" />
            </div>
            <div>
              <h3 className="font-extrabold text-white text-lg">
                {disputedBookings.length} Trip Disputes Require Review
              </h3>
              <p className="text-xs text-rose-200 mt-0.5">
                Customer or driver reported a fare or trip duration discrepancy requiring administrative resolution.
              </p>
            </div>
          </div>

          <Link
            to="/admin/bookings"
            className="px-6 py-3 bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs rounded-xl shadow-lg transition-all shrink-0"
          >
            Review Disputed Trips
          </Link>
        </div>
      )}

      {/* SITE-WIDE PRICING & HOURLY CHARGES CONTROL BANNER */}
      <div className="bg-gradient-to-r from-slate-900 via-brand-950 to-slate-900 text-white rounded-3xl p-6 shadow-xl mb-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 border border-brand-800/40">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-brand-500/20 border border-brand-400/30 flex items-center justify-center shrink-0">
            <Grid className="w-6 h-6 text-brand-300" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-extrabold uppercase tracking-widest text-brand-300 bg-brand-500/20 px-2 py-0.5 rounded">
                Site-Wide Controls
              </span>
            </div>
            <h3 className="font-black text-white text-lg sm:text-xl mt-0.5">
              Hourly Rates & Pricing Configuration
            </h3>
            <p className="text-xs text-slate-300 mt-1 max-w-xl">
              Decide hourly charges (₹299/hr, ₹349/hr, ₹1,000/hr), base package rates, night allowances, and outstation fees for all drive types site-wide.
            </p>
          </div>
        </div>

        <Link
          to="/admin/services"
          className="px-6 py-3.5 bg-brand-600 hover:bg-brand-500 text-white font-extrabold text-xs rounded-2xl shadow-lg transition-all shrink-0 flex items-center gap-2 border border-brand-400/30"
        >
          <Settings className="w-4 h-4" />
          Manage Rates & Drive Types
        </Link>
      </div>

      {/* Recent Drivers & Bookings Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        
        {/* Approved Drivers */}
        <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-soft">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-black text-slate-900 text-lg">Active Driver Roster</h3>
            <Link to="/admin/drivers" className="text-xs font-bold text-brand-600 hover:underline">
              View All
            </Link>
          </div>

          <div className="space-y-3">
            {approvedDrivers.length > 0 ? (
              approvedDrivers.slice(0, 5).map(driver => (
                <Link
                  key={driver.id}
                  to={`/drivers/${driver.id}`}
                  className="p-3.5 rounded-2xl bg-slate-50 hover:bg-slate-100/90 border border-slate-100 flex items-center justify-between transition-all group"
                  title="View Driver Profile"
                >
                  <div className="flex items-center gap-3">
                    <img src={resolveDriverPhoto(driver.photo, driver.name)} onError={(e) => handleDriverPhotoError(e, driver.name)} alt={driver.name} className="w-10 h-10 rounded-xl object-cover" />
                    <div>
                      <div className="flex items-center gap-1.5">
                        <h4 className="font-bold text-slate-900 text-xs sm:text-sm group-hover:text-brand-600 transition-colors">{driver.name}</h4>
                        <span className="text-[9px] font-mono font-bold bg-brand-50 text-brand-900 px-1.5 py-0.2 rounded border border-brand-200">
                          #{driver.driverCode || 'Code'}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500">{driver.area} • {driver.experienceYears} yrs exp</span>
                    </div>
                  </div>

                  <div className="text-right flex items-center gap-2">
                    <div>
                      <span className="text-xs font-bold text-amber-500 flex items-center justify-end gap-1">
                        <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                        {driver.rating}
                      </span>
                      <span className="text-[10px] text-emerald-600 font-bold block">{driver.totalTrips} trips</span>
                    </div>
                    {driver.isOnline ? (
                      <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                        ONLINE
                      </span>
                    ) : (
                      <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-600">
                        OFFLINE
                      </span>
                    )}
                  </div>
                </Link>
              ))
            ) : (
              <p className="text-xs text-slate-400 py-8 text-center font-medium">
                No approved drivers in active roster yet. New applications appear under Pending KYC.
              </p>
            )}
          </div>
        </div>

        {/* Live System Bookings */}
        <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-soft">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-black text-slate-900 text-lg">Recent Platform Bookings</h3>
            <Link to="/admin/bookings" className="text-xs font-bold text-brand-600 hover:underline">
              View All
            </Link>
          </div>

          <div className="space-y-3">
            {bookings.length > 0 ? (
              bookings.slice(0, 5).map(b => (
                <div key={b.id} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-xs text-brand-700">{b.id}</span>
                      <span className="text-[10px] font-bold bg-slate-200 text-slate-700 px-2 py-0.5 rounded">
                        {b.serviceTitle}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">Customer: {b.customerName} → Driver: {b.driverName}</p>
                  </div>

                  <div className="text-right">
                    <span className="font-black text-slate-900 text-xs block">₹{b.estimatedFare}</span>
                    <span className="text-[10px] font-bold text-slate-500">{b.status}</span>
                  </div>
                </div>
              ))
            ) : (
              <p className="text-xs text-slate-400 py-8 text-center font-medium">
                No platform bookings yet. Live dispatch requests will appear here in real-time.
              </p>
            )}
          </div>
        </div>

      </div>

    </div>
  );
};
