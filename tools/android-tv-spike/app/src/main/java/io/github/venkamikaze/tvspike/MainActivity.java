// SPDX-License-Identifier: MIT
//
// Android TV spike: can a plain WebView run the browser ports (OpenOMF, yquake2-browser, ...) on an NVIDIA Shield, and
// how does a TV remote or a gamepad reach the page? (tools/android-tv-spike/README.md)
//
// One full-screen WebView. The pages in assets/www (a launcher, a diagnostics page) and the bundled OpenOMF site are
// served at https://appassets.androidplatform.net/ by shouldInterceptRequest, so they have a secure origin (IndexedDB,
// WebAssembly streaming, WebTransport) without a server. Every key and gamepad event the activity sees is logged to
// logcat (adb logcat -s TvSpike) and to the page that asks for it (diag.html), and an optional remap turns gamepad
// buttons and sticks into the keys OpenOMF's player 1 uses, in one of two ways, so the test shows which one the game
// takes: "native" (a synthesized Android KeyEvent into the WebView) or "js" (a DOM KeyboardEvent dispatched in the
// page).
package io.github.venkamikaze.tvspike;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.UiModeManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ConfigurationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.AssetFileDescriptor;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import android.view.InputDevice;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {
    static final String TAG = "TvSpike";
    static final String ORIGIN = "https://appassets.androidplatform.net";
    static final String LAUNCHER = ORIGIN + "/launcher.html";
    static final long BACK_HOLD_MS = 800;

    private WebView web;
    private FrameLayout root;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private SharedPreferences prefs;
    private volatile String currentUrl = "";

    // Back: a short press is Escape in a game, "back to the launcher" on the diagnostics page, "leave" on the launcher;
    // a hold of BACK_HOLD_MS returns to the launcher from anywhere.
    private long backDownAt = -1;
    private boolean backHoldFired;

    // The stick and hat state the remap last turned into arrow keys: -1, 0 or +1 per axis.
    private int stickX, stickY;
    // the same for moving the focus on our pages
    private int navX, navY;
    private long lastMotionLog;
    private final Map<String, Float> lastAxes = new HashMap<>();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("spike", MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        immersive();

        WebView.setWebContentsDebuggingEnabled(true); // chrome://inspect from a computer on the same adb connection
        root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // a relay on the LAN as ws://HOST:PORT/vnet from the https page; a spike, not a product
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " TvSpike/" + BuildConfig.VERSION_NAME);

        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.addJavascriptInterface(new Bridge(), "AndroidSpike");
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        web.requestFocus();

        Log.i(TAG, "start: " + deviceSummary());
        handleIntent(getIntent(), true);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent, false);
    }

    // adb shell am start -n io.github.venkamikaze.tvspike/.MainActivity --es url URL --es relay WSURL --es remap MODE
    private void handleIntent(Intent intent, boolean first) {
        String relay = intent != null ? intent.getStringExtra("relay") : null;
        if (relay != null) { prefs.edit().putString("relay", relay).apply(); }
        String remap = intent != null ? intent.getStringExtra("remap") : null;
        if (remap != null) { prefs.edit().putString("remap", remap).apply(); }
        String url = intent != null ? intent.getStringExtra("url") : null;
        if (url != null && !url.isEmpty()) {
            web.loadUrl(url.startsWith("/") ? ORIGIN + url : url);
        } else if (first) {
            web.loadUrl(LAUNCHER);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) { immersive(); }
    }

    @SuppressWarnings("deprecation")
    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    protected void onPause() { super.onPause(); web.onPause(); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); immersive(); }

    @Override
    protected void onDestroy() { web.destroy(); super.onDestroy(); }

    // ---- Where the page is -------------------------------------------------------------------------------------

    private boolean onOurPages() { return currentUrl.startsWith(ORIGIN + "/"); }

    private boolean onLauncher() { return currentUrl.startsWith(LAUNCHER); }

    private boolean onDiag() { return currentUrl.startsWith(ORIGIN + "/diag.html"); }

    // a game: the bundled OpenOMF, or any page the launcher opened that is not ours
    private boolean inGame() { return !onLauncher() && !onDiag(); }

    private String remapMode() { return prefs.getString("remap", "native"); }

    // ---- Keys --------------------------------------------------------------------------------------------------

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        logKey(e);

        if (code == KeyEvent.KEYCODE_BACK) {
            // In a game, a Back that Android made from a key the page left unhandled is dropped. Our own Escape (sent
            // for Back below) comes back that way when the WebView does not consume it, and taken as Back it would
            // send Escape again, for ever: 0.3 did that, about 110 times a second, after one press of the DS4's
            // Share, and the game then took every Start for a held key.
            if (inGame() && (e.getFlags() & KeyEvent.FLAG_FALLBACK) != 0) {
                if (e.getAction() == KeyEvent.ACTION_UP) { Log.i(TAG, "fallback Back dropped (a game's unhandled key)"); }
                return true;
            }
            return handleBack(e);
        }

        if (!inGame()) {
            // Our own pages: the activity moves the focus itself (window.spikeNav in spike.js), so that the remote and
            // a gamepad work there whatever the WebView makes of their keys. B is Back here. The event still goes to
            // the WebView afterwards, so that the diagnostics see what the WebView does by itself.
            if (code == KeyEvent.KEYCODE_BUTTON_B) { return handleBack(e); }
            String nav = navFor(code);
            boolean fallback = (e.getFlags() & KeyEvent.FLAG_FALLBACK) != 0; // the original key moved already
            if (nav != null && !fallback && e.getAction() == KeyEvent.ACTION_DOWN
                    && (e.getRepeatCount() == 0 || !"select".equals(nav))) {
                nav(nav);
            }
            return super.dispatchKeyEvent(e);
        }

        if (inGame() && !"off".equals(remapMode())) {
            Target t = KEYMAP.get(code);
            if (t != null) { return inject(e, t.keyCode, t.scanCode, t.meta, remapMode()); }
        }
        return super.dispatchKeyEvent(e);
    }

    private static String navFor(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_UP: return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "right";
            case KeyEvent.KEYCODE_DPAD_CENTER: case KeyEvent.KEYCODE_ENTER: case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_BUTTON_A: case KeyEvent.KEYCODE_BUTTON_SELECT: return "select";
            default: return null;
        }
    }

    private void nav(String what) {
        Log.i(TAG, "nav " + what);
        web.evaluateJavascript("window.spikeNav&&window.spikeNav(" + JSONObject.quote(what) + ")", null);
    }

    // To the launcher; from the diagnostics page, after it has saved its report.
    private void toLauncher() {
        if (onDiag()) {
            web.evaluateJavascript("window.spikeSave?window.spikeSave('saved on leaving the page'):''",
                    v -> web.loadUrl(LAUNCHER));
        } else {
            web.loadUrl(LAUNCHER);
        }
    }

    private boolean handleBack(KeyEvent e) {
        if (e.getAction() == KeyEvent.ACTION_DOWN) {
            if (e.getRepeatCount() == 0) { backDownAt = e.getDownTime(); backHoldFired = false; }
            if (!backHoldFired && e.getEventTime() - backDownAt >= BACK_HOLD_MS) {
                backHoldFired = true;
                Log.i(TAG, "Back held: to the launcher");
                toLauncher();
            }
            return true;
        }
        if (e.getAction() == KeyEvent.ACTION_UP) {
            boolean wasHold = backHoldFired || (backDownAt >= 0 && e.getEventTime() - backDownAt >= BACK_HOLD_MS);
            backDownAt = -1;
            if (wasHold) {
                if (!backHoldFired) { toLauncher(); }
                backHoldFired = false;
                return true;
            }
            if (onLauncher()) {
                finish();
            } else if (onDiag()) {
                toLauncher();
            } else {
                // Escape in the game (its menus' "back"): down and up now, by the remap's way, or native when it is off
                String how = "js".equals(remapMode()) ? "js" : "native";
                long t = SystemClock.uptimeMillis();
                sendKey(KeyEvent.ACTION_DOWN, t, t, KeyEvent.KEYCODE_ESCAPE, 1, 0, 0, how);
                sendKey(KeyEvent.ACTION_UP, t, t + 1, KeyEvent.KEYCODE_ESCAPE, 1, 0, 0, how);
            }
            return true;
        }
        return true;
    }

    // A key of the remap, for an event of the gamepad or remote: the same action and timing, another key.
    private boolean inject(KeyEvent from, int keyCode, int scanCode, int meta, String how) {
        if (from.getAction() == KeyEvent.ACTION_MULTIPLE) { return true; }
        sendKey(from.getAction(), from.getDownTime(), from.getEventTime(), keyCode, scanCode, meta,
                from.getRepeatCount(), how);
        return true;
    }

    private void sendKey(int action, long downTime, long eventTime, int keyCode, int scanCode, int meta, int repeat,
                         String how) {
        if ("js".equals(how)) {
            DomKey d = DOMKEYS.get(keyCode);
            if (d == null) { return; }
            String type = action == KeyEvent.ACTION_DOWN ? "keydown" : "keyup";
            String js = "(function(t,k,c,kc,l,r){var e=new KeyboardEvent(t,{key:k,code:c,location:l,repeat:r,"
                    + "shiftKey:c==='ShiftRight'&&t==='keydown',bubbles:true,cancelable:true,composed:true});"
                    + "try{Object.defineProperty(e,'keyCode',{get:function(){return kc}});"
                    + "Object.defineProperty(e,'which',{get:function(){return kc}});}catch(x){}"
                    + "var el=document.activeElement;if(!el||el===document.body){el=document.querySelector('canvas')||document.body;}"
                    + "el.dispatchEvent(e);})(" + JSONObject.quote(type) + "," + JSONObject.quote(d.key) + ","
                    + JSONObject.quote(d.code) + "," + d.keyCode + "," + d.location + "," + (repeat > 0) + ")";
            web.evaluateJavascript(js, null);
            emit("inject", "{\"how\":\"js\",\"type\":" + JSONObject.quote(type) + ",\"code\":"
                    + JSONObject.quote(d.code) + "}");
        } else {
            KeyEvent k = new KeyEvent(downTime, eventTime, action, keyCode, repeat, meta,
                    KeyCharacterMap.VIRTUAL_KEYBOARD, scanCode, KeyEvent.FLAG_FROM_SYSTEM, InputDevice.SOURCE_KEYBOARD);
            web.dispatchKeyEvent(k);
            emit("inject", "{\"how\":\"native\",\"action\":" + action + ",\"keyCode\":" + JSONObject.quote(
                    KeyEvent.keyCodeToString(keyCode)) + ",\"scanCode\":" + scanCode + "}");
        }
    }

    private void logKey(KeyEvent e) {
        try {
            JSONObject o = new JSONObject();
            o.put("action", e.getAction() == KeyEvent.ACTION_DOWN ? "down" : e.getAction() == KeyEvent.ACTION_UP ? "up"
                    : "multiple");
            o.put("keyCode", KeyEvent.keyCodeToString(e.getKeyCode()));
            o.put("scanCode", e.getScanCode());
            o.put("repeat", e.getRepeatCount());
            o.put("meta", Integer.toHexString(e.getMetaState()));
            o.put("flags", Integer.toHexString(e.getFlags()));
            o.put("fallback", (e.getFlags() & KeyEvent.FLAG_FALLBACK) != 0);
            o.put("source", sources(e.getSource()));
            InputDevice d = e.getDevice();
            o.put("device", d != null ? d.getName() : "none");
            if (e.getRepeatCount() < 2) { Log.i(TAG, "key " + o); }
            emit("key", o.toString());
        } catch (JSONException ignored) {
        }
    }

    // ---- Sticks and hats ---------------------------------------------------------------------------------------

    private static final int[] AXES = {MotionEvent.AXIS_X, MotionEvent.AXIS_Y, MotionEvent.AXIS_Z, MotionEvent.AXIS_RZ,
            MotionEvent.AXIS_HAT_X, MotionEvent.AXIS_HAT_Y, MotionEvent.AXIS_LTRIGGER, MotionEvent.AXIS_RTRIGGER,
            MotionEvent.AXIS_BRAKE, MotionEvent.AXIS_GAS};

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent e) {
        boolean joystick = (e.getSource() & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
                && e.getAction() == MotionEvent.ACTION_MOVE;
        if (joystick) { logMotion(e); }
        if (joystick && !inGame()) {
            // a pad's D-pad (often a hat, as on a DualShock 4) and left stick move the focus on our pages; the event
            // still goes on to the WebView (its Gamepad API)
            float x = e.getAxisValue(MotionEvent.AXIS_X), y = e.getAxisValue(MotionEvent.AXIS_Y);
            float hx = e.getAxisValue(MotionEvent.AXIS_HAT_X), hy = e.getAxisValue(MotionEvent.AXIS_HAT_Y);
            int nx = dir(Math.abs(hx) > Math.abs(x) ? hx : x), ny = dir(Math.abs(hy) > Math.abs(y) ? hy : y);
            if (nx != navX) { if (nx != 0) { nav(nx < 0 ? "left" : "right"); } navX = nx; }
            if (ny != navY) { if (ny != 0) { nav(ny < 0 ? "up" : "down"); } navY = ny; }
            return super.dispatchGenericMotionEvent(e);
        }
        if (joystick && inGame()) {
            if (!"off".equals(remapMode())) {
                float x = e.getAxisValue(MotionEvent.AXIS_X), y = e.getAxisValue(MotionEvent.AXIS_Y);
                float hx = e.getAxisValue(MotionEvent.AXIS_HAT_X), hy = e.getAxisValue(MotionEvent.AXIS_HAT_Y);
                int nx = dir(Math.abs(hx) > Math.abs(x) ? hx : x), ny = dir(Math.abs(hy) > Math.abs(y) ? hy : y);
                if (nx != stickX) {
                    arrow(stickX, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.ACTION_UP);
                    arrow(nx, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.ACTION_DOWN);
                    stickX = nx;
                }
                if (ny != stickY) {
                    arrow(stickY, KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.ACTION_UP);
                    arrow(ny, KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.ACTION_DOWN);
                    stickY = ny;
                }
                return true; // no DPAD keys synthesized from the stick by the framework as well
            }
        }
        return super.dispatchGenericMotionEvent(e);
    }

    private static int dir(float v) { return v <= -0.5f ? -1 : v >= 0.5f ? 1 : 0; }

    private void arrow(int d, int neg, int pos, int action) {
        if (d == 0) { return; }
        Target t = KEYMAP.get(d < 0 ? neg : pos);
        long now = SystemClock.uptimeMillis();
        sendKey(action, now, now, t.keyCode, t.scanCode, 0, 0, remapMode());
    }

    private void logMotion(MotionEvent e) {
        try {
            JSONObject axes = new JSONObject();
            boolean changed = false;
            for (int a : AXES) {
                InputDevice d = e.getDevice();
                if (d != null && d.getMotionRange(a, e.getSource()) == null) { continue; }
                float v = Math.round(e.getAxisValue(a) * 100) / 100f;
                String name = MotionEvent.axisToString(a);
                Float last = lastAxes.get(name);
                if (last == null || Math.abs(last - v) >= 0.1f || (v == 0 && last != 0)) { changed = true; }
                lastAxes.put(name, v);
                axes.put(name, v);
            }
            long now = SystemClock.uptimeMillis();
            if (!changed && now - lastMotionLog < 1000) { return; }
            lastMotionLog = now;
            JSONObject o = new JSONObject();
            o.put("axes", axes);
            o.put("source", sources(e.getSource()));
            InputDevice d = e.getDevice();
            o.put("device", d != null ? d.getName() : "none");
            Log.i(TAG, "motion " + o);
            emit("motion", o.toString());
        } catch (JSONException ignored) {
        }
    }

    // ---- To the page -------------------------------------------------------------------------------------------

    // diag.html defines window.spikeNative(kind, event); in a game this would only cost time
    private void emit(String kind, String json) {
        if (!onDiag()) { return; }
        web.evaluateJavascript("window.spikeNative&&window.spikeNative(" + JSONObject.quote(kind) + "," + json + ")",
                null);
    }

    // ---- The pages: assets/www at https://appassets.androidplatform.net/ ---------------------------------------

    private class Client extends WebViewClient {
        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            currentUrl = url != null ? url : "";
            stickX = stickY = navX = navY = 0;
            Log.i(TAG, "page " + currentUrl);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (customView == null) { web.requestFocus(); } // keys reach the page even if nothing had the focus
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            currentUrl = url != null ? url : "";
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!"https".equals(u.getScheme()) || !"appassets.androidplatform.net".equals(u.getHost())) { return null; }
            String path = u.getPath() == null ? "/" : u.getPath();
            if (path.endsWith("/")) { path += "index.html"; }
            if (path.contains("..")) { return status(400, "Bad Request"); }
            String asset = "www" + path;
            try {
                if (path.equals("/openomf/config.js")) { return configJs(asset); }
                return file(asset, mime(path));
            } catch (IOException ex) {
                Log.w(TAG, "404 " + path);
                return status(404, "Not Found");
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            return false; // every link stays in the WebView
        }
    }

    private WebResourceResponse file(String asset, String mime) throws IOException {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        InputStream in;
        try {
            // stored uncompressed (noCompress in build.gradle): a length the page's progress can use
            AssetFileDescriptor fd = getAssets().openFd(asset);
            h.put("Content-Length", Long.toString(fd.getLength()));
            in = fd.createInputStream();
        } catch (IOException compressed) {
            byte[] b = readAll(getAssets().open(asset));
            h.put("Content-Length", Integer.toString(b.length));
            in = new ByteArrayInputStream(b);
        }
        return new WebResourceResponse(mime, mime.startsWith("text/") ? "utf-8" : null, 200, "OK", h, in);
    }

    // The relay set in the launcher (or by an intent's "relay") goes into the bundled site's config.js. The relay must
    // list https://appassets.androidplatform.net in its -origins. The page's layout is always 'fill' here: the picture
    // fills the screen with nothing of the page around it (a TV has no use for the page's header, help or buttons).
    private WebResourceResponse configJs(String asset) throws IOException {
        String js = new String(readAll(getAssets().open(asset)), StandardCharsets.UTF_8);
        js = js.replaceFirst("layout: 'page'", "layout: 'fill'");
        String relay = prefs.getString("relay", "");
        if (!relay.isEmpty()) {
            js = js.replaceFirst("relay: ''", "relay: " + JSONObject.quote(relay).replace("$", "\\$"));
            Log.i(TAG, "config.js relay " + relay);
        }
        byte[] b = js.getBytes(StandardCharsets.UTF_8);
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        return new WebResourceResponse("text/javascript", "utf-8", 200, "OK", h, new ByteArrayInputStream(b));
    }

    private static WebResourceResponse status(int code, String why) {
        return new WebResourceResponse("text/plain", "utf-8", code, why, new HashMap<String, String>(),
                new ByteArrayInputStream((code + " " + why + "\n").getBytes(StandardCharsets.UTF_8)));
    }

    private static byte[] readAll(InputStream in) throws IOException {
        try (InputStream i = in) {
            ByteArrayOutputStream o = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            for (int n; (n = i.read(buf)) > 0; ) { o.write(buf, 0, n); }
            return o.toByteArray();
        }
    }

    static String mime(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        int dot = p.lastIndexOf('.');
        switch (dot < 0 ? "" : p.substring(dot + 1)) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "wasm": return "application/wasm";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            case "zip": return "application/zip";
            case "txt": return "text/plain";
            default: return "application/octet-stream"; // .data and the rest
        }
    }

    // ---- Full screen from the page (element.requestFullscreen) -------------------------------------------------

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            Log.i(TAG, "console." + m.messageLevel().name().toLowerCase(Locale.ROOT) + ": " + m.message() + " ("
                    + m.sourceId() + ":" + m.lineNumber() + ")");
            return true;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) { callback.onCustomViewHidden(); return; }
            customView = view;
            customViewCallback = callback;
            root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT));
            view.requestFocus();
            Log.i(TAG, "page full screen on");
        }

        @Override
        public void onHideCustomView() {
            if (customView == null) { return; }
            root.removeView(customView);
            customView = null;
            if (customViewCallback != null) { customViewCallback.onCustomViewHidden(); }
            customViewCallback = null;
            web.requestFocus();
            Log.i(TAG, "page full screen off");
        }
    }

    // ---- window.AndroidSpike: for our own pages only -----------------------------------------------------------

    private class Bridge {
        private boolean ours() {
            if (onOurPages() && !currentUrl.startsWith(ORIGIN + "/openomf/")) { return true; }
            Log.w(TAG, "AndroidSpike refused for " + currentUrl);
            return false;
        }

        @JavascriptInterface
        public String info() {
            if (!ours()) { return "{}"; }
            try { return deviceInfo().toString(); } catch (Exception ex) { return "{\"error\":" + JSONObject.quote(
                    String.valueOf(ex)) + "}"; }
        }

        @JavascriptInterface
        public String getPref(String key) { return ours() ? prefs.getString(key, "") : ""; }

        @JavascriptInterface
        public void setPref(String key, String value) {
            if (ours()) { prefs.edit().putString(key, value == null ? "" : value).apply(); }
        }

        @JavascriptInterface
        public String getRemap() { return remapMode(); }

        @JavascriptInterface
        public void setRemap(String mode) {
            if (ours() && ("off".equals(mode) || "native".equals(mode) || "js".equals(mode))) {
                prefs.edit().putString("remap", mode).apply();
                Log.i(TAG, "remap " + mode);
            }
        }

        @JavascriptInterface
        public void openUrl(final String url) {
            if (!ours()) { return; }
            runOnUiThread(() -> web.loadUrl(url.startsWith("/") ? ORIGIN + url : url));
        }

        @JavascriptInterface
        public void exit() { if (ours()) { runOnUiThread(MainActivity.this::finish); } }

        @JavascriptInterface
        public String saveReport(String json) { return writeReport(json, true); }

        // the diagnostics page's saves every few seconds: to the file, not to logcat
        @JavascriptInterface
        public String saveReportQuietly(String json) { return writeReport(json, false); }

        private String writeReport(String json, boolean toLog) {
            if (!ours()) { return ""; }
            File dir = getExternalFilesDir(null);
            if (dir == null) { dir = getFilesDir(); }
            File f = new File(dir, "spike-report.json");
            try (FileOutputStream o = new FileOutputStream(f)) {
                o.write(json.getBytes(StandardCharsets.UTF_8));
            } catch (IOException ex) {
                Log.e(TAG, "report not saved: " + ex);
                return "";
            }
            if (!toLog) { return f.getAbsolutePath(); }
            Log.i(TAG, "report saved to " + f.getAbsolutePath() + " (" + json.length() + " chars)");
            for (int i = 0; i < json.length(); i += 3000) {
                Log.i(TAG, "report[" + (i / 3000) + "] " + json.substring(i, Math.min(json.length(), i + 3000)));
            }
            return f.getAbsolutePath();
        }
    }

    // ---- The device --------------------------------------------------------------------------------------------

    private String deviceSummary() {
        return Build.MANUFACTURER + " " + Build.MODEL + " (" + Build.DEVICE + "), Android " + Build.VERSION.RELEASE
                + " API " + Build.VERSION.SDK_INT + ", WebView " + webViewVersion();
    }

    private String webViewVersion() {
        if (Build.VERSION.SDK_INT >= 26) {
            PackageInfo p = WebView.getCurrentWebViewPackage();
            if (p != null) { return p.packageName + " " + p.versionName; }
        }
        return "unknown";
    }

    @SuppressWarnings("deprecation")
    private JSONObject deviceInfo() throws JSONException {
        JSONObject o = new JSONObject();
        o.put("manufacturer", Build.MANUFACTURER);
        o.put("model", Build.MODEL);
        o.put("device", Build.DEVICE);
        o.put("product", Build.PRODUCT);
        o.put("hardware", Build.HARDWARE);
        o.put("android", Build.VERSION.RELEASE);
        o.put("sdk", Build.VERSION.SDK_INT);
        o.put("abis", new JSONArray(Build.SUPPORTED_ABIS));
        o.put("abis32", new JSONArray(Build.SUPPORTED_32_BIT_ABIS));
        o.put("abis64", new JSONArray(Build.SUPPORTED_64_BIT_ABIS));
        o.put("webview", webViewVersion());
        o.put("app", BuildConfig.VERSION_NAME);

        UiModeManager ui = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        o.put("television", ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION);
        PackageManager pm = getPackageManager();
        o.put("leanback", pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK));
        o.put("touchscreen", pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN));

        ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        o.put("memTotalMB", mi.totalMem / (1024 * 1024));
        o.put("memAvailMB", mi.availMem / (1024 * 1024));
        o.put("memoryClassMB", am.getMemoryClass());
        o.put("largeMemoryClassMB", am.getLargeMemoryClass());
        ConfigurationInfo ci = am.getDeviceConfigurationInfo();
        o.put("glesVersion", ci.getGlEsVersion());

        Display d = getWindowManager().getDefaultDisplay();
        DisplayMetrics dm = new DisplayMetrics();
        d.getRealMetrics(dm);
        JSONObject disp = new JSONObject();
        disp.put("width", dm.widthPixels);
        disp.put("height", dm.heightPixels);
        disp.put("density", dm.density);
        disp.put("densityDpi", dm.densityDpi);
        disp.put("refreshRate", d.getRefreshRate());
        Display.Mode m = d.getMode();
        disp.put("mode", m.getPhysicalWidth() + "x" + m.getPhysicalHeight() + "@" + m.getRefreshRate());
        JSONArray modes = new JSONArray();
        for (Display.Mode sm : d.getSupportedModes()) {
            modes.put(sm.getPhysicalWidth() + "x" + sm.getPhysicalHeight() + "@" + sm.getRefreshRate());
        }
        disp.put("modes", modes);
        o.put("display", disp);

        JSONArray devs = new JSONArray();
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice dev = InputDevice.getDevice(id);
            if (dev == null) { continue; }
            JSONObject j = new JSONObject();
            j.put("id", id);
            j.put("name", dev.getName());
            j.put("vendor", String.format(Locale.ROOT, "%04x", dev.getVendorId()));
            j.put("product", String.format(Locale.ROOT, "%04x", dev.getProductId()));
            j.put("sources", sources(dev.getSources()));
            j.put("virtual", dev.isVirtual());
            j.put("external", Build.VERSION.SDK_INT >= 29 && dev.isExternal());
            j.put("keyboardType", dev.getKeyboardType());
            JSONArray axes = new JSONArray();
            for (InputDevice.MotionRange r : dev.getMotionRanges()) {
                String a = MotionEvent.axisToString(r.getAxis());
                if (!axes.toString().contains("\"" + a + "\"")) { axes.put(a); }
            }
            j.put("axes", axes);
            devs.put(j);
        }
        o.put("inputDevices", devs);
        o.put("remap", remapMode());
        o.put("relay", prefs.getString("relay", ""));
        return o;
    }

    private static String sources(int s) {
        StringBuilder b = new StringBuilder();
        int[] bits = {InputDevice.SOURCE_KEYBOARD, InputDevice.SOURCE_DPAD, InputDevice.SOURCE_GAMEPAD,
                InputDevice.SOURCE_JOYSTICK, InputDevice.SOURCE_MOUSE, InputDevice.SOURCE_TOUCHSCREEN,
                InputDevice.SOURCE_TOUCHPAD, InputDevice.SOURCE_STYLUS, InputDevice.SOURCE_TRACKBALL};
        String[] names = {"keyboard", "dpad", "gamepad", "joystick", "mouse", "touchscreen", "touchpad", "stylus",
                "trackball"};
        for (int i = 0; i < bits.length; i++) {
            if ((s & bits[i]) == bits[i]) { b.append(b.length() > 0 ? "|" : "").append(names[i]); }
        }
        return b.length() > 0 ? b.toString() : "0x" + Integer.toHexString(s);
    }

    // ---- The remap: OpenOMF's player 1 keys (arrows, Return punch, Right Shift kick, Escape menu, F11 full screen) --

    static final class Target {
        final int keyCode, scanCode, meta;
        Target(int keyCode, int scanCode, int meta) { this.keyCode = keyCode; this.scanCode = scanCode; this.meta = meta; }
    }

    static final class DomKey {
        final String key, code;
        final int keyCode, location;
        DomKey(String key, String code, int keyCode, int location) {
            this.key = key; this.code = code; this.keyCode = keyCode; this.location = location;
        }
    }

    // Android key -> the keyboard key, with its Linux evdev scan code (which Chromium on Android turns into the DOM
    // code; SDL's Emscripten backend reads the code first).
    static final Map<Integer, Target> KEYMAP = new HashMap<>();
    static final Map<Integer, DomKey> DOMKEYS = new HashMap<>();

    static {
        Target up = new Target(KeyEvent.KEYCODE_DPAD_UP, 103, 0);
        Target down = new Target(KeyEvent.KEYCODE_DPAD_DOWN, 108, 0);
        Target left = new Target(KeyEvent.KEYCODE_DPAD_LEFT, 105, 0);
        Target right = new Target(KeyEvent.KEYCODE_DPAD_RIGHT, 106, 0);
        Target enter = new Target(KeyEvent.KEYCODE_ENTER, 28, 0);
        Target shift = new Target(KeyEvent.KEYCODE_SHIFT_RIGHT, 54, KeyEvent.META_SHIFT_ON | KeyEvent.META_SHIFT_RIGHT_ON);
        Target esc = new Target(KeyEvent.KEYCODE_ESCAPE, 1, 0);
        Target f11 = new Target(KeyEvent.KEYCODE_F11, 87, 0);
        KEYMAP.put(KeyEvent.KEYCODE_DPAD_UP, up);
        KEYMAP.put(KeyEvent.KEYCODE_DPAD_DOWN, down);
        KEYMAP.put(KeyEvent.KEYCODE_DPAD_LEFT, left);
        KEYMAP.put(KeyEvent.KEYCODE_DPAD_RIGHT, right);
        KEYMAP.put(KeyEvent.KEYCODE_DPAD_CENTER, enter);
        KEYMAP.put(KeyEvent.KEYCODE_BUTTON_A, enter);       // punch (and "select" in the menus)
        KEYMAP.put(KeyEvent.KEYCODE_BUTTON_X, enter);
        KEYMAP.put(KeyEvent.KEYCODE_BUTTON_B, shift);       // kick
        KEYMAP.put(KeyEvent.KEYCODE_BUTTON_Y, shift);
        KEYMAP.put(KeyEvent.KEYCODE_BUTTON_START, esc);     // the game's menu
        KEYMAP.put(KeyEvent.KEYCODE_MENU, esc);
        KEYMAP.put(KeyEvent.KEYCODE_BUTTON_SELECT, f11);    // the page's full screen
        KEYMAP.put(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, f11);

        DOMKEYS.put(KeyEvent.KEYCODE_DPAD_UP, new DomKey("ArrowUp", "ArrowUp", 38, 0));
        DOMKEYS.put(KeyEvent.KEYCODE_DPAD_DOWN, new DomKey("ArrowDown", "ArrowDown", 40, 0));
        DOMKEYS.put(KeyEvent.KEYCODE_DPAD_LEFT, new DomKey("ArrowLeft", "ArrowLeft", 37, 0));
        DOMKEYS.put(KeyEvent.KEYCODE_DPAD_RIGHT, new DomKey("ArrowRight", "ArrowRight", 39, 0));
        DOMKEYS.put(KeyEvent.KEYCODE_ENTER, new DomKey("Enter", "Enter", 13, 0));
        DOMKEYS.put(KeyEvent.KEYCODE_SHIFT_RIGHT, new DomKey("Shift", "ShiftRight", 16, 2));
        DOMKEYS.put(KeyEvent.KEYCODE_ESCAPE, new DomKey("Escape", "Escape", 27, 0));
        DOMKEYS.put(KeyEvent.KEYCODE_F11, new DomKey("F11", "F11", 122, 0));
    }
}
