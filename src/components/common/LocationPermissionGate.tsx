import React from 'react';
import { Capacitor } from '@capacitor/core';
import { MapPin, Navigation, Loader2, AlertTriangle, Settings } from 'lucide-react';
import { locationService } from '../../services/location';

export type LocationGateStatus = 'checking' | 'granted' | 'prompt' | 'denied' | 'gps_disabled' | 'unavailable';

interface LocationPermissionGateProps {
  status: LocationGateStatus;
  errorMessage: string | null;
  isRequesting: boolean;
  onRetry: () => void;
}

export const LocationPermissionGate: React.FC<LocationPermissionGateProps> = ({
  status,
  errorMessage,
  isRequesting,
  onRetry,
}) => {
  if (status === 'granted') return null;

  const isNative = Capacitor.isNativePlatform();
  const isDenied = status === 'denied';
  const isGpsOff = status === 'gps_disabled';

  return (
    <div
      className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="location-gate-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 sm:p-7 space-y-5 text-center">
        <div
          className={`w-14 h-14 rounded-2xl flex items-center justify-center mx-auto ${
            isDenied || isGpsOff
              ? 'bg-amber-50 text-amber-700 border border-amber-200'
              : 'bg-brand-50 text-brand-600 border border-brand-200'
          }`}
        >
          {isRequesting || status === 'checking' ? (
            <Loader2 className="w-7 h-7 animate-spin" />
          ) : isDenied || isGpsOff ? (
            <AlertTriangle className="w-7 h-7" />
          ) : (
            <MapPin className="w-7 h-7" />
          )}
        </div>

        <div className="space-y-2">
          <span className="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-brand-50 text-brand-700 border border-brand-200">
            Location Access Mandatory
          </span>
          <h2 id="location-gate-title" className="text-xl font-black text-slate-900">
            {status === 'checking' || isRequesting
              ? 'Detecting Your Present Location...'
              : isGpsOff
              ? 'Turn On Device GPS / Location'
              : isDenied
              ? 'Location Permission Required'
              : 'Allow Location to Continue'}
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            LocalDrivers requires your live GPS location to load your present area, show available nearby drivers, and set accurate pickup coordinates.
          </p>
        </div>

        {errorMessage && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-left text-xs text-amber-900 font-semibold leading-relaxed">
            {errorMessage}
          </div>
        )}

        {(isDenied || isGpsOff) && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-left text-[11px] text-slate-700 space-y-1.5">
            <div className="font-extrabold text-slate-900">How to enable location access:</div>
            {isNative ? (
              <p>
                {isGpsOff
                  ? 'Turn ON Location / GPS in Android Quick Settings or Location Settings, then tap Retry below.'
                  : 'Open App Settings → Permissions → Location → Select "Allow only while using the app", then tap Retry.'}
              </p>
            ) : (
              <p>
                Click the lock or location icon in your browser address bar, set Location to <strong>Allow</strong>, then tap Retry below.
              </p>
            )}
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            onClick={onRetry}
            disabled={isRequesting}
            className="w-full py-3.5 px-4 bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white font-extrabold text-xs rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            {isRequesting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Loading Present Location...</span>
              </>
            ) : (
              <>
                <Navigation className="w-4 h-4" />
                <span>
                  {isDenied || isGpsOff || status === 'unavailable'
                    ? 'Retry & Load Present Location'
                    : 'Allow Location & Continue'}
                </span>
              </>
            )}
          </button>

          {isNative && isGpsOff && (
            <button
              type="button"
              onClick={() => locationService.openNativeLocationSettingsAsync()}
              className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs rounded-xl transition-colors flex items-center justify-center gap-2"
            >
              <Settings className="w-4 h-4" />
              <span>Open Android Location Settings</span>
            </button>
          )}

          {isNative && isDenied && (
            <button
              type="button"
              onClick={() => locationService.openNativeAppSettingsAsync()}
              className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs rounded-xl transition-colors flex items-center justify-center gap-2"
            >
              <Settings className="w-4 h-4" />
              <span>Open App Permission Settings</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
