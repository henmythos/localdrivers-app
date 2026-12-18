import { Capacitor, registerPlugin } from '@capacitor/core';
import { UserLocation } from '../types';
import { DEFAULT_HYDERABAD_LOCATION } from './database';

const LOCATION_STORAGE_KEY = 'localdrivers_user_location';
const LOCATION_PERMISSION_GRANTED_KEY = 'localdrivers_location_granted';

interface NativeLocationPluginInterface {
  checkStatus(): Promise<{ granted: boolean; servicesEnabled: boolean }>;
  requestAndGetLocation(): Promise<{
    granted: boolean;
    servicesEnabled?: boolean;
    status?: string;
    latitude?: number;
    longitude?: number;
    accuracy?: number;
    error?: string;
  }>;
  openLocationSettings(): Promise<void>;
  openAppSettings(): Promise<void>;
}

const NativeLocation = registerPlugin<NativeLocationPluginInterface>('NativeLocation');

export type DetectLocationResult =
  | { ok: true; location: UserLocation }
  | {
      ok: false;
      reason: 'denied' | 'gps_disabled' | 'unavailable' | 'unsupported';
      message: string;
    };

export const HYDERABAD_POPULAR_AREAS: { name: string; area: string; address: string; lat: number; lng: number }[] = [
  {
    name: 'Jubilee Hills',
    area: 'Jubilee Hills',
    address: 'Road No. 36, Jubilee Hills, Hyderabad',
    lat: 17.4319,
    lng: 78.4071,
  },
  {
    name: 'Banjara Hills',
    area: 'Banjara Hills',
    address: 'Road No. 12, Banjara Hills, Hyderabad',
    lat: 17.4156,
    lng: 78.4347,
  },
  {
    name: 'Gachibowli',
    area: 'Gachibowli',
    address: 'DLF Cyber City, Gachibowli, Hyderabad',
    lat: 17.4401,
    lng: 78.3489,
  },
  {
    name: 'Madhapur',
    area: 'Madhapur',
    address: 'Mindspace IT Park, Madhapur, Hyderabad',
    lat: 17.4483,
    lng: 78.3915,
  },
  {
    name: 'HITEC City',
    area: 'HITEC City',
    address: 'Cyber Towers, HITEC City, Hyderabad',
    lat: 17.4504,
    lng: 78.3808,
  },
  {
    name: 'Kondapur',
    area: 'Kondapur',
    address: 'Botanical Garden Road, Kondapur, Hyderabad',
    lat: 17.4622,
    lng: 78.3568,
  },
  {
    name: 'Begumpet',
    area: 'Begumpet',
    address: 'Old Airport Road, Begumpet, Hyderabad',
    lat: 17.4447,
    lng: 78.4664,
  },
  {
    name: 'Kukatpally (KPHB)',
    area: 'Kukatpally',
    address: 'KPHB Colony Phase 3, Kukatpally, Hyderabad',
    lat: 17.4948,
    lng: 78.3996,
  },
  {
    name: 'Secunderabad',
    area: 'Secunderabad',
    address: 'Paradise Circle, MG Road, Secunderabad',
    lat: 17.4399,
    lng: 78.4983,
  },
  {
    name: 'Ameerpet',
    area: 'Ameerpet',
    address: 'Metro Junction, Ameerpet, Hyderabad',
    lat: 17.4375,
    lng: 78.4482,
  },
  {
    name: 'Tolichowki',
    area: 'Tolichowki',
    address: 'Seven Tombs Road, Tolichowki, Hyderabad',
    lat: 17.3949,
    lng: 78.4372,
  },
  {
    name: 'Shamshabad (Airport)',
    area: 'Shamshabad',
    address: 'RGIA Airport Terminal, Shamshabad, Hyderabad',
    lat: 17.2403,
    lng: 78.4294,
  },
];

/**
 * Generates an official Google Maps pin/search URL from GPS coordinates or address text.
 */
export function buildGoogleMapsLocationUrl(
  lat?: number,
  lng?: number,
  fallbackAddress?: string
): string {
  if (typeof lat === 'number' && typeof lng === 'number' && lat !== 0 && lng !== 0 && !isNaN(lat) && !isNaN(lng)) {
    return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
  }
  const query = encodeURIComponent(fallbackAddress?.trim() || 'Hyderabad, Telangana');
  return `https://www.google.com/maps/search/?api=1&query=${query}`;
}

/**
 * Generates a one-tap Google Maps turn-by-turn driving navigation URL to a destination (e.g. customer pickup).
 */
export function buildGoogleMapsDirectionsUrl(
  destLat?: number,
  destLng?: number,
  destAddress?: string,
  originLat?: number,
  originLng?: number,
  waypoints?: Array<{ latitude: number; longitude: number; address?: string }>
): string {
  const dest =
    typeof destLat === 'number' && typeof destLng === 'number' && destLat !== 0 && destLng !== 0 && !isNaN(destLat) && !isNaN(destLng)
      ? `${destLat.toFixed(6)},${destLng.toFixed(6)}`
      : encodeURIComponent(destAddress?.trim() || 'Hyderabad, Telangana');

  const params = new URLSearchParams();
  params.set('api', '1');
  if (typeof originLat === 'number' && typeof originLng === 'number' && originLat !== 0 && originLng !== 0 && !isNaN(originLat) && !isNaN(originLng)) {
    params.set('origin', `${originLat.toFixed(6)},${originLng.toFixed(6)}`);
  }
  params.set('destination', dest);
  if (waypoints && waypoints.length > 0) {
    const valid = waypoints
      .map(w => (w.latitude && w.longitude ? `${w.latitude.toFixed(6)},${w.longitude.toFixed(6)}` : w.address))
      .filter(Boolean);
    if (valid.length > 0) {
      params.set('waypoints', valid.join('|'));
    }
  }
  params.set('travelmode', 'driving');
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Extracts coordinates if the user pastes a Google Maps URL or coordinate string.
 */
export function parseGoogleMapsUrlOrCoords(input: string): { latitude: number; longitude: number } | null {
  const clean = (input || '').trim();
  if (!clean) return null;

  // Match @lat,lng or q=lat,lng or query=lat,lng or !3dlat!4dlng or plain "lat, lng"
  const patterns = [
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
    /[?&](?:q|query|destination|ll)=(-?\d+\.\d+),(-?\d+\.\d+)/,
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
    /^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/,
  ];

  for (const regex of patterns) {
    const match = clean.match(regex);
    if (match) {
      const lat = parseFloat(match[1]);
      const lng = parseFloat(match[2]);
      if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        return { latitude: Number(lat.toFixed(6)), longitude: Number(lng.toFixed(6)) };
      }
    }
  }
  return null;
}

export const locationService = {
  // Get initial location from localStorage or fallback
  getStoredLocation(): UserLocation {
    try {
      const stored = localStorage.getItem(LOCATION_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && parsed.address && parsed.latitude && parsed.longitude) {
          return parsed;
        }
      }
    } catch (e) {
      console.warn('Failed to parse saved location from localStorage:', e);
    }
    return DEFAULT_HYDERABAD_LOCATION;
  },

  // Save location to localStorage
  saveLocation(loc: UserLocation): void {
    try {
      localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(loc));
    } catch (e) {
      console.warn('Failed to save location to localStorage:', e);
    }
  },

  // Resolve GPS latitude/longitude to closest Hyderabad locality & street-friendly label (zero OpenStreetMap calls)
  async reverseGeocode(lat: number, lng: number): Promise<UserLocation> {
    let nearestArea = HYDERABAD_POPULAR_AREAS[0];
    let minSqDist = Infinity;
    for (const item of HYDERABAD_POPULAR_AREAS) {
      const dLat = item.lat - lat;
      const dLng = item.lng - lng;
      const sqDist = dLat * dLat + dLng * dLng;
      if (sqDist < minSqDist) {
        minSqDist = sqDist;
        nearestArea = item;
      }
    }

    if (minSqDist <= 0.04) {
      return {
        latitude: lat,
        longitude: lng,
        address: `Near ${nearestArea.name}, Hyderabad (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
        area: nearestArea.area,
        city: 'Hyderabad',
        isFallback: false,
      };
    }

    return {
      latitude: lat,
      longitude: lng,
      address: `Present Location (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
      area: 'Current Area',
      city: 'Present Location',
      isFallback: false,
    };
  },

  wasLocationPermissionGrantedBefore(): boolean {
    try {
      return localStorage.getItem(LOCATION_PERMISSION_GRANTED_KEY) === '1';
    } catch {
      return false;
    }
  },

  markLocationPermissionGranted(): void {
    try {
      localStorage.setItem(LOCATION_PERMISSION_GRANTED_KEY, '1');
    } catch {}
  },

  async checkLocationPermissionAsync(): Promise<'granted' | 'prompt' | 'denied' | 'gps_disabled' | 'unsupported'> {
    if (typeof window === 'undefined') return 'unsupported';

    if (Capacitor.isNativePlatform()) {
      try {
        const res = await NativeLocation.checkStatus();
        if (!res.granted) return 'prompt';
        if (!res.servicesEnabled) return 'gps_disabled';
        return 'granted';
      } catch {
        // Fallback to browser check if plugin unavailable
      }
    }

    if (!('geolocation' in navigator)) return 'unsupported';

    if ('permissions' in navigator && typeof navigator.permissions?.query === 'function') {
      try {
        const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
        if (status.state === 'granted') return 'granted';
        if (status.state === 'denied') return 'denied';
        return 'prompt';
      } catch {}
    }

    return 'prompt';
  },

  async detectPresentLocationAsync(): Promise<DetectLocationResult> {
    if (typeof window === 'undefined') {
      return {
        ok: false,
        reason: 'unsupported',
        message: 'Location detection requires a browser or mobile device.',
      };
    }

    // 1. Native Android Capacitor path
    if (Capacitor.isNativePlatform()) {
      try {
        const nativeRes = await NativeLocation.requestAndGetLocation();
        if (!nativeRes.granted) {
          return {
            ok: false,
            reason: 'denied',
            message: nativeRes.error || 'Location permission is mandatory to find drivers near you. Please allow Location access.',
          };
        }
        if (nativeRes.servicesEnabled === false) {
          return {
            ok: false,
            reason: 'gps_disabled',
            message: nativeRes.error || 'Please turn on your phone GPS / Location services and tap Retry.',
          };
        }
        if (
          typeof nativeRes.latitude === 'number' &&
          typeof nativeRes.longitude === 'number' &&
          (nativeRes.latitude !== 0 || nativeRes.longitude !== 0)
        ) {
          const loc = await this.reverseGeocode(nativeRes.latitude, nativeRes.longitude);
          this.saveLocation(loc);
          this.markLocationPermissionGranted();
          return { ok: true, location: loc };
        }
        return {
          ok: false,
          reason: 'unavailable',
          message: nativeRes.error || 'Unable to read GPS signal yet. Please ensure GPS is on and tap Retry.',
        };
      } catch {
        // Fall through to WebView navigator.geolocation if native bridge isn't present
      }
    }

    // 2. Standard Website / WebView Geolocation path
    if (!('geolocation' in navigator)) {
      return {
        ok: false,
        reason: 'unsupported',
        message: 'Geolocation is not supported by your browser. Please use a modern browser with location support.',
      };
    }

    const requestPosition = (highAccuracy: boolean, timeout: number, maximumAge: number) =>
      new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: highAccuracy,
          timeout,
          maximumAge,
        });
      });

    try {
      let position: GeolocationPosition;
      try {
        position = await requestPosition(true, 10000, 30000);
      } catch (firstErr: any) {
        if (firstErr?.code === 1) throw firstErr; // Permission denied -> don't retry
        position = await requestPosition(false, 8000, 120000);
      }

      const loc = await this.reverseGeocode(position.coords.latitude, position.coords.longitude);
      this.saveLocation(loc);
      this.markLocationPermissionGranted();
      return { ok: true, location: loc };
    } catch (err: any) {
      if (err?.code === 1) {
        try { localStorage.removeItem(LOCATION_PERMISSION_GRANTED_KEY); } catch {}
        return {
          ok: false,
          reason: 'denied',
          message: 'Location permission was blocked. Please allow location access in your browser or device settings and tap Retry.',
        };
      }
      if (err?.code === 2) {
        return {
          ok: false,
          reason: 'unavailable',
          message: 'Could not determine your current location. Make sure GPS/location is turned on and try again.',
        };
      }
      return {
        ok: false,
        reason: 'unavailable',
        message: 'Location request timed out. Please tap Retry to load your current location.',
      };
    }
  },

  async openNativeLocationSettingsAsync(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try { await NativeLocation.openLocationSettings(); } catch {}
  },

  async openNativeAppSettingsAsync(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try { await NativeLocation.openAppSettings(); } catch {}
  },
};
