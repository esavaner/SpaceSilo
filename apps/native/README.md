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

The [native tests](./test/) cover client connections, Gallery, device media, and TV behavior. Build `@repo/shared` before running them on a fresh checkout.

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
