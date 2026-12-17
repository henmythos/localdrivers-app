import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signOut as fbSignOut,
  onAuthStateChanged,
  ConfirmationResult,
  User as FirebaseUser,
} from 'firebase/auth';

const hasMetaEnv = typeof import.meta !== 'undefined' && Boolean((import.meta as any).env);

const firebaseConfig = {
  apiKey: (hasMetaEnv && import.meta.env.VITE_FIREBASE_API_KEY) || "AIzaSyDQL8viVWEqOWQ3P1eVl48v2B9KwtEQIZM",
  authDomain: (hasMetaEnv && import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) || "localdrivers26.firebaseapp.com",
  projectId: (hasMetaEnv && import.meta.env.VITE_FIREBASE_PROJECT_ID) || "localdrivers26",
  storageBucket: (hasMetaEnv && import.meta.env.VITE_FIREBASE_STORAGE_BUCKET) || "localdrivers26.firebasestorage.app",
  messagingSenderId: (hasMetaEnv && import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID) || "1051897287119",
  appId: (hasMetaEnv && import.meta.env.VITE_FIREBASE_APP_ID) || "1:1051897287119:android:0b6d1f108d5fe1756d82ba",
};

export const firebaseApp = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

function resolveFirebaseAuth() {
  try {
    return initializeAuth(firebaseApp, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    });
  } catch {
    return getAuth(firebaseApp);
  }
}

export const auth = resolveFirebaseAuth();

export {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  fbSignOut,
  onAuthStateChanged,
};
export type { ConfirmationResult, FirebaseUser };
