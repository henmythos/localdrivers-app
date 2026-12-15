import React, { useState } from 'react';
import { MapPin, Navigation, ExternalLink, Copy, Check, Compass } from 'lucide-react';
import { TripStop } from '../../types';
import { buildGoogleMapsLocationUrl, buildGoogleMapsDirectionsUrl } from '../../services/location';

interface RouteMapProps {
  pickupCoords?: { latitude: number; longitude: number };
  destinationCoords?: { latitude: number; longitude: number };
  pickupAddress?: string;
  destinationAddress?: string;
  pickupMapUrl?: string;
  intermediateStops?: TripStop[];
  outboundPolyline?: [number, number][];
  returnPolyline?: [number, number][];
  isReturnTrip?: boolean;
  actualStartCoords?: { latitude: number; longitude: number };
  actualEndCoords?: { latitude: number; longitude: number };
  interactive?: boolean;
  activePinSelection?: string;
  onLocationSelect?: (type: string, coords: { latitude: number; longitude: number }) => void;
  height?: string;
}

export const RouteMap: React.FC<RouteMapProps> = ({
  pickupCoords,
  destinationCoords,
  pickupAddress,
  destinationAddress,
  pickupMapUrl,
  intermediateStops = [],
  isReturnTrip = false,
  actualStartCoords,
  actualEndCoords,
}) => {
  const [copied, setCopied] = useState(false);

  const resolvedPickupUrl =
    pickupMapUrl ||
    buildGoogleMapsLocationUrl(pickupCoords?.latitude, pickupCoords?.longitude, pickupAddress);

  const pickupNavigationUrl = buildGoogleMapsDirectionsUrl(
    pickupCoords?.latitude,
    pickupCoords?.longitude,
    pickupAddress
  );

  const validStops = intermediateStops.filter(
    s => (s.latitude && s.longitude) || (s.address && s.address.trim().length > 0)
  );

  const fullRouteUrl = buildGoogleMapsDirectionsUrl(
    destinationCoords?.latitude,
    destinationCoords?.longitude,
    destinationAddress,
    pickupCoords?.latitude,
    pickupCoords?.longitude,
    validStops
  );

  const handleCopyPickupLink = async () => {
    try {
      await navigator.clipboard.writeText(resolvedPickupUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-50 via-white to-sky-50/40 p-4 space-y-3 shadow-inner">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200/80">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <MapPin className="w-4 h-4" />
          </div>
          <div>
            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700 block">
              Google Maps Integration
            </span>
            <h4 className="text-xs font-black text-slate-900">
              Pickup Pin &amp; Trip Directions
            </h4>
          </div>
        </div>

        <a
          href={fullRouteUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-extrabold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors self-start sm:self-auto"
        >
          <Navigation className="w-3.5 h-3.5 text-sky-400" />
          <span>Full Route in Google Maps</span>
          <ExternalLink className="w-3 h-3 opacity-80" />
        </a>
      </div>

      {/* Captured Pickup Link Box */}
      <div className="bg-white rounded-xl border border-emerald-200 p-3 space-y-2 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-emerald-100 shrink-0" />
            <span className="text-[11px] font-extrabold text-emerald-900 truncate">
              {pickupAddress || 'Customer Pickup Location'}
            </span>
          </div>
          {pickupCoords && pickupCoords.latitude !== 0 && (
            <span className="text-[10px] font-mono text-slate-500 shrink-0">
              {pickupCoords.latitude.toFixed(5)}, {pickupCoords.longitude.toFixed(5)}
            </span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[10px] font-mono text-slate-600 truncate">
            {resolvedPickupUrl}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyPickupLink}
              className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold inline-flex items-center gap-1 transition-colors"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? 'Copied' : 'Copy Link'}</span>
            </button>
            <a
              href={pickupNavigationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold inline-flex items-center gap-1 shadow-xs transition-colors"
            >
              <ExternalLink className="w-3 h-3" />
              <span>Open Pickup Pin</span>
            </a>
          </div>
        </div>
      </div>

      {/* Intermediate Stops & Drop */}
      <div className="space-y-1.5 text-xs">
        {validStops.map((stop, idx) => (
          <div
            key={stop.id || idx}
            className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-50/70 border border-amber-200/80"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
              <span className="text-[11px] font-bold text-amber-950 truncate">
                Stop {idx + 1}: {stop.address}
              </span>
            </div>
            <a
              href={buildGoogleMapsLocationUrl(stop.latitude, stop.longitude, stop.address)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[10px] font-bold text-amber-800 hover:underline shrink-0 inline-flex items-center gap-0.5"
            >
              Map <ExternalLink className="w-2.5 h-2.5" />
            </a>
          </div>
        ))}

        {(destinationAddress || (destinationCoords && destinationCoords.latitude !== 0)) && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-slate-200">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-red-500 ring-2 ring-red-100 shrink-0" />
              <span className="text-[11px] font-bold text-slate-800 truncate">
                Drop: {destinationAddress || 'Destination'} {isReturnTrip ? '(Round Trip)' : ''}
              </span>
            </div>
            <a
              href={buildGoogleMapsLocationUrl(
                destinationCoords?.latitude,
                destinationCoords?.longitude,
                destinationAddress
              )}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[10px] font-bold text-brand-700 hover:underline shrink-0 inline-flex items-center gap-0.5"
            >
              Google Maps <ExternalLink className="w-2.5 h-2.5" />
            </a>
          </div>
        )}
      </div>

      {/* Actual Recorded Start/End GPS Events */}
      {(actualStartCoords?.latitude || actualEndCoords?.latitude) && (
        <div className="flex flex-wrap gap-2 pt-1">
          {actualStartCoords?.latitude ? (
            <a
              href={buildGoogleMapsLocationUrl(actualStartCoords.latitude, actualStartCoords.longitude)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 text-[10px] font-bold hover:bg-blue-100"
            >
              <Compass className="w-3 h-3" />
              <span>Actual Start GPS ↗</span>
            </a>
          ) : null}
          {actualEndCoords?.latitude ? (
            <a
              href={buildGoogleMapsLocationUrl(actualEndCoords.latitude, actualEndCoords.longitude)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-bold hover:bg-indigo-100"
            >
              <Compass className="w-3 h-3" />
              <span>Actual End GPS ↗</span>
            </a>
          ) : null}
        </div>
      )}
    </div>
  );
};
