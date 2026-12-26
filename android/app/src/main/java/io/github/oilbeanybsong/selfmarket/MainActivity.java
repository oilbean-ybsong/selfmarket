package io.github.oilbeanybsong.selfmarket;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONException;
import org.json.JSONObject;

/** 셀프마켓 웹 화면을 보여주고, 웹 화면의 설치 버튼을 안드로이드 설치 기능과 이어 줍니다. */
public class MainActivity extends Activity implements Installer.Listener {
    static final String HOME = BuildConfig.HOME;
    private static final int PICK_FILES = 1, ALLOW_SOURCE = 2;

    private static long lastCrash;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String[] waiting; // 출처 허용을 기다리는 설치: 이름, 태그, 주소, sha256
    private Object backCallback;
    private Intent confirm; // 앱으로 돌아오면 띄울 설치 확인 창
    private boolean resumed;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.bg));
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener((v, in) -> {
            android.graphics.Insets b = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(b.left, b.top, b.right, b.bottom);
            return WindowInsets.CONSUMED;
        });

        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        // 아래 shouldOverrideUrlLoading이 셀프마켓 밖의 페이지를 막으므로, 이 기능은 우리 화면만 쓸 수 있습니다.
        web.addJavascriptInterface(new Bridge(), "SelfMarketApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (r.getUrl().toString().startsWith(HOME)) return false;
                openOutside(r.getUrl());
                return true;
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) showOffline();
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                // 메모리 부족 등으로 웹 화면만 종료되면 앱이 함께 꺼지지 않게 화면을 새로 엽니다.
                // 열자마자 계속 종료되는 기기에서 끝없이 반복하지는 않습니다.
                long now = SystemClock.elapsedRealtime();
                if (lastCrash != 0 && now - lastCrash < 60000) finish();
                else recreate();
                lastCrash = now;
                return true;
            }

            @Override
            public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
                updateBack();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(pick, PICK_FILES);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        web.setDownloadListener((url, agent, disposition, type, length) -> openOutside(Uri.parse(url)));
        Installer.listener = this;
        web.loadUrl(HOME);
    }

    @Override
    protected void onDestroy() {
        if (Installer.listener == this) Installer.listener = null;
        web.destroy();
        super.onDestroy();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (confirm != null) {
            startActivity(confirm);
            confirm = null;
        }
        // 다른 곳에서 앱을 지우거나 설치하고 돌아왔을 때 버튼을 다시 맞춥니다.
        js("window.onSelfMarketResume && onSelfMarketResume()");
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    private void js(String code) {
        runOnUiThread(() -> { if (!isDestroyed()) web.evaluateJavascript(code, null); });
    }

    private void openOutside(Uri uri) {
        if (!"https".equals(uri.getScheme())) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ignored) {
        }
    }

    private void showOffline() {
        String html = "<meta name=viewport content='width=device-width'><meta name=color-scheme content='light dark'>"
                + "<body style='font:16px sans-serif;text-align:center;padding:30vh 24px 0;word-break:keep-all'>"
                + "<p>화면을 불러오지 못했어요.<br>인터넷 연결을 확인해 주세요.</p><p><a href='" + HOME + "'>다시 시도</a></p>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    /* 뒤로 가기 */
    private void updateBack() {
        if (Build.VERSION.SDK_INT < 33) return;
        boolean need = web.canGoBack();
        if (need && backCallback == null) {
            OnBackInvokedCallback cb = web::goBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb);
            backCallback = cb;
        } else if (!need && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((OnBackInvokedCallback) backCallback);
            backCallback = null;
        }
    }

    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    /* 설치 */
    @Override
    public void onState(String url, String state, int progress, String message) {
        js("window.onSelfMarketInstall && onSelfMarketInstall(" + JSONObject.quote(url) + "," + JSONObject.quote(state)
                + "," + progress + "," + JSONObject.quote(message) + ")");
    }

    @Override
    public void onConfirm(Intent intent) {
        runOnUiThread(() -> {
            // 다른 앱을 보는 동안에는 안드로이드가 확인 창을 막으므로, 돌아왔을 때 띄웁니다.
            if (resumed) startActivity(intent);
            else confirm = intent;
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK_FILES && fileCallback != null) {
            Uri[] picked = null;
            if (result == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    picked = new Uri[clip.getItemCount()];
                    for (int i = 0; i < picked.length; i++) picked[i] = clip.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    picked = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(picked);
            fileCallback = null;
        } else if (request == ALLOW_SOURCE && waiting != null) {
            String[] w = waiting;
            waiting = null;
            if (getPackageManager().canRequestPackageInstalls()) Installer.install(this, w[0], w[1], w[2], w[3]);
            else onState(w[2], "error", -1, "셀프마켓에서 설치하려면 '이 출처의 앱 허용'을 켜 주세요.");
        }
    }

    private final class Bridge {
        @JavascriptInterface
        public String installed() throws JSONException {
            return Installer.installed(MainActivity.this).toString();
        }

        @JavascriptInterface
        public void install(String title, String tag, String url, String sha256) {
            if (!url.startsWith(Installer.FILES)) return;
            runOnUiThread(() -> {
                if (getPackageManager().canRequestPackageInstalls()) {
                    Installer.install(MainActivity.this, title, tag, url, sha256);
                    return;
                }
                waiting = new String[]{title, tag, url, sha256};
                startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())), ALLOW_SOURCE);
            });
        }

        @JavascriptInterface
        public boolean open(String pkg) {
            Intent i = getPackageManager().getLaunchIntentForPackage(pkg);
            if (i == null) return false;
            runOnUiThread(() -> startActivity(i));
            return true;
        }

        @JavascriptInterface
        public void copy(String text) {
            runOnUiThread(() -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("link", text)));
        }
    }
}
