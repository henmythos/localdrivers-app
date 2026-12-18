package in.localdrivers.app;

import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Must register custom plugins before super.onCreate initializes the Capacitor Bridge
        registerPlugin(NativePhoneAuthPlugin.class);
        registerPlugin(NativeNotificationsPlugin.class);
        registerPlugin(NativeLocationPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onStart() {
        super.onStart();
        if (this.getBridge() != null && this.getBridge().getWebView() != null) {
            WebView webView = this.getBridge().getWebView();
            WebSettings settings = webView.getSettings();
            settings.setDomStorageEnabled(true);
            settings.setJavaScriptEnabled(true);
            settings.setGeolocationEnabled(true);
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setSupportMultipleWindows(false); // Keep popups & OAuth inside app WebView
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);
            webView.setLayerType(WebView.LAYER_TYPE_HARDWARE, null);
        }
    }
}
