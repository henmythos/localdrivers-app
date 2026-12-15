package in.localdrivers.app;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationManagerCompat;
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
import com.google.firebase.messaging.FirebaseMessaging;

/**
 * Capacitor plugin bridging Android POST_NOTIFICATIONS runtime permissions
 * and Firebase Cloud Messaging (FCM) device token / topic registration.
 */
@CapacitorPlugin(
    name = "NativeNotifications",
    permissions = {
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class NativeNotificationsPlugin extends Plugin {

    private static final String TAG = "NativeNotifications";

    @Override
    public void load() {
        super.load();
        Context ctx = getContext();
        if (ctx != null) {
            LocalDriversMessagingService.ensureNotificationChannel(ctx);
        }
    }

    private boolean isNotificationPermissionGranted() {
        Context ctx = getContext();
        if (ctx == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
        }
        return NotificationManagerCompat.from(ctx).areNotificationsEnabled();
    }

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", isNotificationPermissionGranted());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermissionAndGetToken(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !isNotificationPermissionGranted()) {
            requestPermissionForAlias("notifications", call, "handleNotificationPermission");
            return;
        }
        fetchAndResolveToken(call);
    }

    @PermissionCallback
    private void handleNotificationPermission(PluginCall call) {
        if (call == null) return;
        if (getPermissionState("notifications") == PermissionState.GRANTED || isNotificationPermissionGranted()) {
            fetchAndResolveToken(call);
        } else {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("token", null);
            call.resolve(ret);
        }
    }

    private void fetchAndResolveToken(PluginCall call) {
        try {
            FirebaseMessaging messaging = FirebaseMessaging.getInstance();
            messaging.subscribeToTopic("all_users").addOnCompleteListener(ignored -> {});
            messaging.getToken().addOnCompleteListener(task -> {
                if (!task.isSuccessful()) {
                    String errMsg = task.getException() != null ? task.getException().getMessage() : "Unknown FCM error";
                    Logger.warn(TAG, "Fetching FCM token failed: " + errMsg);
                    JSObject ret = new JSObject();
                    ret.put("granted", isNotificationPermissionGranted());
                    ret.put("token", null);
                    ret.put("error", errMsg);
                    call.resolve(ret);
                    return;
                }

                String token = task.getResult();
                JSObject ret = new JSObject();
                ret.put("granted", true);
                ret.put("token", token);
                call.resolve(ret);
            });
        } catch (Exception ex) {
            Logger.warn(TAG, "FirebaseMessaging exception: " + ex.getMessage());
            JSObject ret = new JSObject();
            ret.put("granted", isNotificationPermissionGranted());
            ret.put("token", null);
            ret.put("error", ex.getMessage());
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void subscribeTopic(PluginCall call) {
        String topic = call.getString("topic", "").trim();
        if (topic.isEmpty()) {
            call.reject("Topic name is required");
            return;
        }
        FirebaseMessaging.getInstance().subscribeToTopic(topic).addOnCompleteListener(task -> {
            call.resolve(new JSObject().put("success", task.isSuccessful()));
        });
    }

    @PluginMethod
    public void unsubscribeTopic(PluginCall call) {
        String topic = call.getString("topic", "").trim();
        if (topic.isEmpty()) {
            call.reject("Topic name is required");
            return;
        }
        FirebaseMessaging.getInstance().unsubscribeFromTopic(topic).addOnCompleteListener(task -> {
            call.resolve(new JSObject().put("success", task.isSuccessful()));
        });
    }
}
