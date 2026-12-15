import React, { createContext, useContext, useState, useEffect } from 'react';
import { 
  onAuthStateChanged, 
  signInWithPopup,
  signInWithRedirect,
  signInWithCredential,
  GoogleAuthProvider,
  getRedirectResult,
  signOut as fbSignOut, 
  User as FirebaseUser 
} from 'firebase/auth';
import { auth, googleProvider } from '../services/firebase';
import { Capacitor } from '@capacitor/core';
import { nativeAuth } from '../services/nativeAuth';

export interface AuthUser {
  id: string;
  uid: string;
  email: string | null;
  displayName: string | null;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  phoneNumber: string | null;
  photoURL: string | null;
  imageUrl: string | null;
  primaryEmailAddress?: { emailAddress: string };
  primaryPhoneNumber?: { phoneNumber: string };
}

export interface AuthContextType {
  user: AuthUser | null;
  rawUser: FirebaseUser | null;
  isSignedIn: boolean;
  isLoaded: boolean;
  signInWithGoogle: (redirectUrl?: string) => Promise<AuthUser | null>;
  signOut: (callback?: () => void) => Promise<void>;
  getToken: () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  rawUser: null,
  isSignedIn: false,
  isLoaded: false,
  signInWithGoogle: async () => null,
  signOut: async () => {},
  getToken: async () => null,
});

export const formatFirebaseUser = (fbUser: FirebaseUser | null): AuthUser | null => {
  if (!fbUser) return null;
  const fullName = fbUser.displayName || '';
  const parts = fullName.split(' ');
  const firstName = parts[0] || '';
  const lastName = parts.slice(1).join(' ') || '';
  const email = fbUser.email || '';
  const photoURL = fbUser.photoURL || '';
  const phoneNumber = fbUser.phoneNumber || '';

  return {
    id: fbUser.uid,
    uid: fbUser.uid,
    email: fbUser.email,
    displayName: fbUser.displayName,
    fullName: fullName || (email ? email.split('@')[0] : 'User'),
    firstName: firstName || 'User',
    lastName,
    phoneNumber: fbUser.phoneNumber,
    photoURL,
    imageUrl: photoURL,
    primaryEmailAddress: email ? { emailAddress: email } : undefined,
    primaryPhoneNumber: phoneNumber ? { phoneNumber } : undefined,
  };
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [rawUser, setRawUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoaded, setIsLoaded] = useState<boolean>(false);

  useEffect(() => {
    // Check if coming back from redirect
    getRedirectResult(auth)
      .then((result) => {
        if (result?.user) {
          setRawUser(result.user);
          setUser(formatFirebaseUser(result.user));
        }
      })
      .catch((err) => {
        console.warn('[FirebaseAuth] Redirect result error:', err);
      });

    // Listen to live auth changes
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      setRawUser(fbUser);
      setUser(formatFirebaseUser(fbUser));
      setIsLoaded(true);
    });

    return () => unsubscribe();
  }, []);

  const signInWithGoogle = async (_redirectUrl?: string): Promise<AuthUser | null> => {
    try {
      // On Native Android/iOS (Capacitor), ALWAYS use the native in-app Google Account Picker.
      // Never use signInWithPopup/signInWithRedirect here so users are never kicked out to Chrome.
      if (Capacitor.isNativePlatform()) {
        const nativeRes = await nativeAuth.signInWithGoogle();
        if (!nativeRes?.idToken) {
          throw new Error('Google sign-in did not return an ID token.');
        }
        try {
          const credential = GoogleAuthProvider.credential(nativeRes.idToken);
          const result = await signInWithCredential(auth, credential);
          const formatted = formatFirebaseUser(result.user);
          setRawUser(result.user);
          setUser(formatted);
          return formatted;
        } catch (fbErr: any) {
          const fbCode = fbErr?.code || 'auth/firebase-credential-failed';
          const fbMsg = fbErr?.message || 'Firebase could not verify your Google account token.';
          throw new Error(`Firebase Google sign-in error (${fbCode}): ${fbMsg}`);
        }
      }

      // On Web browsers, signInWithPopup directly inside the user click preserves activation state
      const result = await signInWithPopup(auth, googleProvider);
      const formatted = formatFirebaseUser(result.user);
      setRawUser(result.user);
      setUser(formatted);
      return formatted;
    } catch (err: any) {
      console.warn('[FirebaseAuth] Google sign-in error:', err);
      const msg = String(err?.message || '').toLowerCase();
      const isNative = Capacitor.isNativePlatform();
      if (
        err?.code === 'CANCELLED' ||
        (!isNative && (err?.code === 'auth/popup-closed-by-user' || err?.code === 'auth/cancelled-popup-request')) ||
        (err?.code === undefined && (msg === 'cancelled' || msg === 'canceled'))
      ) {
        return null;
      }
      if (!isNative && err?.code === 'auth/popup-blocked') {
        await signInWithRedirect(auth, googleProvider);
        return null;
      }
      throw err;
    }
  };

  const signOut = async (callback?: () => void): Promise<void> => {
    try {
      await fbSignOut(auth);
      await nativeAuth.signOutGoogle();
      setRawUser(null);
      setUser(null);
      localStorage.removeItem('localdrivers_session_admin');
      localStorage.removeItem('localdrivers_admin_token');
      localStorage.removeItem('localdrivers_admin_username');
      localStorage.removeItem('localdrivers_driver_token');
      localStorage.removeItem('localdrivers_driver_id');
      localStorage.removeItem('localdrivers_driver_phone');
      if (callback) {
        callback();
      }
    } catch (err) {
      console.error('[FirebaseAuth] Sign out error:', err);
    }
  };

  const getToken = async (): Promise<string | null> => {
    const activeUser = rawUser || auth.currentUser;
    if (!activeUser) return null;
    try {
      return await activeUser.getIdToken();
    } catch (err) {
      console.error('[FirebaseAuth] Error getting ID token:', err);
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
        signInWithGoogle,
        signOut,
        getToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => useContext(AuthContext);
// Provide useUser() and useClerk() aliases for full drop-in compatibility across the app!
export const useUser = () => {
  const { user, isLoaded, isSignedIn } = useAuth();
  return { user, isLoaded, isSignedIn };
};
export const useClerk = () => {
  const { signOut } = useAuth();
  return { signOut };
};
