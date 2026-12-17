package in.localdrivers.app;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.NonNull;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Task;
import com.google.firebase.FirebaseException;
import com.google.firebase.FirebaseNetworkException;
import com.google.firebase.FirebaseTooManyRequestsException;
import com.google.firebase.auth.AuthResult;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseAuthException;
import com.google.firebase.auth.FirebaseAuthInvalidCredentialsException;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.auth.PhoneAuthCredential;
import com.google.firebase.auth.PhoneAuthOptions;
import com.google.firebase.auth.PhoneAuthProvider;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * In-app Native Firebase Phone Authentication plugin for Android Capacitor.
 * Uses Firebase Android SDK + Play Integrity app verification (with automatic
 * Firebase reCAPTCHA safety fallback when needed) and returns genuine Firebase ID tokens.
 */
@CapacitorPlugin(name = "NativePhoneAuth")
public class NativePhoneAuthPlugin extends Plugin {

    private static final String TAG = "NativePhoneAuth";
    private static final String PREFS_NAME = "localdrivers_native_phone_auth";
    private static final String PREF_VERIFICATION_ID = "last_verification_id";
    private static final String PREF_PHONE_NUMBER = "last_phone_number";

    private String lastVerificationId = null;
    private String lastPhoneNumber = null;
    private volatile boolean autoVerifiedInCurrentAttempt = false;
    private volatile boolean autoVerificationPending = false;
    private volatile long attemptStartedAtMs = 0L;
    private volatile Task<AuthResult> pendingAutoAuthTask = null;
    private PhoneAuthProvider.ForceResendingToken lastResendToken = null;
    private final AtomicLong activeAttemptSeq = new AtomicLong(0L);

    private SharedPreferences getAuthPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private void saveVerificationSession(String verificationId, String phoneNumber) {
        this.lastVerificationId = verificationId;
        if (phoneNumber != null) {
            this.lastPhoneNumber = phoneNumber;
        }
        try {
            SharedPreferences.Editor ed = getAuthPrefs().edit();
            if (verificationId != null && !verificationId.isEmpty()) {
                ed.putString(PREF_VERIFICATION_ID, verificationId);
            } else {
                ed.remove(PREF_VERIFICATION_ID);
            }
            if (phoneNumber != null && !phoneNumber.isEmpty()) {
                ed.putString(PREF_PHONE_NUMBER, phoneNumber);
            }
            ed.apply();
        } catch (Exception ignored) {}
    }

    private void clearSavedVerificationSession() {
        this.lastVerificationId = null;
        try {
            getAuthPrefs().edit().remove(PREF_VERIFICATION_ID).apply();
        } catch (Exception ignored) {}
    }

    private String getPersistedVerificationId() {
        if (lastVerificationId != null && !lastVerificationId.trim().isEmpty()) {
            return lastVerificationId.trim();
        }
        try {
            String saved = getAuthPrefs().getString(PREF_VERIFICATION_ID, "");
            return saved != null ? saved.trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private String getPersistedPhoneNumber() {
        if (lastPhoneNumber != null && !lastPhoneNumber.trim().isEmpty()) {
            return lastPhoneNumber.trim();
        }
        try {
            String saved = getAuthPrefs().getString(PREF_PHONE_NUMBER, "");
            return saved != null ? saved.trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String last10Digits(String rawPhone) {
        if (rawPhone == null) return "";
        String digits = rawPhone.replaceAll("\\D", "");
        return digits.length() >= 10 ? digits.substring(digits.length() - 10) : digits;
    }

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

        final long attemptSeq = activeAttemptSeq.incrementAndGet();
        boolean samePhoneAsPrevious = phoneNumber.equals(getPersistedPhoneNumber());
        if (!isResend || !samePhoneAsPrevious) {
            lastResendToken = null;
            clearSavedVerificationSession();
        }
        lastPhoneNumber = phoneNumber;
        autoVerifiedInCurrentAttempt = false;
        autoVerificationPending = false;
        pendingAutoAuthTask = null;
        attemptStartedAtMs = System.currentTimeMillis();
        // Do not overwrite an existing verificationId with null during a resend;
        // preserve it until onCodeSent provides the new verificationId.
        saveVerificationSession(samePhoneAsPrevious && isResend ? getPersistedVerificationId() : null, phoneNumber);

        final AtomicBoolean settled = new AtomicBoolean(false);
        activity.runOnUiThread(() -> {
            try {
                FirebaseAuth mAuth = FirebaseAuth.getInstance();
                PhoneAuthOptions.Builder builder = PhoneAuthOptions.newBuilder(mAuth)
                    .setPhoneNumber(phoneNumber)
                    .setTimeout(120L, TimeUnit.SECONDS)
                    .setActivity(activity)
                    .setCallbacks(new PhoneAuthProvider.OnVerificationStateChangedCallbacks() {
                        @Override
                        public void onVerificationCompleted(@NonNull PhoneAuthCredential credential) {
                            if (attemptSeq != activeAttemptSeq.get()) {
                                return;
                            }
                            // Mark in-flight BEFORE calling signInWithCredential so verifyOtp never races
                            autoVerificationPending = true;
                            Task<AuthResult> authTask = mAuth.signInWithCredential(credential);
                            pendingAutoAuthTask = authTask;
                            authTask.addOnCompleteListener(activity, completedTask -> {
                                if (attemptSeq != activeAttemptSeq.get()) {
                                    return;
                                }
                                autoVerificationPending = false;
                                if (!completedTask.isSuccessful() || mAuth.getCurrentUser() == null) {
                                    Exception ex = completedTask.getException();
                                    String fbCode = ex instanceof FirebaseAuthException
                                        ? ((FirebaseAuthException) ex).getErrorCode()
                                        : "AUTH_FAILED";
                                    String msg = ex != null && ex.getMessage() != null
                                        ? ex.getMessage()
                                        : "Automatic OTP sign-in failed.";
                                    Logger.warn(TAG, "onVerificationCompleted sign-in failed [" + fbCode + "]: " + msg);
                                    if (settled.compareAndSet(false, true)) {
                                        call.reject(msg + " [" + fbCode + "]", fbCode, ex);
                                    }
                                    return;
                                }

                                // Clear consumed verificationId and either resolve sendOtp OR notify React via event
                                autoVerifiedInCurrentAttempt = true;
                                clearSavedVerificationSession();
                                FirebaseUser signedInUser = mAuth.getCurrentUser();
                                signedInUser.getIdToken(true).addOnCompleteListener(tokenTask -> {
                                    if (attemptSeq != activeAttemptSeq.get()) {
                                        return;
                                    }
                                    if (!tokenTask.isSuccessful() || tokenTask.getResult() == null || tokenTask.getResult().getToken() == null) {
                                        Exception ex = tokenTask.getException();
                                        String msg = "Phone verified, but failed getting Firebase session token: " +
                                            (ex != null ? ex.getMessage() : "Unknown error");
                                        if (settled.compareAndSet(false, true)) {
                                            call.reject(msg, "TOKEN_ERROR", ex);
                                        }
                                        return;
                                    }
                                    JSObject ret = new JSObject();
                                    ret.put("status", "auto_verified");
                                    ret.put("uid", signedInUser.getUid());
                                    ret.put("phoneNumber", signedInUser.getPhoneNumber());
                                    ret.put("idToken", tokenTask.getResult().getToken());

                                    if (settled.compareAndSet(false, true)) {
                                        call.resolve(ret);
                                    } else {
                                        // onCodeSent already resolved sendOtp -> push event so JS does not re-submit consumed session
                                        notifyListeners("autoVerified", ret, true);
                                    }
                                });
                            });
                        }

                        @Override
                        public void onVerificationFailed(@NonNull FirebaseException e) {
                            if (attemptSeq != activeAttemptSeq.get()) {
                                return;
                            }
                            String fbCode = e instanceof FirebaseAuthException
                                ? ((FirebaseAuthException) e).getErrorCode()
                                : e.getClass().getSimpleName();
                            Logger.warn(TAG, "Phone verification failed [" + fbCode + "]: " + e.getMessage());
                            if (!settled.compareAndSet(false, true)) {
                                return;
                            }
                            if (e instanceof FirebaseAuthInvalidCredentialsException) {
                                String msg = e.getMessage() != null ? e.getMessage() : "Invalid phone number or verification setup.";
                                String lower = msg.toLowerCase();
                                if (lower.contains("app") || lower.contains("integrity") || lower.contains("sha") || lower.contains("authorized")) {
                                    call.reject(
                                        "Firebase Android app verification failed (" + fbCode + "). Ensure SHA-1/SHA-256 certificates and Play Integrity API are configured in Firebase Console.",
                                        "APP_VERIFICATION_FAILED",
                                        e
                                    );
                                } else {
                                    call.reject("Invalid phone number format (" + fbCode + "): " + msg, "INVALID_PHONE", e);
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
                            call.reject(
                                (e.getMessage() != null ? e.getMessage() : "Could not send OTP right now.") + " [" + fbCode + "]",
                                fbCode,
                                e
                            );
                        }

                        @Override
                        public void onCodeSent(@NonNull String verificationId, @NonNull PhoneAuthProvider.ForceResendingToken token) {
                            if (attemptSeq != activeAttemptSeq.get()) {
                                return;
                            }
                            lastResendToken = token;
                            saveVerificationSession(verificationId, phoneNumber);
                            if (!settled.compareAndSet(false, true)) {
                                return;
                            }
                            JSObject ret = new JSObject();
                            ret.put("status", "code_sent");
                            ret.put("verificationId", verificationId);
                            call.resolve(ret);
                        }

                        @Override
                        public void onCodeAutoRetrievalTimeOut(@NonNull String verificationId) {
                            if (attemptSeq != activeAttemptSeq.get()) {
                                return;
                            }
                            if (verificationId != null && !verificationId.trim().isEmpty()) {
                                saveVerificationSession(verificationId.trim(), phoneNumber);
                            }
                            Logger.info(TAG, "SMS auto-retrieval timeout reached for verificationId.");
                        }
                    });

                if (isResend && samePhoneAsPrevious && lastResendToken != null) {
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

        FirebaseAuth mAuth = FirebaseAuth.getInstance();
        String verificationId = call.getString("verificationId", "").trim();
        String persistedId = getPersistedVerificationId();
        if (verificationId.isEmpty() || (!persistedId.isEmpty() && !persistedId.equals(verificationId))) {
            // Prefer the most recent persisted verificationId from onCodeSent/onCodeAutoRetrievalTimeOut
            if (!persistedId.isEmpty()) {
                verificationId = persistedId;
            }
        }
        String code = call.getString("code", "").trim();

        boolean withinRecentAttempt = (System.currentTimeMillis() - attemptStartedAtMs) < 180_000L;
        if (verificationId.isEmpty()) {
            if (autoVerifiedInCurrentAttempt && withinRecentAttempt) {
                FirebaseUser existingUser = checkAlreadySignedInForTargetPhone(mAuth);
                if (existingUser != null) {
                    resolveSignedInUser(existingUser, true, call);
                    return;
                }
            }
            Task<AuthResult> inFlight = pendingAutoAuthTask;
            if (autoVerificationPending && inFlight != null && withinRecentAttempt) {
                inFlight.addOnCompleteListener(activity, t -> {
                    FirebaseUser autoUser = t.isSuccessful() ? checkAlreadySignedInForTargetPhone(mAuth) : null;
                    if (autoUser != null) {
                        clearSavedVerificationSession();
                        resolveSignedInUser(autoUser, true, call);
                    } else {
                        call.reject(
                            "Verification session ID is missing on device. Please tap Resend OTP.",
                            "MISSING_VERIFICATION_ID"
                        );
                    }
                });
                return;
            }
            call.reject(
                "Verification session ID is missing on device. Please tap Resend OTP.",
                "MISSING_VERIFICATION_ID"
            );
            return;
        }
        if (code.length() < 6) {
            call.reject("Enter the 6-digit OTP sent to your mobile number.", "INVALID_OTP");
            return;
        }

        // If onVerificationCompleted is already signing in for this attempt, await it first instead of racing Firebase
        Task<AuthResult> currentAutoTask = pendingAutoAuthTask;
        if ((autoVerificationPending || autoVerifiedInCurrentAttempt) && currentAutoTask != null && withinRecentAttempt) {
            currentAutoTask.addOnCompleteListener(activity, autoResult -> {
                FirebaseUser autoUser = autoResult.isSuccessful() ? checkAlreadySignedInForTargetPhone(mAuth) : null;
                if (autoUser != null) {
                    clearSavedVerificationSession();
                    resolveSignedInUser(autoUser, true, call);
                } else {
                    performManualCredentialSignIn(activity, mAuth, persistedId.isEmpty() ? getPersistedVerificationId() : persistedId, code, call);
                }
            });
            return;
        }

        performManualCredentialSignIn(activity, mAuth, verificationId, code, call);
    }

    private void performManualCredentialSignIn(
        @NonNull Activity activity,
        @NonNull FirebaseAuth mAuth,
        @NonNull String verificationId,
        @NonNull String code,
        @NonNull PluginCall call
    ) {
        if (verificationId.isEmpty()) {
            call.reject("Verification session ID is missing on device. Please tap Resend OTP.", "MISSING_VERIFICATION_ID");
            return;
        }
        try {
            PhoneAuthCredential credential = PhoneAuthProvider.getCredential(verificationId, code);
            mAuth.signInWithCredential(credential)
                .addOnCompleteListener(activity, task -> {
                    if (!task.isSuccessful() || mAuth.getCurrentUser() == null) {
                        Exception ex = task.getException();
                        String fbCode = ex instanceof FirebaseAuthException
                            ? ((FirebaseAuthException) ex).getErrorCode()
                            : (ex != null ? ex.getClass().getSimpleName() : "UNKNOWN");
                        String rawDetails = ex != null && ex.getMessage() != null ? ex.getMessage() : "";
                        Logger.warn(TAG, "verifyOtp failed [" + fbCode + "]: " + rawDetails);

                        // If background onVerificationCompleted consumed the session right before/during manual submit,
                        // await pendingAutoAuthTask or check recently verified user for this exact target phone.
                        boolean withinRecentAttempt = (System.currentTimeMillis() - attemptStartedAtMs) < 180_000L;
                        if ("ERROR_SESSION_EXPIRED".equals(fbCode) && withinRecentAttempt && (autoVerifiedInCurrentAttempt || autoVerificationPending)) {
                            Task<AuthResult> inFlight = pendingAutoAuthTask;
                            if (inFlight != null && !inFlight.isComplete()) {
                                inFlight.addOnCompleteListener(activity, t -> {
                                    FirebaseUser resolved = t.isSuccessful() ? checkAlreadySignedInForTargetPhone(mAuth) : null;
                                    if (resolved != null) {
                                        clearSavedVerificationSession();
                                        resolveSignedInUser(resolved, true, call);
                                    } else {
                                        call.reject(
                                            rawDetails.isEmpty() ? "Firebase OTP session expired (ERROR_SESSION_EXPIRED). Please tap Resend OTP." : rawDetails + " [" + fbCode + "]",
                                            "EXPIRED_OTP",
                                            ex
                                        );
                                    }
                                });
                                return;
                            }
                            FirebaseUser alreadySignedIn = checkAlreadySignedInForTargetPhone(mAuth);
                            if (alreadySignedIn != null) {
                                clearSavedVerificationSession();
                                resolveSignedInUser(alreadySignedIn, true, call);
                                return;
                            }
                        }

                        String errCode = "VERIFY_OTP_FAILED";
                        String errMsg = "OTP verification failed [" + fbCode + "]" + (rawDetails.isEmpty() ? "." : ": " + rawDetails);
                        if (ex instanceof FirebaseAuthException) {
                            if ("ERROR_INVALID_VERIFICATION_CODE".equals(fbCode)) {
                                errCode = "INVALID_OTP";
                                errMsg = "Incorrect OTP entered. Please check the 6-digit code in your SMS.";
                            } else if ("ERROR_SESSION_EXPIRED".equals(fbCode)) {
                                errCode = "EXPIRED_OTP";
                                errMsg = rawDetails.isEmpty()
                                    ? "Firebase OTP session expired (ERROR_SESSION_EXPIRED). Please tap Resend OTP."
                                    : rawDetails + " [" + fbCode + "]";
                            } else {
                                errCode = fbCode;
                            }
                        } else if (ex instanceof FirebaseNetworkException) {
                            errCode = "NETWORK_ERROR";
                            errMsg = "Network error while verifying OTP. Please check your connection.";
                        }
                        call.reject(errMsg, errCode, ex);
                        return;
                    }
                    clearSavedVerificationSession();
                    resolveSignedInUser(mAuth.getCurrentUser(), false, call);
                });
        } catch (Exception ex) {
            call.reject("OTP verification failed: " + ex.getMessage(), "VERIFY_OTP_FAILED", ex);
        }
    }

    private FirebaseUser checkAlreadySignedInForTargetPhone(FirebaseAuth mAuth) {
        FirebaseUser current = mAuth.getCurrentUser();
        if (current == null || current.getPhoneNumber() == null) {
            return null;
        }
        String targetLast10 = last10Digits(getPersistedPhoneNumber());
        String currentLast10 = last10Digits(current.getPhoneNumber());
        if (!targetLast10.isEmpty() && targetLast10.equals(currentLast10)) {
            return current;
        }
        return null;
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
            activeAttemptSeq.incrementAndGet();
            FirebaseAuth.getInstance().signOut();
            lastVerificationId = null;
            lastPhoneNumber = null;
            autoVerifiedInCurrentAttempt = false;
            autoVerificationPending = false;
            pendingAutoAuthTask = null;
            attemptStartedAtMs = 0L;
            lastResendToken = null;
            getAuthPrefs().edit().clear().apply();
        } catch (Exception ignored) {}
        call.resolve(new JSObject().put("success", true));
    }
}
