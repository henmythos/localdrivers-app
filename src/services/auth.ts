import { Capacitor } from '@capacitor/core';
import { dbService } from './database';
import { Driver } from '../types';
import { apiClient } from './apiClient';
import { auth } from './firebase';
import { nativeAuth } from './nativeAuth';

export interface AuthState {
  isDriverAuthenticated: boolean;
  driver: Driver | null;
  isAdminAuthenticated: boolean;
  adminEmail: string | null;
}

const DRIVER_AUTH_KEY = 'localdrivers_session_driver_id';
const DRIVER_SESSION_KEY = 'localdrivers_driver_session';
const ADMIN_AUTH_KEY = 'localdrivers_session_admin';
const ADMIN_TOKEN_KEY = 'localdrivers_admin_token';

export const authService = {
  // Get current session state with reliable local persistence and refresh safety
  getAuthState(): AuthState {
    const driverId = localStorage.getItem(DRIVER_AUTH_KEY);
    const adminToken = localStorage.getItem(ADMIN_TOKEN_KEY);
    const isAdmin = localStorage.getItem(ADMIN_AUTH_KEY) === 'true' && !!adminToken;

    let driver: Driver | null = null;
    if (driverId) {
      driver = dbService.getDriverById(driverId) || null;
      if (!driver) {
        const savedSession = localStorage.getItem(DRIVER_SESSION_KEY);
        if (savedSession) {
          try {
            const parsed = JSON.parse(savedSession);
            if (parsed && (parsed.id === driverId || parsed.id)) {
              driver = parsed;
              dbService.updateDriver(parsed.id, parsed);
            }
          } catch {}
        }
      }
    }

    return {
      isDriverAuthenticated: !!driver,
      driver,
      isAdminAuthenticated: isAdmin,
      adminEmail: isAdmin ? (localStorage.getItem('localdrivers_admin_email') || 'admin@localdrivers.in') : null,
    };
  },

  // Authoritative server-verified Admin API Authorization header
  getAdminAuthHeaders(): Record<string, string> {
    const token = localStorage.getItem(ADMIN_TOKEN_KEY) || '';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  },

  // Authoritative Driver API Authorization header (returns {} if no token)
  getDriverAuthHeaders(): Record<string, string> {
    const token = localStorage.getItem('localdrivers_driver_token') || '';
    return token ? { Authorization: `Bearer ${token}` } : {};
  },

  // Authoritative Firebase ID Token across Web JS SDK and Android Capacitor Native Plugin
  async getFirebaseTokenAsync(forceRefresh = false): Promise<string | null> {
    try {
      if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
        const session = await nativeAuth.getCurrentPhoneSession(forceRefresh);
        if (session?.signedIn && session.idToken) {
          return session.idToken;
        }
      }
    } catch {}
    try {
      const idToken = await auth?.currentUser?.getIdToken?.(forceRefresh);
      if (idToken) return idToken;
    } catch {}
    return null;
  },

  // Best-effort Authorization Bearer header for the current actor
  async getActorAuthHeaders(preferredRole?: 'admin' | 'driver' | 'customer'): Promise<Record<string, string>> {
    const adminToken = localStorage.getItem(ADMIN_TOKEN_KEY) || '';
    const driverToken = localStorage.getItem('localdrivers_driver_token') || '';

    if (preferredRole === 'admin') {
      return adminToken ? { Authorization: `Bearer ${adminToken}` } : {};
    }
    if (preferredRole === 'driver') {
      if (driverToken) return { Authorization: `Bearer ${driverToken}` };
      const fbToken = await this.getFirebaseTokenAsync();
      if (fbToken) return { Authorization: `Bearer ${fbToken}` };
      return adminToken ? { Authorization: `Bearer ${adminToken}` } : {};
    }
    if (preferredRole === 'customer') {
      const fbToken = await this.getFirebaseTokenAsync();
      if (fbToken) return { Authorization: `Bearer ${fbToken}` };
      return adminToken ? { Authorization: `Bearer ${adminToken}` } : {};
    }

    // Generic fallback priority
    if (driverToken && localStorage.getItem(DRIVER_AUTH_KEY)) {
      return { Authorization: `Bearer ${driverToken}` };
    }
    const fbToken = await this.getFirebaseTokenAsync();
    if (fbToken) return { Authorization: `Bearer ${fbToken}` };
    if (adminToken) return { Authorization: `Bearer ${adminToken}` };
    return {};
  },

  // Driver Login: calls live API, verifies credentials, saves session & updates state
  async loginDriver(
    identifier: string,
    password?: string
  ): Promise<{ success: boolean; driver?: Driver; error?: string; status?: string; driverCode?: string }> {
    const cleanId = identifier.trim();

    if (!cleanId) {
      return { success: false, error: 'Mobile Number is required' };
    }

    const res = await apiClient.post<{ success: boolean; driver?: Driver; token?: string; error?: string; status?: string; driverCode?: string }>(
      '/api/drivers/login',
      { identifier: cleanId, password: password || cleanId },
      { fallbackErrorMessage: 'Driver login service temporarily unavailable. Please retry.' }
    );

    if (res.success && res.data?.driver) {
      const driver = res.data.driver;
      localStorage.setItem(DRIVER_AUTH_KEY, driver.id);
      if (res.data.token) {
        localStorage.setItem('localdrivers_driver_token', res.data.token);
      }
      try {
        localStorage.setItem(DRIVER_SESSION_KEY, JSON.stringify(driver));
      } catch (err: any) {
        console.warn('[authService] Local session quota notice:', err.message);
      }
      dbService.updateDriver(driver.id, driver);
      return { success: true, driver };
    }

    const apiStatus = res.data?.status;
    const apiError = res.data?.error || res.error;

    if (res.status === 403 || apiStatus === 'Pending' || apiStatus === 'Rejected') {
      return {
        success: false,
        error: apiError || 'Your driver application is currently under verification review by Admin. Once approved, you will be able to log in.',
        status: apiStatus || 'Pending',
        driverCode: res.data?.driverCode,
      };
    }

    if (res.status === 401) {
      return {
        success: false,
        error: apiError || 'Incorrect password. Default password is your 10-digit mobile number.',
      };
    }

    if (res.status === 404 || res.status === 400) {
      return {
        success: false,
        error: apiError || 'Driver account not found with this Mobile Number. Please complete registration.',
      };
    }

    if (res.status >= 500 || !res.success) {
      return {
        success: false,
        error: apiError || 'Driver login service temporarily unavailable. Please retry shortly.',
      };
    }

    return { success: false, error: 'Login failed. Please retry.' };
  },

  // Driver Login / Status Check via Firebase Mobile OTP token
  async loginDriverWithFirebase(token: string): Promise<{
    success: boolean;
    driver?: Driver;
    error?: string;
    status?: 'Approved' | 'Pending' | 'Rejected' | 'NotRegistered' | string;
    driverCode?: string;
    driverName?: string;
    phone?: string;
    rejectionReason?: string;
  }> {
    if (!token) {
      return { success: false, error: 'Mobile OTP verification token is required.' };
    }

    const res = await apiClient.post<{
      success: boolean;
      driver?: Driver;
      token?: string;
      error?: string;
      status?: string;
      driverCode?: string;
      driverName?: string;
      phone?: string;
      rejectionReason?: string;
    }>(
      '/api/drivers/login',
      { idToken: token, firebaseToken: token },
      { fallbackErrorMessage: 'Driver authentication service temporarily unavailable. Please retry.' }
    );

    if (res.success && res.data?.driver) {
      const driver = res.data.driver;
      localStorage.setItem(DRIVER_AUTH_KEY, driver.id);
      if (res.data.token) {
        localStorage.setItem('localdrivers_driver_token', res.data.token);
      }
      try {
        localStorage.setItem(DRIVER_SESSION_KEY, JSON.stringify(driver));
      } catch (err: any) {
        console.warn('[authService] Local session quota notice:', err.message);
      }
      dbService.updateDriver(driver.id, driver);
      return { success: true, driver, status: 'Approved' };
    }

    const apiStatus = res.data?.status;
    const apiError = res.data?.error || res.error;

    if (res.status === 404 || apiStatus === 'NotRegistered') {
      return {
        success: false,
        status: 'NotRegistered',
        error: apiError || 'No driver onboarding profile found for this mobile number. Please complete Driver Onboarding first.',
      };
    }

    if (res.status === 403 || apiStatus === 'Pending' || apiStatus === 'Rejected') {
      return {
        success: false,
        status: apiStatus || 'Pending',
        driverCode: res.data?.driverCode,
        driverName: res.data?.driverName,
        phone: res.data?.phone,
        rejectionReason: res.data?.rejectionReason,
        error: apiError || 'Your driver application is currently under verification review by Admin.',
      };
    }

    return {
      success: false,
      status: apiStatus as any,
      driverCode: res.data?.driverCode,
      driverName: res.data?.driverName,
      phone: res.data?.phone,
      rejectionReason: res.data?.rejectionReason,
      error: apiError || 'Mobile OTP driver authentication failed. Please retry.',
    };
  },

  // Driver Login / Status Check via Firebase Mobile OTP token (explicit alias)
  async loginDriverWithPhoneToken(token: string) {
    return this.loginDriverWithFirebase(token);
  },

  // Logout Driver
  logoutDriver() {
    localStorage.removeItem(DRIVER_AUTH_KEY);
    localStorage.removeItem(DRIVER_SESSION_KEY);
    localStorage.removeItem('localdrivers_driver_token');
  },

  // Secure 2-Factor Server-Side Admin Login (Verified Admin Mobile OTP + Admin Credentials)
  async loginAdmin(
    username: string,
    password?: string,
    firebaseToken?: string
  ): Promise<{ success: boolean; error?: string }> {
    const cleanUser = username.trim();
    const cleanPass = (password || '').trim();

    if (!cleanUser || !cleanPass) {
      return { success: false, error: 'Admin User ID and Password are required.' };
    }
    if (!firebaseToken) {
      return { success: false, error: 'Admin Mobile OTP verification is required first.' };
    }

    const res = await apiClient.post<{ success: boolean; token?: string; error?: string }>(
      '/api/admin/login',
      {
        username: cleanUser,
        password: cleanPass,
        idToken: firebaseToken,
        firebaseToken,
      },
      { fallbackErrorMessage: 'Administrator authentication service temporarily unavailable.' }
    );

    if (res.success && res.data?.token) {
      localStorage.setItem(ADMIN_AUTH_KEY, 'true');
      localStorage.setItem(ADMIN_TOKEN_KEY, res.data.token);
      localStorage.setItem('localdrivers_admin_username', cleanUser);
      return { success: true };
    }

    return {
      success: false,
      error: res.data?.error || res.error || 'Invalid administrator credentials or unauthorized phone number.',
    };
  },

  // Logout Admin
  logoutAdmin() {
    localStorage.removeItem(ADMIN_AUTH_KEY);
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    localStorage.removeItem('localdrivers_admin_username');
    localStorage.removeItem('localdrivers_admin_email');
  }
};
