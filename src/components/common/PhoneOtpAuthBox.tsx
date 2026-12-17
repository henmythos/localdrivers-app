import React, { useState, useEffect, useId, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Phone, Lock, ArrowRight, RotateCcw, CheckCircle2, Edit2 } from 'lucide-react';
import { useAuth, AuthUser } from '../../context/AuthContext';

const COUNTRY_CODES = [
  { code: '+91', label: 'India (+91)', minLen: 10, maxLen: 10 },
  { code: '+971', label: 'UAE (+971)', minLen: 9, maxLen: 9 },
  { code: '+1', label: 'USA/CA (+1)', minLen: 10, maxLen: 10 },
  { code: '+44', label: 'UK (+44)', minLen: 10, maxLen: 10 },
  { code: '+65', label: 'Singapore (+65)', minLen: 8, maxLen: 8 },
  { code: '+61', label: 'Australia (+61)', minLen: 9, maxLen: 9 },
  { code: '+966', label: 'Saudi Arabia (+966)', minLen: 9, maxLen: 9 },
];

interface PhoneOtpAuthBoxProps {
  label?: string;
  verifyLabel?: string;
  redirectUrl?: string;
  defaultPhone?: string;
  className?: string;
  onSuccess?: (user: AuthUser, idToken?: string | null) => void | Promise<void>;
}

export const PhoneOtpAuthBox: React.FC<PhoneOtpAuthBoxProps> = ({
  label = 'Send OTP via SMS',
  verifyLabel = 'Verify OTP & Continue',
  redirectUrl,
  defaultPhone = '',
  className = '',
  onSuccess,
}) => {
  const { user, isSignedIn, sendPhoneOtp, verifyPhoneOtp, getToken } = useAuth();
  const navigate = useNavigate();
  const awaitingAutoCompleteRef = useRef(false);
  const completedRef = useRef(false);
  const reactId = useId().replace(/:/g, '');
  const recaptchaContainerId = `recaptcha-phone-${reactId}`;

  const [countryCode, setCountryCode] = useState('+91');
  const [phoneInput, setPhoneInput] = useState(() => {
    const clean = defaultPhone.replace(/\D/g, '');
    return clean.length >= 10 ? clean.slice(-10) : clean;
  });
  const [otpInput, setOtpInput] = useState('');
  const [step, setStep] = useState<'phone' | 'otp'>('phone');
  const [verificationId, setVerificationId] = useState<string | undefined>(undefined);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [isSending, setIsSending] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const activeCountry = COUNTRY_CODES.find((c) => c.code === countryCode) || COUNTRY_CODES[0];
  const cleanDigits = phoneInput.replace(/\D/g, '');
  const fullE164 = `${countryCode}${cleanDigits}`;

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const t = setTimeout(() => setResendSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendSeconds]);

  useEffect(() => {
    if (
      step === 'otp' &&
      awaitingAutoCompleteRef.current &&
      isSignedIn &&
      user &&
      user.phoneDigits10 === cleanDigits.slice(-10) &&
      !completedRef.current
    ) {
      completedRef.current = true;
      setInfoMsg('Mobile number verified automatically!');
      handleCompleteAuth(user).catch(() => {
        completedRef.current = false;
      });
    }
  }, [step, isSignedIn, user, cleanDigits]);

  const handleCompleteAuth = async (loggedUser: AuthUser, explicitToken?: string | null) => {
    completedRef.current = true;
    awaitingAutoCompleteRef.current = false;
    const token = explicitToken || (await getToken());
    if (onSuccess) {
      await onSuccess(loggedUser, token);
    } else if (redirectUrl && redirectUrl !== window.location.pathname) {
      navigate(redirectUrl, { replace: window.location.pathname === '/customer/login' });
    }
  };

  const handleSendOtp = async (e?: React.FormEvent, isResend = false) => {
    if (e) e.preventDefault();
    if (isSending) return;
    setError(null);
    setInfoMsg(null);

    if (cleanDigits.length < activeCountry.minLen || cleanDigits.length > activeCountry.maxLen) {
      setError(`Enter a valid ${activeCountry.minLen}-digit mobile number for ${activeCountry.label}.`);
      return;
    }

    setIsSending(true);
    completedRef.current = false;
    awaitingAutoCompleteRef.current = true;
    try {
      const res = await sendPhoneOtp(fullE164, recaptchaContainerId, isResend);
      if (res.autoVerified && res.user) {
        setInfoMsg('Mobile number verified automatically!');
        await handleCompleteAuth(res.user, res.idToken);
        return;
      }
      setVerificationId(res.verificationId);
      setStep('otp');
      setResendSeconds(30);
      setInfoMsg(`6-digit OTP sent via SMS to ${countryCode} ${cleanDigits}.`);
    } catch (err: any) {
      awaitingAutoCompleteRef.current = false;
      setError(err?.message || 'Could not send OTP. Please check your mobile number and try again.');
    } finally {
      setIsSending(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isVerifying) return;
    setError(null);

    const cleanOtp = otpInput.replace(/\D/g, '').trim();
    if (cleanOtp.length !== 6) {
      setError('Please enter the 6-digit OTP code from your SMS.');
      return;
    }

    setIsVerifying(true);
    try {
      const { user: verifiedUser, idToken } = await verifyPhoneOtp(cleanOtp, verificationId);
      await handleCompleteAuth(verifiedUser, idToken);
    } catch (err: any) {
      setError(err?.message || 'OTP verification failed. Please double-check the code.');
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div className="w-full space-y-3">
      {/* Firebase Web reCAPTCHA Invisible Mount Point */}
      <div id={recaptchaContainerId} />

      {step === 'phone' ? (
        <form onSubmit={(e) => handleSendOtp(e, false)} className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Mobile Number *
            </label>
            <div className="flex gap-2">
              <select
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                aria-label="Country dialing code"
                className="px-2.5 py-3 rounded-xl border border-slate-300 bg-slate-50 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-brand-500 shrink-0"
              >
                {COUNTRY_CODES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
              <div className="relative flex-1 min-w-0">
                <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
                <input
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  maxLength={activeCountry.maxLen}
                  required
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value.replace(/\D/g, ''))}
                  placeholder={countryCode === '+91' ? '9876543210' : 'Mobile number'}
                  className="w-full pl-9 pr-3 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-brand-500 text-sm font-mono font-bold text-slate-900"
                />
              </div>
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-[11px] font-bold text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isSending || cleanDigits.length < activeCountry.minLen}
            className={
              className ||
              'w-full py-3.5 bg-brand-600 hover:bg-brand-700 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60'
            }
          >
            {isSending ? (
              <>
                <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
                <span>Sending OTP...</span>
              </>
            ) : (
              <>
                <span>{label}</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </>
            )}
          </button>
        </form>
      ) : (
        <form onSubmit={handleVerifyOtp} className="space-y-3 animate-in fade-in">
          <div className="flex items-center justify-between px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs">
            <span className="font-bold text-slate-700">
              SMS OTP to <strong className="font-mono text-slate-900">{countryCode} {cleanDigits}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                awaitingAutoCompleteRef.current = false;
                completedRef.current = false;
                setStep('phone');
                setOtpInput('');
                setVerificationId(undefined);
                setError(null);
                setInfoMsg(null);
              }}
              className="text-brand-600 hover:text-brand-800 font-bold flex items-center gap-1 text-[11px] cursor-pointer"
            >
              <Edit2 className="w-3 h-3" />
              Change
            </button>
          </div>

          {infoMsg && (
            <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-[11px] font-bold text-emerald-800 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{infoMsg}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Enter 6-Digit OTP *
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-brand-500 text-base font-mono font-black tracking-[0.3em] text-slate-900"
              />
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-[11px] font-bold text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isVerifying || otpInput.replace(/\D/g, '').length < 6}
            className={
              className ||
              'w-full py-3.5 bg-brand-600 hover:bg-brand-700 text-white font-extrabold rounded-2xl text-xs flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer disabled:opacity-60'
            }
          >
            {isVerifying ? (
              <>
                <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
                <span>Verifying OTP...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{verifyLabel}</span>
              </>
            )}
          </button>

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-slate-500">
              {resendSeconds > 0 ? `Resend available in ${resendSeconds}s` : "Didn't receive SMS?"}
            </span>
            <button
              type="button"
              disabled={resendSeconds > 0 || isSending}
              onClick={() => handleSendOtp(undefined, true)}
              className="text-xs font-extrabold text-brand-600 hover:text-brand-800 disabled:text-slate-400 flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{isSending ? 'Resending...' : 'Resend OTP'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
