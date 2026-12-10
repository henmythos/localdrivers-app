package in.localdrivers.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.tasks.Task;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * In-app Native Google Sign-In Capacitor plugin using Android Credential Manager
 * with Play Services GoogleSignInClient fallback so users never leave the app to Chrome.
 */
@CapacitorPlugin(name = "NativeGoogleAuth")
public class NativeGoogleAuthPlugin extends Plugin {

    private static final String TAG = "NativeGoogleAuth";
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private String resolveServerClientId(PluginCall call) {
        String passed = call != null ? call.getString("serverClientId") : null;
        if (passed != null && !passed.trim().isEmpty()) {
            return passed.trim();
        }
        return getContext().getString(R.string.server_client_id);
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable for Google Sign-In", "NO_ACTIVITY");
            return;
        }

        String serverClientId = resolveServerClientId(call);
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("Missing server_client_id configuration", "MISSING_CLIENT_ID");
            return;
        }

        try {
            CredentialManager credentialManager = CredentialManager.create(activity);
            GetSignInWithGoogleOption signInWithGoogleOption =
                new GetSignInWithGoogleOption.Builder(serverClientId).build();

            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(signInWithGoogleOption)
                .build();

            credentialManager.getCredentialAsync(
                activity,
                request,
                null,
                executor,
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse result) {
                        Credential credential = result.getCredential();
                        if (
                            credential instanceof CustomCredential &&
                            GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())
                        ) {
                            try {
                                GoogleIdTokenCredential googleCred =
                                    GoogleIdTokenCredential.createFrom(credential.getData());
                                JSObject ret = new JSObject();
                                ret.put("idToken", googleCred.getIdToken());
                                ret.put("email", googleCred.getId());
                                ret.put("displayName", googleCred.getDisplayName());
                                Uri pic = googleCred.getProfilePictureUri();
                                ret.put("photoUrl", pic != null ? pic.toString() : null);
                                call.resolve(ret);
                                return;
                            } catch (Exception parseEx) {
                                Logger.warn(TAG, "Failed parsing GoogleIdTokenCredential: " + parseEx.getMessage());
                            }
                        }
                        launchLegacyGoogleSignIn(call, serverClientId);
                    }

                    @Override
                    public void onError(@NonNull GetCredentialException e) {
                        if (e instanceof GetCredentialCancellationException) {
                            call.reject("Sign-in cancelled by user", "CANCELLED");
                            return;
                        }
                        Logger.warn(TAG, "CredentialManager fallback to Play Services GoogleSignIn: " + e.getMessage());
                        launchLegacyGoogleSignIn(call, serverClientId);
                    }
                }
            );
        } catch (Exception ex) {
            Logger.warn(TAG, "CredentialManager init exception, falling back: " + ex.getMessage());
            launchLegacyGoogleSignIn(call, serverClientId);
        }
    }

    private void launchLegacyGoogleSignIn(PluginCall call, String serverClientId) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable for Google Sign-In", "NO_ACTIVITY");
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                    .requestIdToken(serverClientId)
                    .requestEmail()
                    .requestProfile()
                    .build();

                GoogleSignInClient signInClient = GoogleSignIn.getClient(activity, gso);
                // Force account chooser inside app instead of silently reusing stale cached state
                signInClient.signOut().addOnCompleteListener(activity, ignored -> {
                    Intent signInIntent = signInClient.getSignInIntent();
                    startActivityForResult(call, signInIntent, "handleLegacySignInResult");
                });
            } catch (Exception ex) {
                call.reject("Failed starting Google Sign-In: " + ex.getMessage(), "SIGN_IN_FAILED", ex);
            }
        });
    }

    @ActivityCallback
    private void handleLegacySignInResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }

        if (result.getResultCode() == Activity.RESULT_CANCELED && result.getData() == null) {
            call.reject("Sign-in cancelled by user", "CANCELLED");
            return;
        }

        Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(result.getData());
        try {
            GoogleSignInAccount account = task.getResult(ApiException.class);
            String idToken = account.getIdToken();
            if (idToken == null || idToken.isEmpty()) {
                call.reject("Google account did not return an ID token", "MISSING_ID_TOKEN");
                return;
            }

            JSObject ret = new JSObject();
            ret.put("idToken", idToken);
            ret.put("email", account.getEmail());
            ret.put("displayName", account.getDisplayName());
            Uri pic = account.getPhotoUrl();
            ret.put("photoUrl", pic != null ? pic.toString() : null);
            call.resolve(ret);
        } catch (ApiException e) {
            int code = e.getStatusCode();
            if (code == CommonStatusCodes.CANCELED || code == 12501) {
                call.reject("Sign-in cancelled by user", "CANCELLED");
                return;
            }
            if (code == CommonStatusCodes.DEVELOPER_ERROR || code == 10) {
                call.reject(
                    "Google Sign-In configuration error (SHA-1 mismatch for in.localdrivers.app in Firebase Console).",
                    "DEVELOPER_ERROR",
                    e
                );
                return;
            }
            call.reject("Google Sign-In failed (code " + code + "): " + e.getMessage(), "SIGN_IN_FAILED", e);
        }
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve(new JSObject().put("success", true));
            return;
        }

        try {
            CredentialManager credentialManager = CredentialManager.create(activity);
            credentialManager.clearCredentialStateAsync(
                new ClearCredentialStateRequest(),
                null,
                executor,
                new CredentialManagerCallback<Void, ClearCredentialException>() {
                    @Override
                    public void onResult(Void unused) {}

                    @Override
                    public void onError(@NonNull ClearCredentialException e) {
                        Logger.warn(TAG, "clearCredentialStateAsync notice: " + e.getMessage());
                    }
                }
            );
        } catch (Exception ignored) {}

        activity.runOnUiThread(() -> {
            try {
                GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN).build();
                GoogleSignIn.getClient(activity, gso).signOut().addOnCompleteListener(activity, task -> {
                    call.resolve(new JSObject().put("success", true));
                });
            } catch (Exception ex) {
                call.resolve(new JSObject().put("success", true));
            }
        });
    }
}
