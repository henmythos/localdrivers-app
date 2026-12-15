package in.localdrivers.app;

import android.app.Activity;
import androidx.annotation.NonNull;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.FirebaseException;
import com.google.firebase.FirebaseNetworkException;
import com.google.firebase.FirebaseTooManyRequestsException;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseAuthException;
import com.google.firebase.auth.FirebaseAuthInvalidCredentialsException;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.auth.PhoneAuthCredential;
import com.google.firebase.auth.PhoneAuthOptions;
import com.google.firebase.auth.PhoneAuthProvider;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * In-app Native Firebase Phone Authentication plugin for Android Capacitor.
 * Uses Firebase Android SDK + Play Integrity app verification (with automatic
 * Firebase reCAPTCHA safety fallback when needed) and returns genuine Firebase ID tokens.
 */
@CapacitorPlugin(name = "NativePhoneAuth")
public class NativePhoneAuthPlugin extends Plugin {

    private static final String TAG = "NativePhoneAuth";
    private String lastVerificationId = null;
    private PhoneAuthProvider.ForceResendingToken lastResendToken = null;

    @PluginMethod
    public void sendOtp(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            call.reject("Activity unavailable for phone verification.", "NO_ACTIVITY");
            return;
        }

        String phoneNumber = call.getString("phoneNumber", "").trim();
        boolean isResend = Boolean.TRUE.equals(call.getBoolean("resend", false));

        if (phoneNumber.isEmpty() || !phoneNumber.startsWith("+")) {
            call.reject("Enter a valid phone number in international format (e.g. +919876543210).", "INVALID_PHONE");
            return;
        }

        final AtomicBoolean settled = new AtomicBoolean(false);
        activity.runOnUiThread(() -> {
            try {
                FirebaseAuth mAuth = FirebaseAuth.getInstance();
                PhoneAuthOptions.Builder builder = PhoneAuthOptions.newBuilder(mAuth)
                    .setPhoneNumber(phoneNumber)
                    .setTimeout(60L, TimeUnit.SECONDS)
                    .setActivity(activity)
                    .setCallbacks(new PhoneAuthProvider.OnVerificationStateChangedCallbacks() {
                        @Override
                        public void onVerificationCompleted(@NonNull PhoneAuthCredential credential) {
                            // Instant verification or automatic SMS retrieval succeeded
                            mAuth.signInWithCredential(credential)
                                .addOnCompleteListener(activity, authTask -> {
                                    if (!settled.compareAndSet(false, true)) {
                                        return;
                                    }
                                    if (!authTask.isSuccessful() || mAuth.getCurrentUser() == null) {
                                        Exception ex = authTask.getException();
                                        String msg = ex != null ? ex.getMessage() : "Automatic OTP sign-in failed.";
                                        call.reject(msg, "AUTH_FAILED", ex);
                                        return;
                                    }
                                    resolveSignedInUser(mAuth.getCurrentUser(), true, call);
                                });
                        }

                        @Override
                        public void onVerificationFailed(@NonNull FirebaseException e) {
                            Logger.warn(TAG, "Phone verification failed: " + e.getMessage());
                            if (!settled.compareAndSet(false, true)) {
                                return;
                            }
                            if (e instanceof FirebaseAuthInvalidCredentialsException) {
                                String msg = e.getMessage() != null ? e.getMessage() : "Invalid phone number or verification setup.";
                                String lower = msg.toLowerCase();
                                if (lower.contains("app") || lower.contains("integrity") || lower.contains("sha") || lower.contains("authorized")) {
                                    call.reject(
                                        "Firebase Android app verification failed. Ensure SHA-1/SHA-256 certificates and Play Integrity API are configured in Firebase Console.",
                                        "APP_VERIFICATION_FAILED",
                                        e
                                    );
                                } else {
                                    call.reject("Invalid phone number format. Please check the number and country code.", "INVALID_PHONE", e);
                                }
                                return;
                            }
                            if (e instanceof FirebaseTooManyRequestsException) {
                                call.reject("Too many OTP attempts from this device or project quota exceeded. Please wait a few minutes.", "TOO_MANY_REQUESTS", e);
                                return;
                            }
                            if (e instanceof FirebaseNetworkException) {
                                call.reject("Network error while requesting OTP. Check your internet connection.", "NETWORK_ERROR", e);
                                return;
                            }
                            call.reject(e.getMessage() != null ? e.getMessage() : "Could not send OTP right now.", "SEND_OTP_FAILED", e);
                        }

                        @Override
                        public void onCodeSent(@NonNull String verificationId, @NonNull PhoneAuthProvider.ForceResendingToken token) {
                            lastVerificationId = verificationId;
                            lastResendToken = token;
                            if (!settled.compareAndSet(false, true)) {
                                return;
                            }
                            JSObject ret = new JSObject();
                            ret.put("status", "code_sent");
                            ret.put("verificationId", verificationId);
                            call.resolve(ret);
                        }
                    });

                if (isResend && lastResendToken != null) {
                    builder.setForceResendingToken(lastResendToken);
                }

                PhoneAuthProvider.verifyPhoneNumber(builder.build());
            } catch (Exception ex) {
                if (settled.compareAndSet(false, true)) {
                    call.reject("Failed starting phone OTP verification: " + ex.getMessage(), "SEND_OTP_FAILED", ex);
                }
            }
        });
    }

    @PluginMethod
    public void verifyOtp(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            call.reject("Activity unavailable to verify OTP.", "NO_ACTIVITY");
            return;
        }

        String verificationId = call.getString("verificationId", "").trim();
        if (verificationId.isEmpty() && lastVerificationId != null) {
            verificationId = lastVerificationId;
        }
        String code = call.getString("code", "").trim();

        if (verificationId.isEmpty()) {
            call.reject("OTP session missing or expired. Please tap Resend OTP.", "EXPIRED_OTP");
            return;
        }
        if (code.length() < 6) {
            call.reject("Enter the 6-digit OTP sent to your mobile number.", "INVALID_OTP");
            return;
        }

        try {
            PhoneAuthCredential credential = PhoneAuthProvider.getCredential(verificationId, code);
            FirebaseAuth mAuth = FirebaseAuth.getInstance();
            mAuth.signInWithCredential(credential)
                .addOnCompleteListener(activity, task -> {
                    if (!task.isSuccessful() || mAuth.getCurrentUser() == null) {
                        Exception ex = task.getException();
                        String errCode = "VERIFY_OTP_FAILED";
                        String errMsg = "OTP verification failed. Please check the code and try again.";
                        if (ex instanceof FirebaseAuthException) {
                            String fbCode = ((FirebaseAuthException) ex).getErrorCode();
                            if ("ERROR_INVALID_VERIFICATION_CODE".equals(fbCode)) {
                                errCode = "INVALID_OTP";
                                errMsg = "Incorrect OTP entered. Please check the 6-digit code in your SMS.";
                            } else if ("ERROR_SESSION_EXPIRED".equals(fbCode)) {
                                errCode = "EXPIRED_OTP";
                                errMsg = "This OTP has expired. Please request a fresh OTP.";
                            } else if (ex.getMessage() != null) {
                                errMsg = ex.getMessage();
                            }
                        } else if (ex instanceof FirebaseNetworkException) {
                            errCode = "NETWORK_ERROR";
                            errMsg = "Network error while verifying OTP. Please check your connection.";
                        } else if (ex != null && ex.getMessage() != null) {
                            errMsg = ex.getMessage();
                        }
                        call.reject(errMsg, errCode, ex);
                        return;
                    }
                    resolveSignedInUser(mAuth.getCurrentUser(), false, call);
                });
        } catch (Exception ex) {
            call.reject("OTP verification failed: " + ex.getMessage(), "VERIFY_OTP_FAILED", ex);
        }
    }

    private void resolveSignedInUser(@NonNull FirebaseUser user, boolean autoVerified, PluginCall call) {
        user.getIdToken(true).addOnCompleteListener(tokenTask -> {
            if (!tokenTask.isSuccessful() || tokenTask.getResult() == null || tokenTask.getResult().getToken() == null) {
                Exception ex = tokenTask.getException();
                call.reject(
                    "Phone verified, but failed getting Firebase session token: " + (ex != null ? ex.getMessage() : "Unknown error"),
                    "TOKEN_ERROR",
                    ex
                );
                return;
            }
            JSObject ret = new JSObject();
            ret.put("status", autoVerified ? "auto_verified" : "verified");
            ret.put("uid", user.getUid());
            ret.put("phoneNumber", user.getPhoneNumber());
            ret.put("idToken", tokenTask.getResult().getToken());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getCurrentSession(PluginCall call) {
        boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        FirebaseUser user = FirebaseAuth.getInstance().getCurrentUser();
        if (user == null) {
            JSObject ret = new JSObject();
            ret.put("signedIn", false);
            call.resolve(ret);
            return;
        }

        user.getIdToken(forceRefresh).addOnCompleteListener(task -> {
            if (!task.isSuccessful() || task.getResult() == null || task.getResult().getToken() == null) {
                JSObject ret = new JSObject();
                ret.put("signedIn", false);
                call.resolve(ret);
                return;
            }
            JSObject ret = new JSObject();
            ret.put("signedIn", true);
            ret.put("uid", user.getUid());
            ret.put("phoneNumber", user.getPhoneNumber());
            ret.put("idToken", task.getResult().getToken());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        try {
            FirebaseAuth.getInstance().signOut();
            lastVerificationId = null;
            lastResendToken = null;
        } catch (Exception ignored) {}
        call.resolve(new JSObject().put("success", true));
    }
}
