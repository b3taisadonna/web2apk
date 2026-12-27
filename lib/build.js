'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { makeIcon } = require('./png');
const { appendStored, listEntries } = require('./zip');
const { getToolchain, ensureKeystore } = require('./toolchain');

const BUILD_ROOT = path.join(__dirname, '..', 'build');

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function javaString(s) {
  return JSON.stringify(String(s));
}

function hexColor(v, fallback) {
  return /^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v) : fallback;
}

// Optionen der lokalen Oberflaeche (server.js).
function normalizeLegacy(rawOpts) {
  const opts = rawOpts && typeof rawOpts === 'object' ? rawOpts : {};
  const mode = opts.mode === 'html' ? 'html' : 'url';
  const appName = String(opts.appName || '').trim();
  const packageName = String(opts.packageName || '').trim();

  if (!appName || appName.length > 60) throw new Error('App-Name fehlt oder ist zu lang (max. 60 Zeichen).');
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(packageName) || packageName.length > 100) {
    throw new Error('Paketname ist ungueltig. Beispiel: com.example.meineseite');
  }

  let url = '';
  let html = null;
  if (mode === 'url') {
    url = String(opts.url || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('URL muss mit http:// oder https:// beginnen.');
  } else {
    html = String(opts.html || '');
    if (!html.trim()) throw new Error('HTML-Inhalt ist leer.');
    if (html.length > 8 * 1024 * 1024) throw new Error('HTML ist zu gross (max. 8 MB).');
  }

  let iconPng = null;
  if (opts.iconDataUrl) {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(opts.iconDataUrl));
    if (!m) throw new Error('Icon muss eine PNG-Datei sein.');
    iconPng = Buffer.from(m[1], 'base64');
    if (iconPng.length > 2 * 1024 * 1024) throw new Error('Icon ist zu gross (max. 2 MB).');
  }

  const color = hexColor(opts.color, '#4f46e5');
  return {
    appName,
    packageName,
    versionName: '1.0.0',
    versionCode: 1,
    url,
    html,
    assetsDir: null,
    offlineHtml: null,
    allowNavigation: null,
    permissions: [],
    fullscreen: !!opts.fullscreen,
    orientation: ['portrait', 'landscape'].includes(opts.orientation) ? opts.orientation : 'auto',
    backgroundColor: color,
    splashColor: color,
    allowCleartext: true,
    iconPng,
    apkName: '',
  };
}

function allowNavigationChecks(list) {
  if (!Array.isArray(list)) return '        return true;\n';
  let out = '';
  for (const raw of list) {
    const p = String(raw).toLowerCase();
    if (p.startsWith('*.')) {
      const d = javaString(p.slice(2));
      out += `        if (host.equals(${d}) || host.endsWith("." + ${d})) return true;\n`;
    } else {
      out += `        if (host.equals(${javaString(p)})) return true;\n`;
    }
  }
  return out + '        return false;\n';
}

function mainActivitySource(n) {
  const urlLiteral = n.url ? javaString(n.url) : '';
  const loadLine = n.url ? `webView.loadUrl(${urlLiteral});` : 'webView.loadUrl("file:///android_asset/index.html");';
  const offline = !!(n.url && n.offlineHtml);

  const jsBridge = offline ? `
        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void retry() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        clearHistoryOnFinish = true;
                        webView.loadUrl(${urlLiteral});
                    }
                });
            }
        }, "Web2Apk");
` : '';

  const offlineCode = offline ? `
            @Override
            public void onPageFinished(WebView view, String url) {
                if (url != null && url.endsWith("/offline.html")) {
                    clearHistoryOnFinish = false;
                    view.clearHistory();
                } else if (clearHistoryOnFinish) {
                    clearHistoryOnFinish = false;
                    view.clearHistory();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    view.loadUrl("file:///android_asset/offline.html");
                }
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                view.loadUrl("file:///android_asset/offline.html");
            }
` : '';

  return `package ${n.packageName};

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private WebView webView;
    private boolean clearHistoryOnFinish = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor(${javaString(n.backgroundColor)}));
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setMediaPlaybackRequiresUserGesture(false);
${jsBridge}
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl().toString());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(url);
            }
${offlineCode}        });

        setContentView(webView);
        if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null) {
            return;
        }
        ${loadLine}
    }

    private static boolean hostAllowed(String host) {
        if (host == null) return false;
        host = host.toLowerCase();
${allowNavigationChecks(n.allowNavigation)}    }

    private boolean handleUrl(String url) {
        if (url.startsWith("file://")) {
            return false;
        }
        if (url.startsWith("http://") || url.startsWith("https://")) {
            if (hostAllowed(Uri.parse(url).getHost())) {
                return false;
            }
            openExternal(url);
            return true;
        }
        openExternal(url);
        return true;
    }

    private void openExternal(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack() && !isOfflinePage()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private boolean isOfflinePage() {
        String current = webView.getUrl();
        return current != null && current.endsWith("/offline.html");
    }

    @Override
    protected void onDestroy() {
        webView.destroy();
        super.onDestroy();
    }
}
`;
}

function run(exe, args, cwd) {
  try {
    execFileSync(exe, args, { cwd, stdio: 'pipe', maxBuffer: 32 * 1024 * 1024 });
  } catch (err) {
    const out = [err.stdout, err.stderr].filter(Boolean).map((b) => b.toString('utf8')).join('\n').trim();
    throw new Error('Befehl fehlgeschlagen: ' + path.basename(exe) + '\n' + (out || err.message));
  }
}

function collectFiles(dir, ext, list = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectFiles(full, ext, list);
    else if (e.name.toLowerCase().endsWith(ext)) list.push(full);
  }
  return list;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, e.name);
    const to = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(from, to);
    else if (e.isFile()) fs.copyFileSync(from, to);
  }
}

function buildNormalized(n) {
  const tc = getToolchain();
  if (!tc.ready) throw new Error('Werkzeuge fehlen: ' + tc.missing.join(', '));

  const signing = n.signing && n.signing.keystore
    ? n.signing
    : { keystore: ensureKeystore(tc), storePass: 'android', keyPass: 'android', alias: 'androiddebugkey' };

  const id = Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  const work = path.join(BUILD_ROOT, id);
  fs.mkdirSync(work, { recursive: true });

  try {
    const pkgPath = path.join(...n.packageName.split('.'));
    const splash = hexColor(n.splashColor, n.backgroundColor);
    const orientationAttr = n.orientation === 'portrait'
      ? ' android:screenOrientation="portrait"'
      : n.orientation === 'landscape'
        ? ' android:screenOrientation="landscape"'
        : '';
    const permissions = ['INTERNET', ...(n.permissions || [])]
      .map((p) => `    <uses-permission android:name="android.permission.${p}" />`)
      .join('\n');

    const manifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${n.packageName}"
    android:versionCode="${n.versionCode}"
    android:versionName="${xmlEscape(n.versionName)}">
${permissions}
    <application
        android:label="@string/app_name"
        android:icon="@mipmap/ic_launcher"
        android:allowBackup="true"
        android:supportsRtl="true"
        android:usesCleartextTraffic="${n.allowCleartext ? 'true' : 'false'}"
        android:theme="@style/AppTheme">
        <activity
            android:name=".MainActivity"
            android:exported="true"${orientationAttr}
            android:configChanges="orientation|screenSize|keyboardHidden|screenLayout">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;

    const strings = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${xmlEscape(n.appName)}</string>
    <color name="app_splash">${splash}</color>
    <style name="AppTheme" parent="@android:style/Theme.NoTitleBar${n.fullscreen ? '.Fullscreen' : ''}">
        <item name="android:windowBackground">@color/app_splash</item>
    </style>
</resources>
`;

    fs.writeFileSync(path.join(work, 'AndroidManifest.xml'), manifest);
    fs.mkdirSync(path.join(work, 'res', 'values'), { recursive: true });
    fs.mkdirSync(path.join(work, 'res', 'mipmap'), { recursive: true });
    fs.writeFileSync(path.join(work, 'res', 'values', 'app.xml'), strings);
    fs.writeFileSync(path.join(work, 'res', 'mipmap', 'ic_launcher.png'), n.iconPng || makeIcon(n.backgroundColor));

    const assetsDir = path.join(work, 'assets');
    let hasAssets = false;
    if (n.assetsDir) {
      copyDir(n.assetsDir, assetsDir);
      hasAssets = true;
    }
    if (n.html != null) {
      fs.mkdirSync(assetsDir, { recursive: true });
      fs.writeFileSync(path.join(assetsDir, 'index.html'), n.html);
      hasAssets = true;
    }
    if (n.offlineHtml) {
      fs.mkdirSync(assetsDir, { recursive: true });
      fs.writeFileSync(path.join(assetsDir, 'offline.html'), n.offlineHtml);
      hasAssets = true;
    }

    const srcDir = path.join(work, 'src', pkgPath);
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'MainActivity.java'), mainActivitySource(n));

    // 1. Ressourcen kompilieren und verlinken
    run(tc.aapt2, ['compile', '--dir', 'res', '-o', 'res.zip'], work);
    const linkArgs = [
      'link',
      '-I', tc.androidJar,
      '--manifest', 'AndroidManifest.xml',
      '-o', 'base.apk',
      '--java', 'gen',
      '--min-sdk-version', '21',
      '--target-sdk-version', '34',
    ];
    if (hasAssets) linkArgs.push('-A', 'assets');
    linkArgs.push('res.zip');
    run(tc.aapt2, linkArgs, work);

    // 2. Java-Quellen kompilieren
    fs.mkdirSync(path.join(work, 'classes'), { recursive: true });
    const javaFiles = collectFiles(path.join(work, 'src'), '.java').concat(collectFiles(path.join(work, 'gen'), '.java'));
    run(tc.javac, [
      '-source', '8',
      '-target', '8',
      '-encoding', 'UTF-8',
      '-Xlint:-options',
      '-classpath', tc.androidJar,
      '-d', 'classes',
      ...javaFiles,
    ], work);

    // 3. Bytecode zu classes.dex wandeln
    fs.mkdirSync(path.join(work, 'dexout'), { recursive: true });
    const classFiles = collectFiles(path.join(work, 'classes'), '.class');
    run(tc.java, [
      '-cp', tc.d8Jar,
      'com.android.tools.r8.D8',
      '--release',
      '--lib', tc.androidJar,
      '--min-api', '21',
      '--output', 'dexout',
      ...classFiles,
    ], work);

    const dex = fs.readFileSync(path.join(work, 'dexout', 'classes.dex'));
    const baseApk = fs.readFileSync(path.join(work, 'base.apk'));
    const withDex = appendStored(baseApk, 'classes.dex', dex);
    if (!listEntries(withDex).includes('classes.dex')) throw new Error('classes.dex wurde nicht eingefuegt.');
    fs.writeFileSync(path.join(work, 'withdex.apk'), withDex);

    // 4. Ausrichten und signieren
    run(tc.zipalign, ['-f', '-p', '4', 'withdex.apk', 'aligned.apk'], work);
    const outApk = path.join(work, 'app.apk');
    run(tc.java, [
      '-jar', tc.apksignerJar,
      'sign',
      '--ks', signing.keystore,
      '--ks-pass', 'pass:' + signing.storePass,
      '--key-pass', 'pass:' + signing.keyPass,
      '--ks-key-alias', signing.alias,
      '--min-sdk-version', '21',
      '--out', outApk,
      path.join(work, 'aligned.apk'),
    ], work);
    run(tc.java, ['-jar', tc.apksignerJar, 'verify', '--verbose', outApk], work);

    const base = String(n.apkName || n.appName).replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'app';
    return { apkPath: outApk, fileName: base + '.apk', workDir: work };
  } catch (err) {
    fs.rmSync(work, { recursive: true, force: true });
    throw err;
  }
}

// Einstieg fuer die lokale Oberflaeche: rohe JSON-Optionen validieren und bauen.
function buildApk(rawOpts) {
  return buildNormalized(normalizeLegacy(rawOpts));
}

module.exports = { buildApk, buildNormalized };
