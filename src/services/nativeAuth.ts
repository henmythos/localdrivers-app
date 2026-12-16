import { Capacitor, registerPlugin, PluginListenerHandle } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

export interface NativePhoneSendOtpResult {
  status: 'code_sent' | 'auto_verified';
  verificationId?: string;
  uid?: string;
  phoneNumber?: string | null;
  idToken?: string;
}

export interface NativePhoneVerifyOtpResult {
  status: 'verified' | 'auto_verified';
  uid: string;
  phoneNumber?: string | null;
  idToken: string;
}

export interface NativePhoneSessionResult {
  signedIn: boolean;
  uid?: string;
  phoneNumber?: string | null;
  idToken?: string;
}

interface NativePhoneAuthPluginInterface {
  sendOtp(options: { phoneNumber: string; resend?: boolean }): Promise<NativePhoneSendOtpResult>;
  verifyOtp(options: { verificationId?: string; code: string }): Promise<NativePhoneVerifyOtpResult>;
  getCurrentSession(options?: { forceRefresh?: boolean }): Promise<NativePhoneSessionResult>;
  signOut(): Promise<{ success: boolean }>;
  addListener(
    eventName: 'autoVerified',
    listenerFunc: (data: NativePhoneVerifyOtpResult) => void
  ): Promise<PluginListenerHandle>;
}

const NativePhoneAuth = registerPlugin<NativePhoneAuthPluginInterface>('NativePhoneAuth');

export const nativeAuth = {
  isNative(): boolean {
    return Capacitor.isNativePlatform();
  },

  async sendPhoneOtp(phoneNumber: string, resend = false): Promise<NativePhoneSendOtpResult> {
    return NativePhoneAuth.sendOtp({ phoneNumber, resend });
  },

  async verifyPhoneOtp(code: string, verificationId?: string): Promise<NativePhoneVerifyOtpResult> {
    return NativePhoneAuth.verifyOtp({ verificationId, code });
  },

  async getCurrentPhoneSession(forceRefresh = false): Promise<NativePhoneSessionResult> {
    if (!Capacitor.isNativePlatform()) {
      return { signedIn: false };
    }
    try {
      return await NativePhoneAuth.getCurrentSession({ forceRefresh });
    } catch {
      return { signedIn: false };
    }
  },

  async signOutPhone(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      await NativePhoneAuth.signOut();
    } catch (err) {
      console.warn('[NativePhoneAuth] Sign-out notice:', err);
    }
  },

  addAutoVerifiedListener(onAutoVerified: (data: NativePhoneVerifyOtpResult) => void): () => void {
    if (!Capacitor.isNativePlatform()) {
      return () => {};
    }
    const sub = NativePhoneAuth.addListener('autoVerified', onAutoVerified);
    return () => {
      sub.then((handle) => handle.remove()).catch(() => {});
    };
  },

  // Setup app URL listener for deep-link notifications / Android App Links
  initDeepLinkListener(onRedirect?: (url: string) => void): () => void {
    if (!Capacitor.isNativePlatform()) {
      return () => { };
    }

    const sub = CapApp.addListener('appUrlOpen', async (data) => {
      if (data.url && onRedirect) {
        onRedirect(data.url);
      }
    });

    return () => {
      sub.then((handle) => handle.remove()).catch(() => { });
    };
  },
};
