# Panda Carrom — Mobile App Project (Android APK + Installable PWA + Real-Time Multiplayer Server)

This archive contains a complete, mobile-first **Panda Carrom** application package ready to:
1. **Install directly on Android phones right now** as a full-screen mobile app (PWA), **with zero build tools**.
2. **Compile into a real native Android `.apk` / Google Play `.aab`** using **Capacitor + Android Studio**.
3. **Run real cross-device online multiplayer** via the included server-authoritative **Node.js + Socket.IO** backend (`server/`).

---

## Project Structure

```
PandaCarrom-Mobile-App/
├── www/                         # Complete playable mobile game (HTML5 Canvas + SVG + Web Audio + PWA)
│   ├── index.html               # Game UI, fixed-timestep 2D Carrom physics, AI, Shop, Rewards, Socket.IO client
│   ├── manifest.json            # Full-screen mobile install manifest
│   ├── sw.js                    # Offline-capable service worker
│   └── assets/                  # App icons (192, 512, maskable) & splash screen PNGs
├── android-overrides/           # Native Android config, immersive MainActivity, adaptive icons & splash
├── scripts/
│   ├── build-apk.sh             # One-command APK builder (macOS / Linux)
│   └── build-apk.bat            # One-command APK builder (Windows)
├── server/                      # Real-time server-authoritative multiplayer backend (Express + Socket.IO)
│   ├── src/physics.js           # Deterministic server physics engine (anti-cheat validation)
│   ├── src/index.js             # Auth, matchmaking, password-locked private rooms, turn timers, reconnect
│   ├── Dockerfile               # Ready for cloud container hosting
│   └── render.yaml              # Render blueprint for quick HTTPS deployment
├── capacitor.config.json        # Capacitor Android wrapper config (`com.pandacarrom.game`)
└── package.json                 # Native Android plugins (Haptics, Orientation, Splash, StatusBar)
```

---

## Fastest Way to Get `PandaCarrom.apk` (Termux + GitHub Actions — No PC Needed!)

This archive includes **`.github/workflows/build-apk.yml`** and **`build_and_push.sh`** so GitHub Actions builds the real Android `.apk` for you in ~3–4 minutes.

```bash
termux-setup-storage
unzip ~/storage/downloads/PandaCarrom-APK-GitHub-Ready.zip -d ~/
cd ~/PandaCarrom-Mobile-App
chmod +x build_and_push.sh
./build_and_push.sh
```

What the script does:
1. Sets Git `user.name` / `user.email` automatically if unset and checks `gh auth status`.
2. Creates or updates `https://github.com/<your-username>/Panda-Carrom-APK` and pushes `main`.
3. Watches the **Build Panda Carrom APK** GitHub Actions workflow.
4. Downloads **`PandaCarrom.apk`** directly to **`/sdcard/Download/PandaCarrom/PandaCarrom.apk`** (or grab it manually from the **Actions** tab → latest green run → **Artifacts → `PandaCarrom.apk`**).

---

## Option 1: Instant PWA Install to Play on Android (No PC Required — ~1 Minute)

1. Upload the **`www/`** folder contents to any free HTTPS static host (**Netlify Drop**, **Vercel**, or **GitHub Pages**).
2. Open that `https://...` URL on your Android phone in **Chrome**.
3. Tap the **`📲 INSTALL`** button inside the game top bar (or Chrome menu → **Install app / Add to Home screen**).
4. **Panda Carrom** installs onto your home screen with its panda icon, splash screen, full-screen display, touch drag-and-aim controls, haptic feedback, and offline play!

---

## Option 2: Build a Real Android `.apk` (and Play Store `.aab`)

### Prerequisites
- **Node.js 18+**
- **Android Studio** (with Android SDK installed)

### Automated Build
```bash
# macOS / Linux:
chmod +x scripts/build-apk.sh
./scripts/build-apk.sh

# Windows:
scripts\build-apk.bat
```

### Manual Steps (if building via Android Studio UI)
```bash
npm install
npx cap add android

# Apply Panda Carrom icons, splash screen, manifest & immersive full-screen Activity
cp android-overrides/AndroidManifest.xml android/app/src/main/AndroidManifest.xml
cp android-overrides/MainActivity.java android/app/src/main/java/com/pandacarrom/game/MainActivity.java
cp -r android-overrides/res/* android/app/src/main/res/

npx cap sync android
npx cap open android
```
Inside Android Studio:
- **Debug APK (for direct phone testing):** `Build → Build Bundle(s) / APK(s) → Build APK(s)`
  Output: `android/app/build/outputs/apk/debug/app-debug.apk`
  Transfer to your phone and install, or run: `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`
- **Google Play Release Bundle (`.aab`):** `Build → Generate Signed Bundle / APK... → Android App Bundle`, create your keystore, and upload the `.aab` to Google Play Console.

> **Note:** Check `package.json` and `server/package.json` dependency versions when installing locally—run `npm update` if you want newer patch/minor releases matching your Android Studio Gradle version.

---

## Option 3: Enable Real Cross-Device Online Multiplayer

Online matchmaking and private rooms are **genuinely server-authoritative** (not simulated locally):
- Server validates turn ownership, baseline bounds, and velocity caps before simulating every shot with `server/src/physics.js`.
- Passwords for private rooms are hashed with `crypto.scryptSync`.
- Disconnect grace window (45s) supports seamless reconnection on flaky mobile networks.

### Deploy `server/` to Render (or Railway / Fly.io / VPS)
1. Push `server/` to a GitHub repo and connect it to **Render** (uses `server/render.yaml`) or any Docker host (`server/Dockerfile`).
2. Once deployed, copy the **HTTPS** URL (e.g. `https://panda-carrom-server.onrender.com`).
3. Open **Panda Carrom → Settings → Multiplayer Server URL**, paste that HTTPS URL, and tap **Connect**.
4. Share the **6-character Room Code** with friends on other phones to play together over the internet!

> Android release builds block cleartext `http://` traffic (`usesCleartextTraffic="false"`). Always connect to an **`https://`** server URL.

### Run Server Locally for Testing
```bash
cd server
npm install
npm start
# Health check: http://localhost:3000/health
```

---

## Important Note on Play Store Publishing & Progression Security
- Player cosmetics, XP, coins, missions, and local leaderboards currently persist in device `localStorage` for instant zero-login offline play.
- Before publishing a competitive monetized Play Store build, connect a persistent database (PostgreSQL/MongoDB/Firestore) inside `server/src/index.js` so coins, shop purchases, rankings, and accounts are stored server-side.
