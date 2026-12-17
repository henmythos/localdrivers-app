import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  auth,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  fbSignOut,
  onAuthStateChanged,
  ConfirmationResult,
  FirebaseUser,
} from '../services/firebase';
import { nativeAuth } from '../services/nativeAuth';
import { customerService } from '../services/customer';

export interface AuthUser {
  id: string;
  uid: string;
  email: string | null;
  displayName: string | null;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  phoneNumber: string | null;
  phoneDigits10: string;
  photoURL: string | null;
  imageUrl: string | null;
  primaryEmailAddress?: { emailAddress: string };
  primaryPhoneNumber?: { phoneNumber: string };
}

export interface SendOtpResponse {
  autoVerified: boolean;
  verificationId?: string;
  user?: AuthUser;
  idToken?: string;
}

export interface AuthContextType {
  user: AuthUser | null;
  rawUser: FirebaseUser | null;
  isSignedIn: boolean;
  isLoaded: boolean;
  sendPhoneOtp: (phoneE164: string, recaptchaContainerId?: string, resend?: boolean) => Promise<SendOtpResponse>;
  verifyPhoneOtp: (otpCode: string, verificationId?: string) => Promise<{ user: AuthUser; idToken: string }>;
  signOut: (callback?: () => void) => Promise<void>;
  getToken: (forceRefresh?: boolean) => Promise<string | null>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  rawUser: null,
  isSignedIn: false,
  isLoaded: false,
  sendPhoneOtp: async () => ({ autoVerified: false }),
  verifyPhoneOtp: async () => {
    throw new Error('AuthProvider unavailable');
  },
  signOut: async () => {},
  getToken: async () => null,
});

function extractPhoneDigits10(phone?: string | null): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function buildPhoneAuthUser(params: {
  uid: string;
  phoneNumber?: string | null;
  displayName?: string | null;
  email?: string | null;
}): AuthUser {
  const cachedName = localStorage.getItem('localdrivers_customer_name') || '';
  const phone = params.phoneNumber || '';
  const phoneDigits10 = extractPhoneDigits10(phone);
  const fullName = params.displayName || cachedName || (phoneDigits10 ? `Rider ${phoneDigits10.slice(-4)}` : 'Rider');
  const parts = fullName.split(' ');

  return {
    id: params.uid,
    uid: params.uid,
    email: params.email || null,
    displayName: fullName,
    fullName,
    firstName: parts[0] || 'Rider',
    lastName: parts.slice(1).join(' ') || '',
    phoneNumber: phone || (phoneDigits10 ? `+91${phoneDigits10}` : null),
    phoneDigits10,
    photoURL: null,
    imageUrl: null,
    primaryEmailAddress: params.email ? { emailAddress: params.email } : undefined,
    primaryPhoneNumber: phone ? { phoneNumber: phone } : undefined,
  };
}

export const formatFirebaseUser = (fbUser: FirebaseUser | null): AuthUser | null => {
  if (!fbUser) return null;
  return buildPhoneAuthUser({
    uid: fbUser.uid,
    phoneNumber: fbUser.phoneNumber,
    displayName: fbUser.displayName,
    email: fbUser.email,
  });
};

export function mapPhoneAuthError(err: any): string {
  const code = String(err?.code || '').trim();
  const rawMsg = String(err?.message || '').trim();
  const lower = rawMsg.toLowerCase();

  if (code === 'auth/invalid-phone-number' || code === 'INVALID_PHONE') {
    return 'Please enter a valid mobile number with country code (e.g. +91 98765 43210).';
  }
  if (code === 'auth/too-many-requests' || code === 'TOO_MANY_REQUESTS') {
    return 'Too many OTP requests. Please wait a few minutes before requesting another OTP.';
  }
  if (code === 'auth/quota-exceeded' || lower.includes('quota')) {
    return 'SMS OTP quota exceeded for this project. Please try again later or check Firebase billing.';
  }
  if (code === 'auth/invalid-verification-code' || code === 'INVALID_OTP') {
    return 'Incorrect OTP code. Please check the 6-digit SMS code and try again.';
  }
  if (code === 'MISSING_VERIFICATION_ID') {
    return rawMsg || 'OTP verification session was not found on device. Tap "Resend OTP" to request a fresh code. [MISSING_VERIFICATION_ID]';
  }
  if (code === 'auth/code-expired' || code === 'auth/session-expired' || code === 'EXPIRED_OTP') {
    return rawMsg && rawMsg !== 'This OTP has expired. Please request a fresh OTP.'
      ? `This OTP session expired (${rawMsg}). Tap "Resend OTP" to receive a new code.`
      : `This OTP has expired (${code}). Tap "Resend OTP" to receive a new code.`;
  }
  if (code === 'auth/captcha-check-failed' || code === 'auth/missing-app-credential' || code === 'APP_VERIFICATION_FAILED') {
    return rawMsg || 'App verification / reCAPTCHA check could not complete. Please refresh and try again.';
  }
  if (code === 'auth/network-request-failed' || code === 'NETWORK_ERROR') {
    return 'Network error while communicating with Firebase Auth. Check your internet connection.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Phone Authentication is not enabled in Firebase Console (Authentication → Sign-in method → Phone).';
  }
  if (code && rawMsg && !rawMsg.includes(code)) {
    return `${rawMsg} [${code}]`;
  }
  return rawMsg || (code ? `Mobile OTP verification failed [${code}].` : 'Mobile OTP verification failed. Please try again.');
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [rawUser, setRawUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoaded, setIsLoaded] = useState<boolean>(false);

  const nativeTokenRef = useRef<string | null>(null);
  const webConfirmationRef = useRef<ConfirmationResult | null>(null);
  const recaptchaVerifierRef = useRef<RecaptchaVerifier | null>(null);
  const nativeVerificationIdRef = useRef<string | undefined>(undefined);
  const lastPhoneE164Ref = useRef<string>('');

  const syncVerifiedCustomer = async (authUser: AuthUser, idToken: string | null) => {
    if (!authUser.phoneDigits10 || !idToken) return;
    try {
      const prevPhone = localStorage.getItem('localdrivers_verified_customer_phone') || '';
      if (prevPhone && prevPhone !== authUser.phoneDigits10) {
        localStorage.removeItem('localdrivers_customer_name');
        localStorage.removeItem('localdrivers_customer_profile');
      }
      localStorage.setItem('localdrivers_verified_customer_phone', authUser.phoneDigits10);
      await customerService.syncCustomerProfileAsync(
        {
          phone: authUser.phoneDigits10,
          email: authUser.email || undefined,
          name: localStorage.getItem('localdrivers_customer_name') || authUser.fullName || '',
          firebaseUid: authUser.uid,
        },
        idToken
      );
    } catch (syncErr: any) {
      console.warn('[FirebasePhoneAuth] Customer sync notice:', syncErr?.message || syncErr);
    }
  };

  useEffect(() => {
    let cancelled = false;

    if (Capacitor.isNativePlatform()) {
      nativeAuth
        .getCurrentPhoneSession(false)
        .then((session) => {
          if (cancelled) return;
          if (session.signedIn && session.uid) {
            nativeTokenRef.current = session.idToken || null;
            const u = buildPhoneAuthUser({
              uid: session.uid,
              phoneNumber: session.phoneNumber,
            });
            setUser(u);
          } else {
            nativeTokenRef.current = null;
            setUser(null);
          }
          setIsLoaded(true);
        })
        .catch(() => {
          if (!cancelled) {
            setUser(null);
            setIsLoaded(true);
          }
        });

      const removeAutoVerifyListener = nativeAuth.addAutoVerifiedListener((res) => {
        if (cancelled || !res?.uid || !res?.idToken) return;
        nativeTokenRef.current = res.idToken;
        const authUser = buildPhoneAuthUser({
          uid: res.uid,
          phoneNumber: res.phoneNumber || lastPhoneE164Ref.current,
        });
        setUser(authUser);
        setIsLoaded(true);
        syncVerifiedCustomer(authUser, res.idToken).catch(() => {});
      });

      return () => {
        cancelled = true;
        removeAutoVerifyListener();
      };
    }

    // Web platform: subscribe to persistent Firebase Auth JS SDK session
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      if (cancelled) return;
      setRawUser(fbUser);
      setUser(formatFirebaseUser(fbUser));
      setIsLoaded(true);
    });

    return () => {
      cancelled = true;
      unsubscribe();
      if (recaptchaVerifierRef.current) {
        try {
          recaptchaVerifierRef.current.clear();
        } catch {}
        recaptchaVerifierRef.current = null;
      }
    };
  }, []);

  const clearRecaptcha = () => {
    if (recaptchaVerifierRef.current) {
      try {
        recaptchaVerifierRef.current.clear();
      } catch {}
      recaptchaVerifierRef.current = null;
    }
  };

  const sendPhoneOtp = async (
    phoneE164: string,
    recaptchaContainerId = 'firebase-recaptcha-container',
    resend = false
  ): Promise<SendOtpResponse> => {
    const cleanE164 = phoneE164.trim();
    lastPhoneE164Ref.current = cleanE164;

    try {
      if (Capacitor.isNativePlatform()) {
        const res = await nativeAuth.sendPhoneOtp(cleanE164, resend);
        if (res.status === 'auto_verified' && res.uid && res.idToken) {
          nativeTokenRef.current = res.idToken;
          const u = buildPhoneAuthUser({
            uid: res.uid,
            phoneNumber: res.phoneNumber || cleanE164,
          });
          setUser(u);
          await syncVerifiedCustomer(u, res.idToken);
          return { autoVerified: true, user: u, idToken: res.idToken };
        }
        nativeVerificationIdRef.current = res.verificationId;
        return { autoVerified: false, verificationId: res.verificationId };
      }

      // Web platform: reCAPTCHA verification via Firebase JS SDK
      clearRecaptcha();
      const containerEl = document.getElementById(recaptchaContainerId);
      if (!containerEl) {
        throw new Error('reCAPTCHA verification container is missing on the page.');
      }

      const verifier = new RecaptchaVerifier(auth, containerEl, {
        size: 'invisible',
      });
      recaptchaVerifierRef.current = verifier;
      await verifier.render();

      const confirmation = await signInWithPhoneNumber(auth, cleanE164, verifier);
      webConfirmationRef.current = confirmation;
      return { autoVerified: false, verificationId: confirmation.verificationId };
    } catch (err: any) {
      clearRecaptcha();
      throw new Error(mapPhoneAuthError(err));
    }
  };

  const verifyPhoneOtp = async (
    otpCode: string,
    verificationId?: string
  ): Promise<{ user: AuthUser; idToken: string }> => {
    const cleanOtp = otpCode.replace(/\D/g, '').trim();
    if (cleanOtp.length !== 6) {
      throw new Error('Please enter the 6-digit OTP code.');
    }

    try {
      if (Capacitor.isNativePlatform()) {
        const res = await nativeAuth.verifyPhoneOtp(cleanOtp, verificationId || nativeVerificationIdRef.current);
        nativeTokenRef.current = res.idToken;
        const authUser = buildPhoneAuthUser({
          uid: res.uid,
          phoneNumber: res.phoneNumber || lastPhoneE164Ref.current,
        });
        setUser(authUser);
        await syncVerifiedCustomer(authUser, res.idToken);
        return { user: authUser, idToken: res.idToken };
      }

      const confirmation = webConfirmationRef.current;
      if (!confirmation) {
        throw new Error('OTP session expired. Please request a new OTP.');
      }

      const credResult = await confirmation.confirm(cleanOtp);
      clearRecaptcha();
      const idToken = await credResult.user.getIdToken(true);
      const authUser = formatFirebaseUser(credResult.user)!;
      setRawUser(credResult.user);
      setUser(authUser);
      await syncVerifiedCustomer(authUser, idToken);
      return { user: authUser, idToken };
    } catch (err: any) {
      throw new Error(mapPhoneAuthError(err));
    }
  };

  const signOut = async (callback?: () => void): Promise<void> => {
    try {
      clearRecaptcha();
      webConfirmationRef.current = null;
      nativeVerificationIdRef.current = undefined;
      nativeTokenRef.current = null;
      if (Capacitor.isNativePlatform()) {
        await nativeAuth.signOutPhone();
      }
      await fbSignOut(auth).catch(() => {});
      setRawUser(null);
      setUser(null);
      localStorage.removeItem('localdrivers_session_admin');
      localStorage.removeItem('localdrivers_admin_token');
      localStorage.removeItem('localdrivers_admin_username');
      localStorage.removeItem('localdrivers_admin_email');
      localStorage.removeItem('localdrivers_driver_token');
      localStorage.removeItem('localdrivers_driver_id');
      localStorage.removeItem('localdrivers_driver_phone');
      localStorage.removeItem('localdrivers_session_driver_id');
      localStorage.removeItem('localdrivers_driver_session');
      localStorage.removeItem('localdrivers_customer_profile');
      localStorage.removeItem('localdrivers_verified_customer_phone');
      if (callback) {
        callback();
      }
    } catch (err) {
      console.error('[FirebasePhoneAuth] Sign out error:', err);
    }
  };

  const getToken = async (forceRefresh = false): Promise<string | null> => {
    if (Capacitor.isNativePlatform()) {
      try {
        const session = await nativeAuth.getCurrentPhoneSession(forceRefresh);
        if (session.signedIn && session.idToken) {
          nativeTokenRef.current = session.idToken;
          return session.idToken;
        }
      } catch {}
      return nativeTokenRef.current;
    }

    const activeUser = rawUser || auth.currentUser;
    if (!activeUser) return null;
    try {
      return await activeUser.getIdToken(forceRefresh);
    } catch (err) {
      console.error('[FirebasePhoneAuth] Error getting ID token:', err);
      return null;
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        rawUser,
        isSignedIn: Boolean(user),
        isLoaded,
        sendPhoneOtp,
        verifyPhoneOtp,
        signOut,
        getToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => useContext(AuthContext);
export const useUser = () => {
  const { user, isLoaded, isSignedIn } = useAuth();
  return { user, isLoaded, isSignedIn };
};
