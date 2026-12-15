import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ShieldAlert, Lock, User, ArrowRight, Loader2, CheckCircle2, LogOut, Smartphone } from 'lucide-react';
import { authService } from '../../services/auth';
import { useAuth } from '../../context/AuthContext';
import { PhoneOtpAuthBox } from '../../components/common/PhoneOtpAuthBox';

export const AdminLoginPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, isLoaded: isUserLoaded, isSignedIn, getToken, signOut } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const verifiedPhone10 = (user?.phoneDigits10 || user?.phoneNumber || '').replace(/\D/g, '').slice(-10);

  useEffect(() => {
    if (authService.getAuthState().isAdminAuthenticated) {
      navigate('/admin/dashboard');
    }
  }, [navigate]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setError('');

    if (!isSignedIn || !verifiedPhone10) {
      setError('Step 1 Required: Verify the authorized Admin Mobile Number via SMS OTP first.');
      return;
    }

    if (!username.trim() || !password.trim()) {
      setError('Step 2 Required: Enter Admin User ID and Password.');
      return;
    }

    setIsLoading(true);
    try {
      const token = await getToken();
      if (!token) {
        setError('Could not retrieve Firebase Mobile OTP session token. Please verify OTP again.');
        setIsLoading(false);
        return;
      }

      const res = await authService.loginAdmin(username, password, token);
      if (res.success) {
        navigate('/admin/dashboard');
      } else {
        setError(res.error || 'Invalid administrator credentials or unauthorized mobile number.');
      }
    } catch (err: any) {
      setError(err?.message || 'Administrator authentication failed. Please retry.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-[85vh] flex items-center justify-center px-4 py-12 bg-slate-50">
      <div className="bg-white rounded-3xl p-8 max-w-md w-full border border-slate-200/80 shadow-2xl space-y-6">
        <div className="text-center">
          <div className="w-14 h-14 bg-purple-100 rounded-2xl flex items-center justify-center text-purple-700 mx-auto mb-4 shadow-sm border border-purple-200">
            <ShieldAlert className="w-8 h-8 stroke-[2.2]" />
          </div>
          <h1 className="text-2xl font-black text-slate-900">Admin Console Login</h1>
          <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
            2-Factor Protected Access: Verify your authorized <strong>Admin Mobile OTP</strong> and enter Admin credentials.
          </p>
        </div>

        {error && (
          <div className="p-3 bg-red-50 text-red-700 text-xs font-bold rounded-xl border border-red-200">
            {error}
          </div>
        )}

        {/* Step 1: Authorized Admin Mobile OTP */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">
              Step 1 · Authorized Mobile OTP
            </span>
            {isSignedIn && verifiedPhone10 && (
              <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                <CheckCircle2 className="w-3 h-3" />
                Verified
              </span>
            )}
          </div>

          {!isUserLoaded ? (
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-purple-600" />
              <span>Checking mobile OTP session...</span>
            </div>
          ) : isSignedIn && verifiedPhone10 ? (
            <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Smartphone className="w-4 h-4 text-emerald-700 shrink-0" />
                <div className="min-w-0">
                  <span className="text-[10px] font-bold text-emerald-700 uppercase block">Verified Mobile</span>
                  <span className="text-xs font-mono font-extrabold text-slate-900 block truncate">
                    +91 {verifiedPhone10}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => signOut()}
                className="text-[11px] font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 px-2.5 py-1.5 rounded-lg flex items-center gap-1 shrink-0"
              >
                <LogOut className="w-3 h-3" />
                Switch
              </button>
            </div>
          ) : (
            <PhoneOtpAuthBox
              label="Send Admin OTP"
              verifyLabel="Verify Mobile OTP"
              onSuccess={() => setError('')}
            />
          )}
        </div>

        {/* Step 2: Admin Credentials Form */}
        <form onSubmit={handleAdminLogin} className="space-y-4 pt-3 border-t border-slate-100">
          <div className="text-[11px] font-black uppercase tracking-wider text-slate-500">
            Step 2 · Administrator Credentials
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Admin User ID *
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter Admin User ID"
                className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-purple-500 text-xs font-medium"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Admin Password *
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter Admin Password"
                className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-purple-500 text-xs font-medium"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading || !isSignedIn || !verifiedPhone10}
            className="w-full py-3.5 bg-purple-700 hover:bg-purple-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-extrabold text-xs rounded-xl shadow-md transition-colors flex items-center justify-center gap-2"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Verifying 2FA Admin Session...
              </>
            ) : (
              <>
                Sign In to Admin Console
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>

        <div className="text-center pt-2 border-t border-slate-100">
          <Link to="/" className="text-xs font-bold text-slate-500 hover:text-slate-800">
            ← Return to Customer Portal
          </Link>
        </div>
      </div>
    </div>
  );
};

export default AdminLoginPage;
