import React, { useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { 
  ShieldCheck, Car, Clock, Receipt, CheckCircle2, 
  ArrowLeft, Users, Star, PhoneCall 
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PhoneOtpAuthBox } from '../../components/common/PhoneOtpAuthBox';

export const CustomerLoginPage: React.FC = () => {
  const navigate = useNavigate();
  const { isSignedIn, isLoaded } = useAuth();

  useEffect(() => {
    if (isLoaded && isSignedIn) {
      navigate('/customer/profile', { replace: true });
    }
  }, [isLoaded, isSignedIn, navigate]);

  return (
    <div className="min-h-screen bg-slate-50 py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-md mx-auto">
        <button
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 mb-5 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Home
        </button>

        <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-soft">
          <div className="text-center mb-6">
            <div className="w-12 h-12 rounded-xl bg-brand-50 border border-brand-100 flex items-center justify-center mx-auto mb-3">
              <Car className="w-6 h-6 text-brand-600" />
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900">Customer Sign In</h1>
            <p className="text-xs text-slate-500 mt-1">
              Sign in with your mobile number &amp; SMS OTP to book drivers and manage your trips.
            </p>
          </div>

          <PhoneOtpAuthBox
            label="Send Login OTP"
            verifyLabel="Verify & Sign In"
            redirectUrl="/customer/profile"
          />

          <div className="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 font-semibold">
            <Link to="/find-drivers" className="hover:text-brand-600">
              Browse Drivers
            </Link>
            <span>•</span>
            <Link to="/driver/register" className="hover:text-slate-900 font-bold">
              Become a Driver Partner
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};
