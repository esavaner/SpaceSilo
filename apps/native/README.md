# `@repo/native`

Expo Router client for mobile and web. It uses the shared native-first component library through react-native-web.

Use the repository [README](../../README.md) for installation, server connection, and development setup.

Useful commands from the repository root:

```powershell
pnpm.cmd --filter @repo/native dev
pnpm.cmd --filter @repo/native dev-client
pnpm.cmd --filter @repo/native check
pnpm.cmd --filter @repo/native test
pnpm.cmd --filter @repo/native export:web
```

Do not use `export:web` for routine UI validation. Build the shared package first when changing shared exports, and leave device/web visual checks to the user unless a browser reproduction is requested.

## Native photo-library testing

Expo Go cannot provide full photo-library access on current Android versions. Use a development build; clearing Metro or restarting Expo Go does not change that native capability.

On Windows with Android Studio / Android SDK configured:

```powershell
pnpm.cmd --filter @repo/native android
```

Windows build requirements:

- Set `JAVA_HOME` to JDK 17 or 21. Newer JDKs, including Android Studio's bundled JDK 25, fail native CMake configuration with `A restricted method in java.lang.System has been called`.
- The SDK's CMake 3.22.1 bundles ninja 1.10, which cannot read the long pnpm paths in this repository and fails with `manifest 'build.ninja' still dirty after 100 tries`. Replace `%LOCALAPPDATA%\Android\Sdk\cmake\3.22.1\bin\ninja.exe` with ninja 1.12 or newer, for example from the SDK's CMake 3.31.6 package, then delete the failed module's `android\.cxx` folder.

This creates the local native project if needed, builds and installs the development client, and starts the app. Keep the terminal open; after the build is installed, restart the bundler with:

```powershell
pnpm.cmd --filter @repo/native dev-client
```

On macOS:

```powershell
pnpm.cmd --filter @repo/native ios
pnpm.cmd --filter @repo/native dev-client
```

Rebuild the development client whenever a native dependency or Expo config plugin changes. Starting `expo start --clear` inside Expo Go is not sufficient.

## Android TV / Google TV

Android TV support uses `react-native-tvos` and the Expo TV config plugin. The TV fork also supports Android phones, and the TV plugin is inactive by default; set `EXPO_TV=1` only for TV prebuilds and runs.

### Create and start an emulator

Install an Android TV or Google TV system image and a 1080p TV device profile in Android Studio's Device Manager. Start the emulator, then verify the AVD and connected device from PowerShell:

```powershell
& "$env:ANDROID_HOME\emulator\emulator.exe" -list-avds
& "$env:ANDROID_HOME\emulator\emulator.exe" -avd "SpaceSilo-TV" -gpu auto
& "$env:ANDROID_HOME\platform-tools\adb.exe" devices
& "$env:ANDROID_HOME\platform-tools\adb.exe" shell getprop ro.build.characteristics
```

The final property should contain `tv`. If the AVD is not named `SpaceSilo-TV`, replace that name with its name from `-list-avds`. Hisense VIDAA and Samsung Tizen devices are not Android TV targets.

### TV development run

From a new PowerShell terminal, keep `EXPO_TV=1` set while prebuilding and running the Android TV app:

```powershell
$env:EXPO_TV='1'
pnpm.cmd --filter @repo/native prebuild:android:tv
pnpm.cmd --filter @repo/native android:tv
```

To keep a TV Metro process running separately:

```powershell
$env:EXPO_TV='1'
pnpm.cmd --filter @repo/native tv
```

The TV prebuild replaces the generated Android project. Switching back to phone or web is not a hot edit: clear the variable and regenerate the phone project before a phone run.

```powershell
Remove-Item Env:EXPO_TV
pnpm.cmd --filter @repo/native exec expo prebuild --clean --platform android
pnpm.cmd --filter @repo/native android
```

Web does not require `EXPO_TV=1`; use `pnpm.cmd --filter @repo/native dev` or `pnpm.cmd --filter @repo/native web` normally.

### Debug APK build, install, and run

The TV emulator or a standalone Android TV / Google TV device should be connected over USB or `adb connect`. Build a debug APK:

```powershell
$env:EXPO_TV='1'
pnpm.cmd --filter @repo/native prebuild:android:tv
Push-Location .\apps\native\android
.\gradlew.bat assembleDebug
Pop-Location
```

Install and launch it:

```powershell
& "$env:ANDROID_HOME\platform-tools\adb.exe" devices
& "$env:ANDROID_HOME\platform-tools\adb.exe" install -r .\apps\native\android\app\build\outputs\apk\debug\app-debug.apk
& "$env:ANDROID_HOME\platform-tools\adb.exe" shell am start -n com.anonymous.expo54/.MainActivity
```

The debug APK needs Metro running for JavaScript changes. Start it in another PowerShell terminal with `EXPO_TV=1` and `pnpm.cmd --filter @repo/native tv`. The APK is a development build, not a store-signed or standalone release APK.
