package com.gushu.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.TextView;
import android.widget.Toast;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private View offlineLayout;
    private WebView webView;
    private TextView descriptionText;
    private Button retryButton;
    private Handler handler = new Handler(Looper.getMainLooper());
    private boolean isErrorShown = false;
    private boolean isPageLoaded = false;
    private static final int LOAD_TIMEOUT_MS = 15000;
    private long lastReloadTime = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 1. After super.onCreate, the bridge and its WebView are ready
        webView = this.bridge.getWebView();
        
        // CRITICAL: Prevent white flashes by making the WebView itself dark
        webView.setBackgroundColor(getResources().getColor(R.color.splashBackground));

        // 2. Safely find the root view of the activity to overlay our offline layout
        // Capacitor uses its own layout, so we inject directly into the decor view's
        // content
        ViewGroup rootView = (ViewGroup) getWindow().getDecorView().findViewById(android.R.id.content);

        offlineLayout = getLayoutInflater().inflate(R.layout.layout_offline, null);
        rootView.addView(offlineLayout, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        descriptionText = offlineLayout.findViewById(R.id.offline_description);
        retryButton = offlineLayout.findViewById(R.id.btn_retry);

        // 3. Setup Retry Logic
        retryButton.setOnClickListener(v -> {
            android.util.Log.d("Gushu", "Restarting App...");
            if (isNetworkAvailable()) {
                android.content.Intent intent = getBaseContext().getPackageManager()
                        .getLaunchIntentForPackage(getBaseContext().getPackageName());
                if (intent != null) {
                    intent.addFlags(android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP);
                    intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                    intent.addFlags(android.content.Intent.FLAG_ACTIVITY_CLEAR_TASK);
                    startActivity(intent);
                    finish();
                    Runtime.getRuntime().exit(0);
                }
            } else {
                Toast.makeText(this, "No internet connection available.", Toast.LENGTH_SHORT).show();
            }
        });

        // 4. Setup Custom WebView Error Handling
        setupWebView();

        // 5. Setup Connectivity Monitoring (Automatic Recovery)
        registerNetworkCallback();

        // 6. Start Startup Timeout Protection
        startTimeoutTimer();
    }

    private void setupWebView() {
        // Inject our client into the bridge's WebView
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Let the bridge handle its own URLs (capacitor://, http://localhost, etc)
                return bridge.launchIntent(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                
                // CRITICAL: Only consider page loaded if it's the real app URL
                // Ignore about:blank, data: urls, etc.
                if (url == null || url.contains("about:blank") || url.startsWith("data:")) {
                    return;
                }

                isPageLoaded = true;
                if (isErrorShown) {
                    hideOfflineScreen();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    handleHardError(view, "Unable to connect", "Please check your internet connection and try again.");
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                handleHardError(view, "Unable to connect", "Please check your internet connection and try again.");
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request,
                    WebResourceResponse errorResponse) {
                if (request.isForMainFrame() && errorResponse.getStatusCode() >= 400) {
                    handleHardError(view, "Service Unavailable",
                            "The Gushu server is currently unreachable. Please try again later.");
                }
            }

            @Override
            public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler,
                    android.net.http.SslError error) {
                handleHardError(view, "Security Error", "A secure connection to Gushu could not be established.");
                handler.cancel();
            }

            private void handleHardError(WebView view, String title, String desc) {
                isPageLoaded = false;
                runOnUiThread(() -> {
                    showOfflineScreen(title, desc);
                    view.setVisibility(View.INVISIBLE);
                    view.stopLoading();
                    view.loadUrl("about:blank");
                });
            }
        });
    }

    private void startTimeoutTimer() {
        handler.postDelayed(() -> {
            if (!isPageLoaded && !isErrorShown) {
                showOfflineScreen("Unable to connect", "Still trying to connect to Gushu.");
            }
        }, LOAD_TIMEOUT_MS);
    }

    private void showOfflineScreen(String title, String description) {
        if (isErrorShown && title.equals("Unable to connect") && description.contains("Still trying")) {
            return;
        }

        isErrorShown = true;
        isPageLoaded = false;
        runOnUiThread(() -> {
            android.util.Log.d("Gushu", "Showing Offline Screen: " + title);
            
            TextView titleView = offlineLayout.findViewById(R.id.offline_title);
            if (titleView != null) titleView.setText(title);
            if (descriptionText != null) descriptionText.setText(description);
            
            // Ensure the layout is truly at the front and has max elevation
            offlineLayout.bringToFront();
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.LOLLIPOP) {
                offlineLayout.setElevation(100f);
            }
            offlineLayout.setVisibility(View.VISIBLE);
            offlineLayout.setAlpha(1f);
            
            // Force WebView to GONE to ensure the native screen is all that remains
            webView.setVisibility(View.GONE);
        });
    }

    private void hideOfflineScreen() {
        isErrorShown = false;
        runOnUiThread(() -> {
            android.util.Log.d("Gushu", "Hiding Offline Screen");
            offlineLayout.setVisibility(View.GONE);
            webView.setVisibility(View.VISIBLE);
        });
    }

    private void reloadApp() {
        long currentTime = System.currentTimeMillis();
        if (currentTime - lastReloadTime < 2000)
            return;

        lastReloadTime = currentTime;
        isPageLoaded = false;

        runOnUiThread(() -> {
            // Give user immediate feedback
            Toast.makeText(this, "Trying to reconnect... If app does not open even after internet try restarting the app.", Toast.LENGTH_SHORT).show();
            android.util.Log.d("Gushu", "Reloading App...");

            // Ensure WebView is invisible (hiding the old error page) but visible soon
            webView.setVisibility(View.INVISIBLE);

            // Use the bridge's server URL if available, otherwise reload
            String url = bridge.getServerUrl();
            if (url != null) {
                webView.loadUrl(url);
            } else {
                webView.reload();
            }

            startTimeoutTimer();
        });
    }

    private void registerNetworkCallback() {
        ConnectivityManager connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (connectivityManager == null)
            return;

        NetworkRequest networkRequest = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build();

        connectivityManager.registerNetworkCallback(networkRequest, new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                // Connection is back!
                if (isErrorShown) {
                    runOnUiThread(() -> {
                        Toast.makeText(MainActivity.this, "Network detected. Refreshing... If app does not opens try restarting the app.", Toast.LENGTH_SHORT).show();
                    });

                    handler.postDelayed(() -> {
                        if (isNetworkAvailable()) {
                            reloadApp();
                        }
                    }, 1000);
                }
            }
        });
    }

    private boolean isNetworkAvailable() {
        ConnectivityManager connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (connectivityManager == null)
            return false;

        Network network = connectivityManager.getActiveNetwork();
        if (network == null)
            return false;
        NetworkCapabilities capabilities = connectivityManager.getNetworkCapabilities(network);

        // Return true if we have ANY internet capability
        return capabilities != null && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }
}
