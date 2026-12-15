import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Car, Phone, ArrowRight, ShieldCheck, UserPlus, Loader2, MessageSquare, CheckCircle2, AlertTriangle, LogOut, Clock } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PhoneOtpAuthBox } from '../../components/common/PhoneOtpAuthBox';
import { authService } from '../../services/auth';

export const DriverLoginPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, isLoaded: isAuthLoaded, isSignedIn, getToken, signOut } = useAuth();

  const verifiedPhone10 = (user?.phoneDigits10 || user?.phoneNumber || '').replace(/\D/g, '').slice(-10);

  const [isCheckingPhone, setIsCheckingPhone] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState<{
    type: 'pending' | 'rejected' | 'not_registered' | 'error';
    text: string;
    driverCode?: string;
    phone?: string;
  } | null>(null);

  // Automatically authenticate or check onboarding status when signed in via Mobile OTP
  useEffect(() => {
    if (!isAuthLoaded) return;

    if (!isSignedIn || !user) {
      setIsCheckingPhone(false);
      return;
    }

    let isMounted = true;
    (async () => {
      setIsCheckingPhone(true);
      setError('');
      setStatusMessage(null);
      try {
        const token = await getToken();
        if (!token) return;
        if (!isMounted) return;

        const res = await authService.loginDriverWithFirebase(token);
        if (!isMounted) return;

        if (res.success && res.driver) {
          navigate('/driver/dashboard');
        } else if (res.status === 'NotRegistered') {
          setStatusMessage({
            type: 'not_registered',
            text: res.error || 'No driver onboarding profile found for this mobile number yet.',
          });
        } else if (res.status === 'Pending') {
          setStatusMessage({
            type: 'pending',
            text: res.error || 'Your driver application is currently under review by Admin. Once approved, you can access the Driver Dashboard.',
            driverCode: res.driverCode,
            phone: res.phone,
          });
        } else if (res.status === 'Rejected') {
          setStatusMessage({
            type: 'rejected',
            text: res.error || 'Your driver application was not approved. Please update your documents and re-submit.',
            driverCode: res.driverCode,
          });
        } else {
          setStatusMessage({
            type: 'error',
            text: res.error || 'Unable to verify your driver profile. Please retry.',
          });
        }
      } catch (err: any) {
        if (isMounted) {
          setStatusMessage({
            type: 'error',
            text: err.message || 'Mobile OTP driver authentication failed. Please retry.',
          });
        }
      } finally {
        if (isMounted) setIsCheckingPhone(false);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, [isAuthLoaded, isSignedIn, user, getToken, navigate]);

  return (
    <div className="min-h-[85vh] flex items-center justify-center px-4 py-12">
      <div className="bg-white rounded-3xl p-6 sm:p-8 max-w-md w-full border border-slate-200/80 shadow-2xl space-y-6">

        {/* Header Branding */}
        <div className="text-center">
          <div className="w-14 h-14 bg-gradient-to-tr from-brand-700 to-brand-500 rounded-2xl flex items-center justify-center text-white mx-auto mb-3 shadow-lg shadow-brand-500/30">
            <Car className="w-8 h-8 stroke-[2.2]" />
          </div>
          <h1 className="text-2xl font-black text-slate-900">Driver Partner Login</h1>
          <p className="text-xs text-slate-500 mt-1">
            Sign in with the <strong>mobile number &amp; SMS OTP</strong> you used for driver onboarding.
          </p>
        </div>

        {/* Status: Checking Mobile OTP Session */}
        {isCheckingPhone && (
          <div className="p-4 bg-brand-50 border border-brand-200 rounded-2xl text-center space-y-2">
            <Loader2 className="w-6 h-6 text-brand-600 animate-spin mx-auto" />
            <p className="text-xs font-bold text-brand-900">
              Checking driver profile for +91 {verifiedPhone10}...
            </p>
          </div>
        )}

        {/* Status: Verified Mobile, but Onboarding NOT completed yet */}
        {statusMessage && statusMessage.type === 'not_registered' && (
          <div className="p-4 bg-brand-50 border border-brand-200 rounded-2xl space-y-3 animate-in fade-in">
            <div className="flex items-start gap-2.5 text-xs text-brand-900">
              <CheckCircle2 className="w-5 h-5 text-brand-600 shrink-0 mt-0.5" />
              <div>
                <strong className="block font-black text-brand-950">Mobile Number Verified</strong>
                <span className="text-brand-800 block mt-0.5">
                  Verified mobile <strong className="font-mono">+91 {verifiedPhone10}</strong>. Please complete your Driver Onboarding &amp; KYC documents to submit for Admin approval.
                </span>
              </div>
            </div>
            <Link
              to="/driver/register"
              className="w-full py-3 bg-brand-600 hover:bg-brand-700 text-white font-extrabold text-xs rounded-xl shadow-md transition-colors flex items-center justify-center gap-2"
            >
              Start Driver Onboarding
              <ArrowRight className="w-4 h-4" />
            </Link>
            <button
              type="button"
              onClick={() => signOut()}
              className="w-full py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-bold text-xs rounded-xl transition-colors flex items-center justify-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Switch Mobile Number
            </button>
          </div>
        )}

        {/* Status: Pending Admin Approval */}
        {statusMessage && statusMessage.type === 'pending' && (
          <div className="p-4 bg-amber-50 text-amber-900 text-xs font-semibold rounded-2xl border border-amber-300 space-y-3 animate-in fade-in">
            <div className="flex items-start gap-3">
              <Clock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <strong className="block text-amber-950 font-black mb-0.5">Pending Admin Approval</strong>
                <span>{statusMessage.text}</span>
                {statusMessage.driverCode && (
                  <div className="mt-1.5 inline-block font-mono text-[11px] bg-white px-2 py-0.5 rounded border border-amber-200 text-amber-900">
                    Code: {statusMessage.driverCode}
                  </div>
                )}
              </div>
            </div>

            <div className="pt-2 border-t border-amber-200/60 space-y-2">
              <a
                href={`https://wa.me/918500274288?text=Hello%20Localdrivers%20Admin,%20please%20approve%20my%20driver%20application.%20${verifiedPhone10 ? `Verified:%20${encodeURIComponent(verifiedPhone10)}%20` : ''}${statusMessage.phone ? `Mobile:%20${encodeURIComponent(statusMessage.phone)}%20` : ''}${statusMessage.driverCode ? `(Code:%20${encodeURIComponent(statusMessage.driverCode)})` : ''}.`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2"
              >
                <MessageSquare className="w-4 h-4 text-emerald-200" />
                Request Fast-Track Approval via WhatsApp
              </a>

              <a
                href="tel:+918500274288"
                className="w-full py-2 bg-white hover:bg-amber-100/60 border border-amber-300 text-amber-950 font-bold text-xs rounded-xl transition-colors flex items-center justify-center gap-1.5"
              >
                <Phone className="w-3.5 h-3.5 text-amber-700" />
                Call Support: +91 85002 74288
              </a>

              {isSignedIn && (
                <button
                  type="button"
                  onClick={() => signOut()}
                  className="w-full py-2 bg-white/80 hover:bg-white border border-amber-200 text-slate-700 font-bold text-xs rounded-xl transition-colors flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Switch Mobile Number
                </button>
              )}
            </div>
          </div>
        )}

        {/* Status: Rejected */}
        {statusMessage && statusMessage.type === 'rejected' && (
          <div className="p-4 bg-red-50 text-red-900 text-xs font-semibold rounded-2xl border border-red-200 space-y-3 animate-in fade-in">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <strong className="block font-black text-red-950">Application Needs Revision</strong>
                <span className="text-red-800">{statusMessage.text}</span>
              </div>
            </div>
            <Link
              to="/driver/register"
              className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs rounded-xl transition-colors flex items-center justify-center gap-2"
            >
              Update Documents & Re-submit
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        )}

        {statusMessage && statusMessage.type === 'error' && (
          <div className="p-3.5 bg-red-50 text-red-700 text-xs font-bold rounded-xl border border-red-200 animate-in fade-in space-y-2">
            <p>{statusMessage.text}</p>
            {isSignedIn && (
              <button
                type="button"
                onClick={() => signOut()}
                className="w-full py-2 bg-white hover:bg-slate-50 border border-red-200 text-slate-700 font-bold text-xs rounded-xl transition-colors flex items-center justify-center gap-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                Switch Mobile Number
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="p-3.5 bg-red-50 text-red-700 text-xs font-bold rounded-xl border border-red-200">
            {error}
          </div>
        )}

        {/* Primary Mobile OTP Sign-In CTA */}
        {!isSignedIn && (
          <div className="space-y-3">
            <PhoneOtpAuthBox
              label="Send Driver Login OTP"
              verifyLabel="Verify Mobile & Sign In"
            />

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600 flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-brand-600 shrink-0 mt-0.5" />
              <span>
                Driver partners verify their mobile number with SMS OTP first, complete onboarding &amp; KYC, and log in here once Admin approves their profile.
              </span>
            </div>
          </div>
        )}

        {/* Register CTA */}
        <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl text-center space-y-2">
          <p className="text-xs text-slate-600 font-medium">New to Localdrivers Hyderabad?</p>
          <Link
            to="/driver/register"
            className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 shadow-sm"
          >
            <UserPlus className="w-4 h-4 text-brand-400" />
            Verify Mobile OTP &amp; Start Onboarding
          </Link>
        </div>

        <div className="text-center pt-2 border-t border-slate-100">
          <Link to="/" className="text-xs font-bold text-slate-500 hover:text-slate-800">
            ← Return to Customer Portal
          </Link>
        </div>

      </div>
    </div>
  );
};

export default DriverLoginPage;
