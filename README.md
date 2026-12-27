# Web2APK – Beispiel

Beispiel nach dem Vorbild von
[bhawan-kavinda/Web2APK](https://github.com/bhawan-kavinda/Web2APK):
Eine Webseite oder ein Webprojekt wird per **GitHub Actions** in eine signierte
Android-APK gepackt. Kein Android Studio, keine lokale Einrichtung.

## So funktioniert es

1. Diesen Ordner in ein GitHub-Repository pushen (Branch `main` oder `master`).
2. **Actions → Build APK → Run workflow**. Das Formular ist optional:
   `appName`, `appId`, `url`, `versionName`, `versionCode`, `iconUrl`.
   Leere Felder werden ignoriert. Reihenfolge: Formular → `.github/app.json` → `defaults/app.json`.
3. Nach dem grünen Lauf: **Artifacts → `apk`** herunterladen, entpacken, installieren.

Ein Push auf `main`/`master` startet den Build ebenfalls (außer bei reinen `.md`-Änderungen).
Das Formular kann auch `url`, `appId` und Version überschreiben, ohne `app.json` zu ändern.

## Konfiguration (`.github/app.json` + `.github/icon.png`)

Fehlende Dateien oder Schlüssel nehmen die Standardwerte aus `defaults/`.
Schlüssel, die mit `_` beginnen, sind Notizen und werden ignoriert.

| Schlüssel | Bedeutung | Standard |
| --- | --- | --- |
| `appName` | Name unter dem App-Symbol | `Web2APK App` |
| `appId` | Eindeutiger Paketname, z. B. `com.meine.app` | `com.web2apk.app` |
| `versionName` | Version für Nutzer | `1.0.0` |
| `versionCode` | Ganze Zahl, muss bei jedem Release wachsen | `1` |
| `apkName` | Dateiname der APK ohne `.apk` | aus `appName` |
| `url` | Live-Adresse der Webseite. Leer = Dateien einpacken | leer |
| `webDir` | Ordner mit der Webseite. Leer = automatisch `dist`, `build`, `www`, `public`, `docs`, Wurzel | leer |
| `buildCommand` | Befehl vor dem Einpacken, z. B. `npm ci && npm run build` | leer |
| `allowNavigation` | Hosts, die die App selbst öffnen darf. Andere Links öffnen den Browser. Die Adresse aus `url` kommt automatisch dazu | `127.0.0.1`, `localhost`, `10.0.2.2` |
| `permissions` | Zusätzliche Android-Berechtigungen, z. B. `["CAMERA"]` | leer |
| `orientation` | `default`, `portrait` oder `landscape` | `default` |
| `backgroundColor` | Hintergrundfarbe der App und Standard-Icon-Farbe | `#0f1115` |
| `splashColor` | Farbe beim Start (leer = wie `backgroundColor`) | leer |
| `offlinePage` | Bei `url`: Seite „Keine Verbindung“ mit „Erneut versuchen“ anzeigen | `true` |
| `allowCleartext` | `http://`-Verbindungen erlauben | `true` |

Fehlt eine `index.html`, wird `placeholder/index.html` eingepackt.
Im URL-Modus wird `defaults/offline.html` als Offline-Seite mitgeliefert.

## Eigene Webseite einpacken

Dieses Repository baut standardmäßig `example-site/` ein (siehe `.github/app.json`, `webDir`).
Für eine eigene Seite: Dateien in den Ordner legen, `app.json` anpassen, pushen.
Oder nur `url` setzen, dann lädt die App die Live-Seite.

## Fester Signaturschlüssel (optional)

Ohne Schlüssel nutzt jeder Build einen Debug-Schlüssel. Android akzeptiert dann
keine Updates über eine ältere APK. Für Updates oder Play Store:

```bash
keytool -genkeypair -v -keystore my.keystore -alias myalias -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 my.keystore
```

In **Settings → Secrets and variables → Actions** anlegen:
`KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, optional `KEY_PASSWORD`.

## Lokal bauen (optional)

```bash
node scripts/build.mjs
```

Umgebungsvariablen: `WEB_DIR`, `CONFIG_DIR`, `OUT_DIR`, `W2A_APP_NAME`, `W2A_APP_ID`,
`W2A_URL`, `W2A_VERSION_NAME`, `W2A_VERSION_CODE`, sowie die Schlüssel-Variablen oben.
Die APK landet in `output/`. Werkzeuge kommen aus `toolchain/` (Windows, siehe unten)
oder aus dem Android SDK (`ANDROID_HOME` / `ANDROID_SDK_ROOT`, z. B. auf dem GitHub-Runner).

## Aufbau

```
.github/workflows/build-apk.yml   Workflow mit Formular und Artifact
.github/app.json                  Konfiguration dieser App
.github/icon.png                  App-Icon
scripts/build.mjs                 Build-Skript (Konfiguration lesen, bauen, ausgeben)
lib/build.js                      Pipeline: aapt2, javac, d8, zipalign, apksigner
lib/zip.js, lib/png.js            classes.dex einfügen, Icon erzeugen
lib/toolchain.js                  Werkzeuge in toolchain/ oder im Android SDK finden
defaults/                         Standard-app.json, Icon, Offline-Seite
placeholder/index.html            Seite, wenn keine Webseite gefunden wird
example-site/index.html           Beispielseite, die eingepackt wird
server.js, public/index.html      Lokale Oberflaeche (optional, siehe unten)
```

## Lokale Oberfläche (optional)

```bash
node server.js
```

Danach http://127.0.0.1:5173 öffnen: Formular mit URL- oder HTML-Modus, Vorschau,
Icon-Upload, Download der APK. Nutzt dieselbe Pipeline in `lib/build.js`.

Werkzeuge für lokale Builds liegen in `toolchain/` (nicht im Git):
OpenJDK 17, build-tools 34, `platform/android.jar`, dazu Emulator, adb und
System-Abbilder für Tests unter Android 11 (x86_64).

## Stand der Prüfung

- GitHub-Actions: Build läuft auf GitHub (siehe Actions-Läufe).
- Lokal mit `scripts/build.mjs` gebaut (URL-Modus, Web-Ordner-Modus, Formular-Overrides,
  Offline-Seite) und mit `apksigner verify` geprüft.
- Im Android-11-Emulator installiert und getestet: Start, Links, Zurück-Taste, Beenden,
  Offline-Seite mit „Erneut versuchen“.
