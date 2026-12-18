import React, { useState, useEffect, useCallback, useRef, Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Header } from './components/common/Header';
import { BottomNav } from './components/common/BottomNav';
import { LocationPermissionGate, LocationGateStatus } from './components/common/LocationPermissionGate';
import { UserLocation } from './types';
import { locationService } from './services/location';
import { CustomerHome } from './pages/CustomerHome';
import { useAuth } from './context/AuthContext';
import { authService } from './services/auth';
import { customerService } from './services/customer';
import { nativeAuth } from './services/nativeAuth';
import { notificationsService } from './services/notifications';

function lazyNamed<T extends Record<string, any>, K extends keyof T>(
  loader: () => Promise<T>,
  exportName: K
) {
  return lazy(async () => {
    const mod = await loader();
    return { default: mod[exportName] as React.ComponentType<any> };
  });
}

const LocationModal = lazyNamed(() => import('./components/common/LocationModal'), 'LocationModal');

// Customer Pages (lazy-loaded to shrink cold-start JS bundle on Android)
const FindDriversPage = lazyNamed(() => import('./pages/FindDriversPage'), 'FindDriversPage');
const DriverProfilePage = lazyNamed(() => import('./pages/DriverProfilePage'), 'DriverProfilePage');
const BookingsPage = lazyNamed(() => import('./pages/BookingsPage'), 'BookingsPage');
const BookingDetailPage = lazyNamed(() => import('./pages/BookingDetailPage'), 'BookingDetailPage');
const ServicesPage = lazyNamed(() => import('./pages/ServicesPage'), 'ServicesPage');
const CustomerProfilePage = lazyNamed(() => import('./pages/customer/CustomerProfilePage'), 'CustomerProfilePage');
const CustomerLoginPage = lazyNamed(() => import('./pages/customer/CustomerLoginPage'), 'CustomerLoginPage');

// Driver Pages
const DriverLoginPage = lazyNamed(() => import('./pages/driver/DriverLoginPage'), 'DriverLoginPage');
const DriverRegisterPage = lazyNamed(() => import('./pages/driver/DriverRegisterPage'), 'DriverRegisterPage');
const DriverDashboardPage = lazyNamed(() => import('./pages/driver/DriverDashboardPage'), 'DriverDashboardPage');
const DriverPartnerProfilePage = lazyNamed(() => import('./pages/driver/DriverProfilePage'), 'DriverProfilePage');

// Admin Pages
const AdminLoginPage = lazyNamed(() => import('./pages/admin/AdminLoginPage'), 'AdminLoginPage');
const AdminDashboardPage = lazyNamed(() => import('./pages/admin/AdminDashboardPage'), 'AdminDashboardPage');
const AdminPendingDriversPage = lazyNamed(() => import('./pages/admin/AdminPendingDriversPage'), 'AdminPendingDriversPage');
const AdminDriversPage = lazyNamed(() => import('./pages/admin/AdminDriversPage'), 'AdminDriversPage');
const AdminBookingsPage = lazyNamed(() => import('./pages/admin/AdminBookingsPage'), 'AdminBookingsPage');
const AdminCustomersPage = lazyNamed(() => import('./pages/admin/AdminCustomersPage'), 'AdminCustomersPage');
const AdminServicesPage = lazyNamed(() => import('./pages/admin/AdminServicesPage'), 'AdminServicesPage');
const AdminSettingsPage = lazyNamed(() => import('./pages/admin/AdminSettingsPage'), 'AdminSettingsPage');

// Legal & Compliance Pages
const PrivacyPolicyPage = lazyNamed(() => import('./pages/legal/PrivacyPolicyPage'), 'PrivacyPolicyPage');
const TermsPage = lazyNamed(() => import('./pages/legal/TermsPage'), 'TermsPage');
const ContactPage = lazyNamed(() => import('./pages/legal/ContactPage'), 'ContactPage');
const AboutPage = lazyNamed(() => import('./pages/legal/AboutPage'), 'AboutPage');
const CancellationPolicyPage = lazyNamed(() => import('./pages/legal/CancellationPolicyPage'), 'CancellationPolicyPage');
const DataDeletionPage = lazyNamed(() => import('./pages/legal/DataDeletionPage'), 'DataDeletionPage');

const RouteFallback: React.FC = () => (
  <div className="min-h-[60vh] flex items-center justify-center px-4">
    <div className="flex flex-col items-center gap-2.5 text-center">
      <div className="w-8 h-8 rounded-full border-2 border-brand-600 border-t-transparent animate-spin" />
      <p className="text-xs font-bold text-slate-500">Loading screen...</p>
    </div>
  </div>
);

const RequireAdminAuth: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  if (!authService.getAuthState().isAdminAuthenticated) {
    return <Navigate to="/admin/login" replace />;
  }
  return children;
};

const FirebaseSessionSync: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isLoaded, isSignedIn, getToken } = useAuth();

  useEffect(() => {
    const cleanup = nativeAuth.initDeepLinkListener((url) => {
      try {
        const parsed = new URL(url);
        if (parsed.pathname && parsed.pathname !== '/') {
          navigate(parsed.pathname + parsed.search);
        }
      } catch {}
    });
    return () => cleanup();
  }, [navigate]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let handle: { remove: () => Promise<void> } | null = null;
    CapApp.addListener('backButton', ({ canGoBack }) => {
      if (location.pathname !== '/' && (canGoBack || window.history.length > 1)) {
        navigate(-1);
      } else {
        CapApp.exitApp().catch(() => {});
      }
    }).then((h) => {
      handle = h;
    }).catch(() => {});
    return () => {
      handle?.remove().catch(() => {});
    };
  }, [location.pathname, navigate]);

  useEffect(() => {
    const driverId = localStorage.getItem('localdrivers_driver_id') || '';
    const driverPhone = localStorage.getItem('localdrivers_driver_phone') || '';
    const verifiedPhone = (isSignedIn && user?.phoneDigits10) ? user.phoneDigits10 : '';
    const storedPhone = verifiedPhone || localStorage.getItem('localdrivers_verified_customer_phone') || '';
    const isAdminAuthed = authService.getAuthState().isAdminAuthenticated;

    if (verifiedPhone) {
      try {
        localStorage.setItem('localdrivers_verified_customer_phone', verifiedPhone);
      } catch {}
    }

    // Prompt once or sync FCM token when user signs in (Customer / Driver / Admin)
    if (isLoaded && (isSignedIn || driverId || storedPhone || isAdminAuthed)) {
      const role = isAdminAuthed ? 'admin' : driverId ? 'driver' : 'customer';
      const alreadyPrompted = localStorage.getItem('localdrivers_push_prompted') === '1';
      if (!alreadyPrompted) {
        localStorage.setItem('localdrivers_push_prompted', '1');
        notificationsService.registerPushNotificationsAsync({
          role,
          userId: driverId || user?.uid || '',
          email: user?.email || undefined,
          phone: driverPhone || storedPhone,
        }).catch(() => {});
      } else {
        notificationsService.syncExistingTokenAsync({
          role,
          userId: driverId || user?.uid || '',
          email: user?.email || undefined,
          phone: driverPhone || storedPhone,
        }).catch(() => {});
      }
    }

    if (!isLoaded || !isSignedIn || !user || !verifiedPhone) return;

    // Automatically sync customer profile to backend on cold restart / session hydration
    getToken().then(token => {
      if (!token) return;
      customerService.syncCustomerProfileAsync(
        {
          phone: verifiedPhone,
          name: user.fullName || user.firstName || 'Customer',
          email: user.email || undefined,
          avatarUrl: user.imageUrl || '',
          firebaseUid: user.uid,
        },
        token
      ).catch(() => {});
    }).catch(() => {});
  }, [isLoaded, isSignedIn, user, getToken]);

  return null;
};

const LOCATION_EXEMPT_PATHS = new Set(['/privacy', '/terms', '/cancellation', '/data-deletion']);

const AppShell: React.FC = () => {
  const location = useLocation();
  const [userLocation, setUserLocation] = useState<UserLocation>(() => locationService.getStoredLocation());
  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
  const [locationGateStatus, setLocationGateStatus] = useState<LocationGateStatus>('checking');
  const [locationGateError, setLocationGateError] = useState<string | null>(null);
  const [isDetectingLocation, setIsDetectingLocation] = useState<boolean>(false);
  const detectInFlightRef = useRef<boolean>(false);

  const handleOpenLocationModal = () => {
    setIsLocationModalOpen(true);
  };

  const handleSelectLocation = (nextLocation: UserLocation) => {
    setUserLocation(nextLocation);
    locationService.saveLocation(nextLocation);
  };

  const requestAndLoadPresentLocation = useCallback(async (backgroundIfGranted = false) => {
    if (detectInFlightRef.current) return;
    detectInFlightRef.current = true;
    setIsDetectingLocation(true);
    setLocationGateError(null);

    try {
      if (backgroundIfGranted) {
        const permState = await locationService.checkLocationPermissionAsync();
        if (permState === 'granted') {
          setLocationGateStatus('granted');
        }
      }

      const res = await locationService.detectPresentLocationAsync();
      if (res.ok) {
        setUserLocation(res.location);
        setLocationGateStatus('granted');
        setLocationGateError(null);
      } else {
        setLocationGateStatus(res.reason === 'unsupported' ? 'denied' : res.reason);
        setLocationGateError(res.message);
      }
    } finally {
      detectInFlightRef.current = false;
      setIsDetectingLocation(false);
    }
  }, []);

  // Mandatory startup check: request location permission & load present GPS location on app/website open
  useEffect(() => {
    requestAndLoadPresentLocation(true);
  }, [requestAndLoadPresentLocation]);

  // Automatically retry when user returns from Android App/Location Settings or browser permission tab
  useEffect(() => {
    if (locationGateStatus === 'granted') return;

    const handleResumeCheck = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      locationService.checkLocationPermissionAsync().then((perm) => {
        if (perm === 'granted') {
          requestAndLoadPresentLocation(true);
        }
      }).catch(() => {});
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleResumeCheck);
    }

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) handleResumeCheck();
      }).then((h) => {
        appStateHandle = h;
      }).catch(() => {});
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleResumeCheck);
      }
      appStateHandle?.remove().catch(() => {});
    };
  }, [locationGateStatus, requestAndLoadPresentLocation]);

  const isGateBypassedForPolicyRoute = LOCATION_EXEMPT_PATHS.has(location.pathname);

  return (
    <>
      <FirebaseSessionSync />
      <div className="flex flex-col min-h-screen bg-slate-50 text-slate-900 font-sans">
        
        {/* Header */}
        <Header
          userLocation={userLocation}
          onRequestLocation={handleOpenLocationModal}
        />

        {/* Main Route Content */}
        <main className="flex-1">
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              {/* Customer Routes */}
              <Route
                path="/"
                element={
                  <CustomerHome
                    userLocation={userLocation}
                    onRequestLocation={handleOpenLocationModal}
                  />
                }
              />
              <Route
                path="/find-drivers"
                element={
                  <FindDriversPage
                    userLocation={userLocation}
                    onRequestLocation={handleOpenLocationModal}
                  />
                }
              />
              <Route path="/drivers" element={<Navigate to="/find-drivers" replace />} />
              <Route path="/drivers/:id" element={<DriverProfilePage />} />
              <Route path="/bookings" element={<BookingsPage />} />
              <Route path="/bookings/:id" element={<BookingDetailPage />} />
              <Route path="/services" element={<ServicesPage />} />
              <Route path="/customer/profile" element={<CustomerProfilePage />} />
              <Route path="/customer/login" element={<CustomerLoginPage />} />
              <Route path="/profile" element={<CustomerProfilePage />} />
              <Route path="/login" element={<CustomerLoginPage />} />

              {/* Legal & Play Store Pages */}
              <Route path="/privacy" element={<PrivacyPolicyPage />} />
              <Route path="/terms" element={<TermsPage />} />
              <Route path="/contact" element={<ContactPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/cancellation" element={<CancellationPolicyPage />} />
              <Route path="/data-deletion" element={<DataDeletionPage />} />

              {/* Driver Routes */}
              <Route path="/driver/login" element={<DriverLoginPage />} />
              <Route path="/driver/register" element={<DriverRegisterPage />} />
              <Route path="/driver/dashboard" element={<DriverDashboardPage />} />
              <Route path="/driver/requests" element={<DriverDashboardPage />} />
              <Route path="/driver/bookings" element={<DriverDashboardPage />} />
              <Route path="/driver/profile" element={<DriverPartnerProfilePage />} />

              {/* Admin Routes */}
              <Route path="/admin/login" element={<AdminLoginPage />} />
              <Route path="/admin/dashboard" element={<RequireAdminAuth><AdminDashboardPage /></RequireAdminAuth>} />
              <Route path="/admin/drivers/pending" element={<RequireAdminAuth><AdminPendingDriversPage /></RequireAdminAuth>} />
              <Route path="/admin/drivers" element={<RequireAdminAuth><AdminDriversPage /></RequireAdminAuth>} />
              <Route path="/admin/bookings" element={<RequireAdminAuth><AdminBookingsPage /></RequireAdminAuth>} />
              <Route path="/admin/customers" element={<RequireAdminAuth><AdminCustomersPage /></RequireAdminAuth>} />
              <Route path="/admin/services" element={<RequireAdminAuth><AdminServicesPage /></RequireAdminAuth>} />
              <Route path="/admin/settings" element={<RequireAdminAuth><AdminSettingsPage /></RequireAdminAuth>} />

              {/* Authentication Callbacks */}
              <Route path="/sso-callback" element={<Navigate to="/" replace />} />

              {/* Fallback */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </main>

        {/* Mobile Bottom Navigation */}
        <BottomNav />
      </div>

      {/* Mandatory Location Permission Gate */}
      {!isGateBypassedForPolicyRoute && (
        <LocationPermissionGate
          status={locationGateStatus}
          errorMessage={locationGateError}
          isRequesting={isDetectingLocation}
          onRetry={() => requestAndLoadPresentLocation(false)}
        />
      )}

      {/* Interactive Location Selector Modal */}
      {isLocationModalOpen && (
        <Suspense fallback={null}>
          <LocationModal
            isOpen={isLocationModalOpen}
            onClose={() => setIsLocationModalOpen(false)}
            currentLocation={userLocation}
            onSelectLocation={handleSelectLocation}
          />
        </Suspense>
      )}
    </>
  );
};

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  );
};

export default App;
