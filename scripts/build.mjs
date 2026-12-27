#!/usr/bin/env node
/**
 * Web2APK build script (zero dependencies, Node >= 18).
 *
 * Inputs (all optional, environment variables):
 *   WEB_DIR      web project to wrap                 (default: current directory)
 *   CONFIG_DIR   folder with app.json + icon.png     (default: $WEB_DIR/.github)
 *   OUT_DIR      where the finished APK is written   (default: $WEB_DIR/output)
 *   W2A_APP_NAME / W2A_APP_ID / W2A_URL / W2A_VERSION_NAME / W2A_VERSION_CODE
 *                overrides from the workflow form. Non-empty beats app.json.
 *   KEYSTORE_BASE64 / KEYSTORE_PASSWORD / KEY_ALIAS / KEY_PASSWORD
 *                fixed signing key (optional). Empty = debug key.
 *
 * app.json keys starting with "_" are notes and are ignored.
 * Missing app.json / icon.png -> defaults/ are used.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import buildLib from '../lib/build.js';

const { buildNormalized } = buildLib;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.resolve(process.env.WEB_DIR || process.cwd());
const CONFIG_DIR = path.resolve(process.env.CONFIG_DIR || path.join(WEB_DIR, '.github'));
const OUT_DIR = path.resolve(process.env.OUT_DIR || path.join(WEB_DIR, 'output'));
const IN_CI = !!process.env.GITHUB_ACTIONS;

const warn = (m) => console.warn(IN_CI ? `::warning::${m}` : `WARNUNG: ${m}`);
function fail(m) {
  console.error(IN_CI ? `::error::${m}` : `FEHLER: ${m}`);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`cannot read ${file}: ${e.message}`);
  }
}

function loadConfig() {
  const defaults = readJson(path.join(ROOT, 'defaults', 'app.json'));
  const userFile = path.join(CONFIG_DIR, 'app.json');
  let user = {};
  if (fs.existsSync(userFile)) {
    const raw = readJson(userFile);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${userFile} must contain a JSON object`);
    for (const [k, v] of Object.entries(raw)) if (!k.startsWith('_')) user[k] = v;
  } else {
    warn(`${userFile} not found - using defaults`);
  }
  const cfg = { ...defaults, ...user };
  const overrides = {
    appName: process.env.W2A_APP_NAME,
    appId: process.env.W2A_APP_ID,
    url: process.env.W2A_URL,
    versionName: process.env.W2A_VERSION_NAME,
    versionCode: process.env.W2A_VERSION_CODE,
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (v && String(v).trim() !== '') cfg[k] = String(v).trim();
  }
  return cfg;
}

function validate(cfg) {
  const appName = String(cfg.appName ?? '').trim();
  if (!appName || appName.length > 60) fail('appName: must be 1 to 60 characters');
  if (/[<>&"'\\]/.test(appName)) fail('appName: must not contain < > & " \' or \\');

  const appId = String(cfg.appId ?? '').trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(appId) || appId.length > 100) {
    fail('appId: at least two parts separated by dots, letters, digits and _ only, each part starts with a letter');
  }

  const versionName = String(cfg.versionName ?? '').trim();
  if (!/^[A-Za-z0-9.+_-]+$/.test(versionName)) fail('versionName: letters, digits and . + _ - only, e.g. 1.0.0');

  const versionCode = Number(cfg.versionCode);
  if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2100000000) {
    fail('versionCode: must be a whole number of at least 1');
  }

  const url = String(cfg.url ?? '').trim();
  if (url && !/^https?:\/\/[^\s]+$/i.test(url)) fail('url: must start with http:// or https://');

  const orientation = String(cfg.orientation ?? 'default').trim();
  if (!['default', 'portrait', 'landscape'].includes(orientation)) fail('orientation: default, portrait or landscape');

  const backgroundColor = String(cfg.backgroundColor ?? '#0f1115').trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(backgroundColor)) fail('backgroundColor: use #rrggbb');
  const splashColor = String(cfg.splashColor ?? '').trim() || backgroundColor;
  if (!/^#[0-9a-fA-F]{6}$/.test(splashColor)) fail('splashColor: use #rrggbb');

  const permissions = Array.isArray(cfg.permissions) ? cfg.permissions.map(String) : [];
  for (const p of permissions) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(p)) fail(`permissions: "${p}" is not a permission name like CAMERA`);
  }

  const navigation = Array.isArray(cfg.allowNavigation) ? cfg.allowNavigation.map((h) => String(h).trim()).filter(Boolean) : [];
  for (const h of navigation) {
    if (!/^(\*\.)?[A-Za-z0-9.-]+$/.test(h)) fail(`allowNavigation: "${h}" is not a host name like example.com or *.example.com`);
  }

  return {
    appName,
    packageName: appId,
    versionName,
    versionCode,
    orientation: orientation === 'default' ? 'auto' : orientation,
    apkName: String(cfg.apkName ?? '').trim(),
    url,
    webDir: String(cfg.webDir ?? '').trim(),
    buildCommand: String(cfg.buildCommand ?? '').trim(),
    backgroundColor,
    splashColor,
    permissions,
    allowNavigation: navigation,
    allowCleartext: cfg.allowCleartext !== false,
    offlinePage: cfg.offlinePage !== false,
  };
}

function findWebDir(webDir) {
  const candidates = webDir ? [webDir] : ['dist', 'build', 'www', 'public', 'docs', '.'];
  for (const c of candidates) {
    const dir = path.resolve(WEB_DIR, c);
    if (dir !== WEB_DIR && !dir.startsWith(WEB_DIR + path.sep)) fail(`webDir: "${c}" is outside the project`);
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
    if (webDir) fail(`webDir: "${c}" has no index.html`);
  }
  return null;
}

function readIcon() {
  const own = path.join(CONFIG_DIR, 'icon.png');
  if (fs.existsSync(own)) {
    const buf = fs.readFileSync(own);
    if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) fail(`${own} is not a PNG file`);
    return buf;
  }
  warn(`${own} not found - using the default icon`);
  return fs.readFileSync(path.join(ROOT, 'defaults', 'icon.png'));
}

function signingFromEnv() {
  const b64 = (process.env.KEYSTORE_BASE64 || '').trim();
  if (!b64) return null;
  const pass = (process.env.KEYSTORE_PASSWORD || '').trim();
  const alias = (process.env.KEY_ALIAS || '').trim();
  if (!pass || !alias) fail('KEYSTORE_BASE64 is set, but KEYSTORE_PASSWORD or KEY_ALIAS is missing');
  const file = path.join(os.tmpdir(), 'web2apk-' + crypto.randomBytes(4).toString('hex') + '.keystore');
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  return { keystore: file, storePass: pass, keyPass: (process.env.KEY_PASSWORD || '').trim() || pass, alias };
}

function main() {
  const cfg = validate(loadConfig());
  const signing = signingFromEnv();

  if (cfg.buildCommand && !cfg.url) {
    console.log(`$ ${cfg.buildCommand}`);
    const r = spawnSync(cfg.buildCommand, { shell: true, cwd: WEB_DIR, stdio: 'inherit' });
    if (r.status !== 0) fail(`buildCommand failed (exit ${r.status})`);
  }

  let assetsDir = null;
  let offlineHtml = null;
  let navigation = cfg.allowNavigation;
  if (cfg.url) {
    const host = new URL(cfg.url).hostname.toLowerCase();
    if (!navigation.includes(host)) navigation = [...navigation, host];
    if (cfg.offlinePage) offlineHtml = fs.readFileSync(path.join(ROOT, 'defaults', 'offline.html'), 'utf8');
  } else {
    assetsDir = findWebDir(cfg.webDir);
    if (!assetsDir) {
      warn('no index.html found - the placeholder page is bundled');
      assetsDir = path.join(ROOT, 'placeholder');
    }
  }

  let result;
  try {
    result = buildNormalized({
      appName: cfg.appName,
      packageName: cfg.packageName,
      versionName: cfg.versionName,
      versionCode: cfg.versionCode,
      orientation: cfg.orientation,
      apkName: cfg.apkName,
      url: cfg.url,
      html: null,
      assetsDir,
      offlineHtml,
      allowNavigation: navigation,
      permissions: cfg.permissions,
      fullscreen: false,
      backgroundColor: cfg.backgroundColor,
      splashColor: cfg.splashColor,
      allowCleartext: cfg.allowCleartext,
      iconPng: readIcon(),
      signing,
    });
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const outFile = path.join(OUT_DIR, result.fileName);
    fs.copyFileSync(result.apkPath, outFile);
    console.log(`Fertig: ${outFile}`);
  } catch (err) {
    fail(err.message);
  } finally {
    if (result) fs.rmSync(result.workDir, { recursive: true, force: true });
    if (signing) fs.rmSync(signing.keystore, { force: true });
  }
}

main();
