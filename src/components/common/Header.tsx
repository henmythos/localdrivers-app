import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, Menu, X, Shield, User, MapPin, ChevronDown, HelpCircle, Briefcase, Car, Phone, CheckCheck, BellRing } from 'lucide-react';
import { UserLocation } from '../../types';
import { ReportDriverModal } from './ReportDriverModal';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { useAuth } from '../../context/AuthContext';
import { authService } from '../../services/auth';
import { notificationsService, AppNotificationItem } from '../../services/notifications';

interface HeaderProps {
  userLocation: UserLocation;
  onRequestLocation: () => void;
}

export const Header: React.FC<HeaderProps> = ({ userLocation, onRequestLocation }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const path = location.pathname;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationsList, setNotificationsList] = useState<AppNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [isEnablingPush, setIsEnablingPush] = useState(false);

  useBodyScrollLock(mobileMenuOpen || notificationsOpen, () => {
    setMobileMenuOpen(false);
    setNotificationsOpen(false);
  });

  const isDriver = path.startsWith('/driver');
  const isAdmin = path.startsWith('/admin');
  const { user, isSignedIn } = useAuth();
  const isFirebaseAdmin = authService.getAuthState().isAdminAuthenticated;

  const getNotificationIdentity = () => {
    const authState = authService.getAuthState();
    const email = user?.email?.toLowerCase() || '';
    const verifiedPhone = user?.phoneDigits10 || '';
    const storedPhone = localStorage.getItem('localdrivers_verified_customer_phone') || '';
    const driverPhone = authState.driver?.phone || localStorage.getItem('localdrivers_driver_phone') || '';
    const driverId = authState.driver?.id || localStorage.getItem('localdrivers_driver_id') || '';
    return {
      role: (authState.isAdminAuthenticated ? 'admin' : driverId ? 'driver' : 'customer') as 'customer' | 'driver' | 'admin',
      userId: driverId || user?.uid || '',
      email,
      phone: isDriver ? driverPhone : (verifiedPhone || storedPhone || driverPhone),
    };
  };

  const loadNotifications = async () => {
    try {
      const id = getNotificationIdentity();
      // Avoid unnecessary network polling on anonymous guest screens
      if (!id.userId && !id.phone && !id.email && id.role === 'customer') {
        const perm = await notificationsService.getPermissionStatusAsync();
        setPushEnabled(perm);
        return;
      }
      const [perm, data] = await Promise.all([
        notificationsService.getPermissionStatusAsync(),
        notificationsService.fetchNotificationsAsync(id),
      ]);
      setPushEnabled(perm);
      setNotificationsList(data.notifications);
      setUnreadCount(data.unreadCount);
    } catch { }
  };

  useEffect(() => {
    loadNotifications();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadNotifications();
    }, 15000);
    return () => clearInterval(timer);
  }, [isSignedIn, user, path]);

  const handleEnablePush = async () => {
    setIsEnablingPush(true);
    try {
      const id = getNotificationIdentity();
      const res = await notificationsService.registerPushNotificationsAsync(id);
      setPushEnabled(res.granted);
    } finally {
      setIsEnablingPush(false);
    }
  };

  const handleMarkAllRead = async () => {
    const id = getNotificationIdentity();
    await notificationsService.markReadAsync(id);
    setUnreadCount(0);
    setNotificationsList(prev => prev.map(n => ({ ...n, isRead: true })));
  };

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80 shadow-xs">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">

        {/* Left: Brand Logo & Interactive Location Selector */}
        <div className="flex items-center gap-3 sm:gap-6 min-w-0">
          <Link to="/" className="flex items-center gap-2 shrink-0">
            <img
              src="/logo-sm.png"
              alt="LOCAL DRIVERS"
              decoding="async"
              className="h-9 sm:h-10 object-contain"
            />
          </Link>

          {/* Quick Location Badge (Desktop & Tablet) */}
          <button
            onClick={onRequestLocation}
            className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-100/90 hover:bg-slate-200/80 border border-slate-200 text-slate-800 transition-colors text-xs font-semibold max-w-[240px]"
            title="Change Location"
          >
            <MapPin className="w-3.5 h-3.5 text-brand-600 shrink-0" />
            <span className="truncate">{userLocation.area || 'Hyderabad'}</span>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          </button>
        </div>

        {/* Right Navigation & Actions */}
        <div className="flex items-center gap-2 sm:gap-3">

          {/* Consumer Desktop Navigation */}
          {!isDriver && !isAdmin && (
            <div className="hidden md:flex items-center gap-1 text-xs font-bold text-slate-700">
              <Link
                to="/find-drivers"
                className="px-3.5 py-2 rounded-xl hover:text-brand-600 hover:bg-slate-100 transition-colors"
              >
                Find Drivers
              </Link>
              <Link
                to="/bookings"
                className="px-3.5 py-2 rounded-xl hover:text-brand-600 hover:bg-slate-100 transition-colors"
              >
                My Bookings
              </Link>
              <Link
                to="/services"
                className="px-3.5 py-2 rounded-xl hover:text-brand-600 hover:bg-slate-100 transition-colors"
              >
                Services
              </Link>

              <button
                onClick={() => setReportModalOpen(true)}
                className="px-3 py-2 text-slate-500 hover:text-slate-800 rounded-xl hover:bg-slate-100 transition-colors flex items-center gap-1.5 font-medium"
              >
                <HelpCircle className="w-4 h-4 text-slate-400" />
                <span>Help</span>
              </button>

              <a
                href="tel:+918500274288"
                className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition-colors border border-emerald-200"
                title="Call 24/7 Helpline (+91 85002 74288)"
              >
                <Phone className="w-3.5 h-3.5 text-emerald-600" />
                <span>85002 74288</span>
              </a>

              <div className="h-4 w-px bg-slate-200 mx-1" />

              {/* Professional Drive Partner CTA */}
              <Link
                to="/driver/register"
                className="flex items-center gap-1.5 text-xs font-bold text-slate-900 bg-slate-100 hover:bg-slate-200 px-3.5 py-2 rounded-xl transition-colors border border-slate-200"
              >
                <Car className="w-3.5 h-3.5 text-slate-700" />
                <span>Drive with Us</span>
              </Link>
            </div>
          )}

          {/* Mode Switchers for Driver / Admin Modes */}
          {isDriver && (
            <div className="hidden sm:flex items-center gap-2">
              <span className="text-xs font-extrabold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-full border border-amber-200">
                Driver Mode
              </span>
              <Link
                to="/"
                className="text-xs font-bold text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-lg bg-slate-100"
              >
                Switch to Rider
              </Link>
            </div>
          )}

          {isAdmin && (
            <div className="hidden sm:flex items-center gap-2">
              <span className="text-xs font-extrabold text-purple-700 bg-purple-50 px-2.5 py-1 rounded-full border border-purple-200">
                Admin Console
              </span>
              <Link
                to="/"
                className="text-xs font-bold text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-lg bg-slate-100"
              >
                Exit to Rider
              </Link>
            </div>
          )}

          {/* Firebase Auth Controls */}
          {isSignedIn && user ? (
            <div className="flex items-center gap-2">
              <Link
                to="/customer/profile"
                className="hidden sm:flex items-center gap-1.5 text-xs font-bold text-brand-700 bg-brand-50 hover:bg-brand-100 px-3 py-1.5 rounded-xl border border-brand-200 transition-colors"
                title="Customer Profile & Rides"
              >
                <User className="w-3.5 h-3.5 text-brand-600" />
                <span>My Profile</span>
              </Link>
              {isFirebaseAdmin && !isAdmin && (
                <Link
                  to="/admin/dashboard"
                  className="hidden sm:flex items-center gap-1.5 text-xs font-bold text-purple-700 bg-purple-50 hover:bg-purple-100 px-3 py-1.5 rounded-xl border border-purple-200 transition-colors"
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span>Admin</span>
                </Link>
              )}
              <Link
                to="/customer/profile"
                className="w-8 h-8 rounded-full overflow-hidden border border-slate-200 flex items-center justify-center bg-brand-100 text-brand-800 text-xs font-bold"
                title={user.fullName || 'User Profile'}
              >
                {user.imageUrl ? (
                  <img src={user.imageUrl} alt={user.fullName || 'User'} className="w-full h-full object-cover" />
                ) : (
                  <span>{(user.firstName || 'U')[0].toUpperCase()}</span>
                )}
              </Link>
            </div>
          ) : (
            <Link
              to="/customer/login"
              className="flex items-center gap-1.5 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 px-3.5 py-1.5 rounded-xl transition-colors border border-slate-200"
            >
              <User className="w-3.5 h-3.5 text-slate-700" />
              <span>Sign In</span>
            </Link>
          )}

          {/* Notification Bell */}
          <div className="relative">
            <button
              onClick={() => {
                const next = !notificationsOpen;
                setNotificationsOpen(next);
                if (next) loadNotifications();
              }}
              className="p-2 text-slate-600 hover:text-slate-900 rounded-full hover:bg-slate-100 transition-colors relative cursor-pointer"
              title="Notifications"
              aria-label="Notifications"
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-brand-600 text-white text-[10px] font-black flex items-center justify-center ring-2 ring-white">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
              {unreadCount === 0 && !pushEnabled && (
                <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-white" />
              )}
            </button>

            {notificationsOpen && (
              <>
                <div
                  onClick={() => setNotificationsOpen(false)}
                  className="fixed inset-0 z-40"
                />
                <div className="fixed sm:absolute right-3 sm:right-0 left-3 sm:left-auto top-16 sm:top-12 sm:w-96 z-50 bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in duration-150">
                  <div className="px-4 py-3.5 bg-slate-900 text-white flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Bell className="w-4 h-4 text-brand-400" />
                      <h3 className="font-extrabold text-sm">Notifications</h3>
                      {unreadCount > 0 && (
                        <span className="text-[10px] font-black bg-brand-600 px-2 py-0.5 rounded-full">
                          {unreadCount} new
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {unreadCount > 0 && (
                        <button
                          onClick={handleMarkAllRead}
                          className="text-[11px] font-bold text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
                        >
                          <CheckCheck className="w-3.5 h-3.5" />
                          <span>Mark read</span>
                        </button>
                      )}
                      <button
                        onClick={() => setNotificationsOpen(false)}
                        className="p-1 text-slate-400 hover:text-white rounded-lg cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {!pushEnabled && (
                    <div className="p-3 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <BellRing className="w-4 h-4 text-amber-700 shrink-0" />
                        <p className="text-[11px] font-bold text-amber-950 truncate">
                          Turn on instant ride & OTP push alerts
                        </p>
                      </div>
                      <button
                        onClick={handleEnablePush}
                        disabled={isEnablingPush}
                        className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-extrabold rounded-xl shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {isEnablingPush ? 'Enabling...' : 'Enable'}
                      </button>
                    </div>
                  )}

                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notificationsList.length > 0 ? (
                      notificationsList.map((n) => (
                        <button
                          key={n.id}
                          onClick={async () => {
                            if (!n.isRead) {
                              notificationsService.markReadAsync({ notificationId: n.id }).catch(() => { });
                              setNotificationsList(prev => prev.map(item => item.id === n.id ? { ...item, isRead: true } : item));
                              setUnreadCount(c => Math.max(0, c - 1));
                            }
                            setNotificationsOpen(false);
                            if (n.link) {
                              navigate(n.link);
                            }
                          }}
                          className={`w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors flex items-start gap-2.5 cursor-pointer ${!n.isRead ? 'bg-brand-50/50' : 'bg-white'
                            }`}
                        >
                          <span
                            className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${!n.isRead ? 'bg-brand-600' : 'bg-slate-300'
                              }`}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-extrabold text-slate-900">{n.title}</p>
                            <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">{n.body}</p>
                            {n.createdAt && (
                              <span className="text-[10px] text-slate-400 mt-1 block">
                                {new Date(n.createdAt.replace(' ', 'T') + (n.createdAt.endsWith('Z') ? '' : 'Z')).toLocaleString()}
                              </span>
                            )}
                          </div>
                        </button>
                      ))
                    ) : (
                      <div className="p-8 text-center">
                        <Bell className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                        <p className="text-xs font-bold text-slate-700">No notifications yet</p>
                        <p className="text-[11px] text-slate-500 mt-1">
                          Booking confirmations, driver acceptance, OTP alerts, and ride updates will appear here.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Hamburger Menu Toggle (Mobile) */}
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="p-2 text-slate-700 hover:text-navy-900 rounded-xl hover:bg-slate-100 transition-colors md:hidden"
            aria-label="Open menu"
          >
            {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>

        </div>
      </div>

      {/* Mobile Drawer Menu & Overlay Backdrop */}
      {mobileMenuOpen && (
        <>
          <div
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 top-16 bg-black/40 backdrop-blur-xs z-30 md:hidden animate-in fade-in duration-150"
            aria-hidden="true"
          />
          <div className="md:hidden relative z-40 bg-white border-b border-slate-200 px-4 pt-3 pb-6 space-y-3 shadow-xl animate-in slide-in-from-top-2 duration-150 max-h-[calc(100vh-4rem)] overflow-y-auto overscroll-contain">
            {/* Location button inside drawer */}
            <button
              onClick={() => {
                setMobileMenuOpen(false);
                onRequestLocation();
              }}
              className="w-full flex items-center justify-between p-3.5 bg-slate-50 hover:bg-slate-100 rounded-2xl border border-slate-200 text-xs font-bold text-slate-800 transition-colors"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <MapPin className="w-4 h-4 text-brand-600 shrink-0" />
                <div className="text-left truncate">
                  <span className="block text-[10px] uppercase tracking-wider text-slate-400">Search Area</span>
                  <span className="font-extrabold text-slate-900 truncate block">{userLocation.address || 'Hyderabad'}</span>
                </div>
              </div>
              <span className="text-brand-600 text-xs font-extrabold uppercase shrink-0">Change</span>
            </button>

            <div className="grid grid-cols-2 gap-2 pt-1 text-xs font-bold">
              <Link
                to="/find-drivers"
                onClick={() => setMobileMenuOpen(false)}
                className="p-3 bg-slate-50 hover:bg-slate-100 rounded-xl text-slate-800 text-center border border-slate-100"
              >
                Find Drivers
              </Link>
              <Link
                to="/bookings"
                onClick={() => setMobileMenuOpen(false)}
                className="p-3 bg-slate-50 hover:bg-slate-100 rounded-xl text-slate-800 text-center border border-slate-100"
              >
                My Bookings
              </Link>
              <Link
                to="/services"
                onClick={() => setMobileMenuOpen(false)}
                className="p-3 bg-slate-50 hover:bg-slate-100 rounded-xl text-slate-800 text-center border border-slate-100"
              >
                Services
              </Link>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  setReportModalOpen(true);
                }}
                className="p-3 bg-slate-50 hover:bg-slate-100 rounded-xl text-slate-800 text-center border border-slate-100"
              >
                Help & Support
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 space-y-2">
              <a
                href="tel:+918500274288"
                className="w-full p-2.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800 text-center flex items-center justify-center gap-2"
              >
                <Phone className="w-3.5 h-3.5 text-emerald-600" />
                <span>24/7 Helpline: +91 85002 74288</span>
              </a>

              <Link
                to="/driver/register"
                onClick={() => setMobileMenuOpen(false)}
                className="w-full p-3 bg-slate-900 text-white rounded-xl text-xs font-extrabold text-center flex items-center justify-center gap-2 shadow-sm"
              >
                <Car className="w-4 h-4 text-amber-400" />
                <span>Drive with Us (Partner Register)</span>
              </Link>

              {/* Mobile Firebase Sign In / User Profile */}
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex items-center justify-between">
                {isSignedIn && user ? (
                  <>
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full overflow-hidden border border-slate-200 flex items-center justify-center bg-brand-100 text-brand-800 text-xs font-bold">
                        {user.imageUrl ? (
                          <img src={user.imageUrl} alt={user.fullName || 'User'} className="w-full h-full object-cover" />
                        ) : (
                          <span>{(user.firstName || 'U')[0].toUpperCase()}</span>
                        )}
                      </div>
                      <div className="text-left">
                        <span className="text-[10px] text-slate-400 block font-bold">SIGNED IN AS</span>
                        <span className="text-xs font-bold text-slate-800 truncate block max-w-[190px]">
                          {user.phoneNumber || (user.phoneDigits10 ? `+91 ${user.phoneDigits10}` : user.fullName || 'Verified User')}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Link
                        to="/customer/profile"
                        onClick={() => setMobileMenuOpen(false)}
                        className="text-[11px] font-extrabold text-brand-700 bg-brand-50 hover:bg-brand-100 px-2.5 py-1.5 rounded-lg border border-brand-200"
                      >
                        Profile
                      </Link>
                      {isFirebaseAdmin && (
                        <Link
                          to="/admin/dashboard"
                          onClick={() => setMobileMenuOpen(false)}
                          className="text-[11px] font-extrabold text-purple-700 bg-purple-50 hover:bg-purple-100 px-2.5 py-1.5 rounded-lg border border-purple-200"
                        >
                          Admin
                        </Link>
                      )}
                    </div>
                  </>
                ) : (
                  <Link
                    to="/customer/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full py-2.5 bg-slate-900 text-white rounded-lg text-xs font-bold flex items-center justify-center gap-2"
                  >
                    <User className="w-3.5 h-3.5" />
                    <span>Sign In</span>
                  </Link>
                )}
              </div>

              <div className="flex items-center justify-between px-1 text-[11px] text-slate-400 pt-1">
                <Link
                  to="/driver/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="hover:text-slate-700 font-semibold"
                >
                  Driver Sign In
                </Link>
                <Link
                  to="/admin/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="hover:text-slate-700 font-semibold"
                >
                  Admin Console
                </Link>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Global Report / Support Modal */}
      <ReportDriverModal
        isOpen={reportModalOpen}
        onClose={() => setReportModalOpen(false)}
      />
    </header>
  );
};
