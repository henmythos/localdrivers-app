# Capacitor Bridge Keep Rules
-keep class com.getcapacitor.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keep class in.localdrivers.app.NativeGoogleAuthPlugin { *; }
-keep class in.localdrivers.app.NativeNotificationsPlugin { *; }
-keep class in.localdrivers.app.LocalDriversMessagingService { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod public *;
    @com.getcapacitor.annotation.ActivityCallback *;
    @android.webkit.JavascriptInterface public *;
}

# Android Credential Manager & Google Identity Services Keep Rules
-if class androidx.credentials.CredentialManager
-keep class androidx.credentials.playservices.** { *; }
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
-keep class com.google.android.gms.auth.api.** { *; }

# Preserve Line Number Table for Crash Reporting
-keepattributes SourceFile,LineNumberTable
