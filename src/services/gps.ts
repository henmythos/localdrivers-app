// Event-Based GPS Location Capture Service
// Strictly captures location at defined events (Online toggle, Start Trip, End Trip)
// Never executes continuous polling, live markers, or background tracking during trips

import { GeoLocation } from '../types';
import { HYDERABAD_LANDMARKS, calculateStraightLineDistance } from './routing';
import { locationService } from './location';

export class GpsService {
  // Capture current coordinates at explicit trigger events (Start Trip, End Trip, Go Online)
  public async captureEventLocation(
    eventLabel: 'Trip Start' | 'Trip End' | 'Driver Online' | 'Manual Refresh'
  ): Promise<GeoLocation> {
    const timestamp = new Date().toISOString();

    try {
      const detected = await locationService.detectPresentLocationAsync();
      if (detected.ok) {
        const lat = Number(detected.location.latitude.toFixed(5));
        const lng = Number(detected.location.longitude.toFixed(5));
        const resolvedAddress = this.resolveNearestHyderabadArea(lat, lng);
        return {
          latitude: lat,
          longitude: lng,
          address: `${resolvedAddress} (GPS: ${lat}, ${lng})`,
          recordedAt: timestamp,
          source: 'gps',
        };
      }

      return {
        latitude: 0,
        longitude: 0,
        address: `${detected.message} (${eventLabel})`,
        recordedAt: timestamp,
        source: 'unavailable',
      };
    } catch {
      return {
        latitude: 0,
        longitude: 0,
        address: `Location unavailable (${eventLabel})`,
        recordedAt: timestamp,
        source: 'unavailable',
      };
    }
  }

  // Helper to resolve closest Hyderabad area for GPS coordinates
  private resolveNearestHyderabadArea(lat: number, lng: number): string {
    let closestName = 'Hyderabad';
    let minDistance = 999999;

    for (const lm of HYDERABAD_LANDMARKS) {
      const dist = calculateStraightLineDistance(lat, lng, lm.lat, lm.lng);
      if (dist < minDistance) {
        minDistance = dist;
        closestName = `${lm.area} (~${dist.toFixed(1)} km from ${lm.name})`;
      }
    }

    return closestName;
  }
}

export const gpsService = new GpsService();
