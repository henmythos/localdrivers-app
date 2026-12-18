package in.localdrivers.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Native Android Location runtime permission & present GPS/network coordinate bridge.
 * Ensures Location permission is requested reliably on Android app startup and resolves
 * the user's current position without WebView prompt quirks.
 */
@CapacitorPlugin(
    name = "NativeLocation",
    permissions = {
        @Permission(
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            },
            alias = "location"
        )
    }
)
public class NativeLocationPlugin extends Plugin {

    private static final String TAG = "NativeLocation";
    private static final long MAX_LAST_KNOWN_AGE_MS = 2 * 60 * 1000L; // 2 minutes
    private static final long SINGLE_FIX_TIMEOUT_MS = 8500L;

    private boolean isLocationPermissionGranted() {
        Context ctx = getContext();
        if (ctx == null) return false;
        boolean fine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        return fine || coarse;
    }

    private boolean isLocationServicesEnabled(LocationManager lm) {
        if (lm == null) return false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return lm.isLocationEnabled();
            }
            return lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        } catch (Exception e) {
            return false;
        }
    }

    @PluginMethod
    public void checkStatus(PluginCall call) {
        Context ctx = getContext();
        LocationManager lm = ctx != null ? (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE) : null;
        JSObject ret = new JSObject();
        ret.put("granted", isLocationPermissionGranted());
        ret.put("servicesEnabled", isLocationServicesEnabled(lm));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAndGetLocation(PluginCall call) {
        if (!isLocationPermissionGranted()) {
            requestPermissionForAlias("location", call, "handleLocationPermissionCallback");
            return;
        }
        resolveCurrentPosition(call);
    }

    @PermissionCallback
    private void handleLocationPermissionCallback(PluginCall call) {
        if (call == null) return;
        if (getPermissionState("location") == PermissionState.GRANTED || isLocationPermissionGranted()) {
            resolveCurrentPosition(call);
        } else {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("servicesEnabled", true);
            ret.put("status", "denied");
            ret.put("error", "Location permission is required to detect your current pickup area.");
            call.resolve(ret);
        }
    }

    @SuppressWarnings("MissingPermission")
    private void resolveCurrentPosition(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context unavailable");
            return;
        }

        LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null || !isLocationServicesEnabled(lm)) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("servicesEnabled", false);
            ret.put("status", "gps_disabled");
            ret.put("error", "Device GPS / Location services are turned off.");
            call.resolve(ret);
            return;
        }

        // 1. Check fresh cached fix from GPS or Network provider
        Location bestLastKnown = pickBestLastKnown(lm);
        if (bestLastKnown != null && (System.currentTimeMillis() - bestLastKnown.getTime()) <= MAX_LAST_KNOWN_AGE_MS) {
            resolveWithLocation(call, bestLastKnown);
            return;
        }

        // 2. Request live fix (with graceful fallback to lastKnown if indoor timeout occurs)
        String provider = lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
            ? LocationManager.GPS_PROVIDER
            : (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
                ? LocationManager.NETWORK_PROVIDER
                : LocationManager.PASSIVE_PROVIDER);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                final boolean[] settled = { false };
                Handler mainHandler = new Handler(Looper.getMainLooper());
                mainHandler.postDelayed(() -> {
                    if (settled[0]) return;
                    settled[0] = true;
                    Location fallback = pickBestLastKnown(lm);
                    if (fallback != null) {
                        resolveWithLocation(call, fallback);
                    } else {
                        resolveLocationUnavailable(call);
                    }
                }, SINGLE_FIX_TIMEOUT_MS);

                lm.getCurrentLocation(provider, null, ContextCompat.getMainExecutor(ctx), location -> {
                    if (settled[0]) return;
                    settled[0] = true;
                    if (location != null) {
                        resolveWithLocation(call, location);
                    } else {
                        Location fallback = pickBestLastKnown(lm);
                        if (fallback != null) {
                            resolveWithLocation(call, fallback);
                        } else {
                            resolveLocationUnavailable(call);
                        }
                    }
                });
                return;
            } catch (Exception ex) {
                Logger.warn(TAG, "API 30+ getCurrentLocation fallback: " + ex.getMessage());
            }
        }

        // Legacy API < 30 single update fallback
        Handler mainHandler = new Handler(Looper.getMainLooper());
        mainHandler.post(() -> {
            final boolean[] settled = { false };
            final LocationListener listener = new LocationListener() {
                @Override
                public void onLocationChanged(Location location) {
                    if (settled[0]) return;
                    settled[0] = true;
                    try { lm.removeUpdates(this); } catch (Exception ignored) {}
                    resolveWithLocation(call, location);
                }

                @Override
                public void onStatusChanged(String p, int s, Bundle b) {}
                @Override
                public void onProviderEnabled(String p) {}
                @Override
                public void onProviderDisabled(String p) {}
            };

            try {
                lm.requestSingleUpdate(provider, listener, Looper.getMainLooper());
            } catch (Exception ex) {
                if (!settled[0]) {
                    settled[0] = true;
                    if (bestLastKnown != null) {
                        resolveWithLocation(call, bestLastKnown);
                    } else {
                        resolveLocationUnavailable(call);
                    }
                }
                return;
            }

            mainHandler.postDelayed(() -> {
                if (settled[0]) return;
                settled[0] = true;
                try { lm.removeUpdates(listener); } catch (Exception ignored) {}
                Location fallback = pickBestLastKnown(lm);
                if (fallback != null) {
                    resolveWithLocation(call, fallback);
                } else {
                    resolveLocationUnavailable(call);
                }
            }, SINGLE_FIX_TIMEOUT_MS);
        });
    }

    @SuppressWarnings("MissingPermission")
    private Location pickBestLastKnown(LocationManager lm) {
        Location best = null;
        String[] providers = new String[] {
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER,
            LocationManager.PASSIVE_PROVIDER
        };
        for (String p : providers) {
            try {
                if (!lm.isProviderEnabled(p)) continue;
                Location loc = lm.getLastKnownLocation(p);
                if (loc != null && (best == null || loc.getTime() > best.getTime())) {
                    best = loc;
                }
            } catch (Exception ignored) {}
        }
        return best;
    }

    private void resolveWithLocation(PluginCall call, Location location) {
        JSObject ret = new JSObject();
        ret.put("granted", true);
        ret.put("servicesEnabled", true);
        ret.put("status", "ok");
        ret.put("latitude", location.getLatitude());
        ret.put("longitude", location.getLongitude());
        ret.put("accuracy", location.hasAccuracy() ? location.getAccuracy() : 50.0);
        call.resolve(ret);
    }

    private void resolveLocationUnavailable(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", true);
        ret.put("servicesEnabled", true);
        ret.put("status", "unavailable");
        ret.put("error", "Unable to acquire GPS signal yet. Move near a window or retry.");
        call.resolve(ret);
    }

    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open location settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open app settings: " + e.getMessage());
        }
    }
}
