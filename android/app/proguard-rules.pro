# Capacitor Bridge Keep Rules
-keep class com.getcapacitor.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keep class in.localdrivers.app.NativePhoneAuthPlugin { *; }
-keep class in.localdrivers.app.NativeNotificationsPlugin { *; }
-keep class in.localdrivers.app.LocalDriversMessagingService { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod public *;
    @com.getcapacitor.annotation.ActivityCallback *;
    @android.webkit.JavascriptInterface public *;
}

# Preserve Line Number Table for Crash Reporting
-keepattributes SourceFile,LineNumberTable
