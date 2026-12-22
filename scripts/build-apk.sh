#!/usr/bin/env bash
set -euo pipefail

echo "=== Panda Carrom Android APK Builder ==="
command -v node >/dev/null 2>&1 || { echo "Error: Node.js is required."; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "Error: npm is required."; exit 1; }

echo "[1/5] Installing Capacitor dependencies..."
npm install

if [ ! -d "android" ]; then
  echo "[2/5] Generating native Android Gradle project..."
  npx cap add android
else
  echo "[2/5] Existing android/ folder detected, syncing..."
fi

echo "[3/5] Applying Panda Carrom adaptive icons, splash, manifest & immersive MainActivity..."
rm -f android/app/src/main/res/mipmap-*/ic_launcher*.webp
rm -f android/app/src/main/res/drawable/ic_launcher_foreground.xml
rm -f android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml
rm -f android/app/src/main/res/drawable*/splash.png android/app/src/main/res/drawable*/splash.webp
cp android-overrides/AndroidManifest.xml android/app/src/main/AndroidManifest.xml
cp android-overrides/MainActivity.java android/app/src/main/java/com/pandacarrom/game/MainActivity.java
cp -r android-overrides/res/* android/app/src/main/res/

echo "[4/5] Syncing web assets into Android project..."
npx cap sync android

echo "[5/5] Building debug APK with Gradle..."
if [ -n "${ANDROID_HOME:-}" ] || [ -n "${ANDROID_SDK_ROOT:-}" ]; then
  (cd android && chmod +x gradlew && ./gradlew assembleDebug --no-daemon)
  cp android/app/build/outputs/apk/debug/app-debug.apk ./PandaCarrom.apk
  echo ""
  echo "SUCCESS! APK ready at: ./PandaCarrom.apk"
else
  echo "ANDROID_HOME not set. Open in Android Studio with: npm run android:open"
fi
