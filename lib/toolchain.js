'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const TC_ROOT = path.join(__dirname, '..', 'toolchain');
const EXE = process.platform === 'win32' ? '.exe' : '';

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function findDir(root, predicate) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const full = path.join(root, e.name);
    if (predicate(full)) return full;
  }
  return null;
}

function findFile(root, name, depth = 3) {
  if (depth < 0) return null;
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isFile() && e.name.toLowerCase() === name) return full;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findFile(path.join(root, e.name), name, depth - 1);
    if (hit) return hit;
  }
  return null;
}

function newest(dir, filter) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const ok = names.filter((n) => filter(path.join(dir, n)));
  if (!ok.length) return null;
  const weight = (s) => s.split(/[^0-9]+/).filter(Boolean).map(Number);
  ok.sort((a, b) => {
    const x = weight(a);
    const y = weight(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d;
    }
    return a.localeCompare(b);
  });
  return path.join(dir, ok[ok.length - 1]);
}

function tools(jdkDir, buildToolsDir, androidJar) {
  return {
    ready: true,
    missing: [],
    java: jdkDir ? path.join(jdkDir, 'bin', 'java' + EXE) : 'java',
    javac: jdkDir ? path.join(jdkDir, 'bin', 'javac' + EXE) : 'javac',
    keytool: jdkDir ? path.join(jdkDir, 'bin', 'keytool' + EXE) : 'keytool',
    aapt2: path.join(buildToolsDir, 'aapt2' + EXE),
    zipalign: path.join(buildToolsDir, 'zipalign' + EXE),
    d8Jar: path.join(buildToolsDir, 'lib', 'd8.jar'),
    apksignerJar: path.join(buildToolsDir, 'lib', 'apksigner.jar'),
    androidJar,
    keystore: path.join(TC_ROOT, 'debug.keystore'),
  };
}

// Sucht Werkzeuge im Projekt (toolchain/) oder im Android SDK (ANDROID_HOME / ANDROID_SDK_ROOT).
function getToolchain() {
  const missing = [];
  const jdkDir = exists(TC_ROOT)
    ? findDir(TC_ROOT, (d) => exists(path.join(d, 'bin', 'javac' + EXE)) && exists(path.join(d, 'bin', 'java' + EXE)))
    : null;
  const buildToolsDir = exists(TC_ROOT) ? findDir(TC_ROOT, (d) => exists(path.join(d, 'aapt2' + EXE))) : null;
  const androidJar = exists(TC_ROOT) ? findFile(TC_ROOT, 'android.jar') : null;
  if (jdkDir && buildToolsDir && androidJar) return tools(jdkDir, buildToolsDir, androidJar);

  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (sdk) {
    const bt = newest(path.join(sdk, 'build-tools'), (d) =>
      exists(path.join(d, 'aapt2' + EXE)) &&
      exists(path.join(d, 'zipalign' + EXE)) &&
      exists(path.join(d, 'lib', 'd8.jar')) &&
      exists(path.join(d, 'lib', 'apksigner.jar')));
    const platform = newest(path.join(sdk, 'platforms'), (d) => exists(path.join(d, 'android.jar')));
    const jdk = process.env.JAVA_HOME && exists(path.join(process.env.JAVA_HOME, 'bin', 'javac' + EXE)) ? process.env.JAVA_HOME : null;
    if (bt && platform && (jdk || exists('/usr/bin/javac') || process.env.JAVA_HOME)) {
      return tools(jdk, bt, path.join(platform, 'android.jar'));
    }
  }

  if (!jdkDir) missing.push('JDK (bin/javac)');
  if (!buildToolsDir) missing.push('Android build-tools (aapt2)');
  if (!androidJar) missing.push('android.jar (platform)');
  return { ready: false, missing };
}

function ensureKeystore(tc) {
  if (exists(tc.keystore)) return tc.keystore;
  fs.mkdirSync(path.dirname(tc.keystore), { recursive: true });
  execFileSync(tc.keytool, [
    '-genkeypair',
    '-keystore', tc.keystore,
    '-storepass', 'android',
    '-keypass', 'android',
    '-alias', 'androiddebugkey',
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10000',
    '-dname', 'CN=Android Debug,O=Android,C=US',
  ], { stdio: 'pipe' });
  return tc.keystore;
}

module.exports = { getToolchain, ensureKeystore, TC_ROOT };
