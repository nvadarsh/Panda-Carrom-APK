@echo off
setlocal
echo === Panda Carrom Android APK Builder (Windows) ===
where node >nul 2>nul || (echo Error: Node.js is required. & exit /b 1)

echo [1/5] Installing Capacitor dependencies...
call npm install || exit /b 1

if not exist android (
  echo [2/5] Generating native Android Gradle project...
  call npx cap add android || exit /b 1
)

echo [3/5] Applying Panda Carrom adaptive icons, splash, manifest & immersive MainActivity...
del /Q /S android\app\src\main\res\mipmap-*\ic_launcher*.webp >nul 2>nul
del /Q android\app\src\main\res\drawable\ic_launcher_foreground.xml >nul 2>nul
del /Q android\app\src\main\res\drawable-v24\ic_launcher_foreground.xml >nul 2>nul
del /Q /S android\app\src\main\res\drawable*\splash.* >nul 2>nul
copy /Y android-overrides\AndroidManifest.xml android\app\src\main\AndroidManifest.xml
copy /Y android-overrides\MainActivity.java android\app\src\main\java\com\pandacarrom\game\MainActivity.java
xcopy /E /I /Y android-overrides\res android\app\src\main\res

echo [4/5] Syncing web assets into Android project...
call npx cap sync android || exit /b 1

echo [5/5] Building debug APK...
cd android
call gradlew.bat assembleDebug --no-daemon
if errorlevel 1 (
  echo Open in Android Studio instead: npm run android:open
  exit /b 1
)
copy /Y app\build\outputs\apk\debug\app-debug.apk ..\PandaCarrom.apk
echo SUCCESS! APK ready at: PandaCarrom.apk
