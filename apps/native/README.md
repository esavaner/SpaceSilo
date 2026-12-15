# `@repo/native`

See the [root README](../../README.md) for setup and server connections.

Expo and the [native tests](./test/) consume `@repo/shared` from source. Run these commands from the repository root.

```powershell
pnpm.cmd --filter @repo/native check
pnpm.cmd --filter @repo/native test
```

## Translation keys

Keep shared words like `save` at the root of [en.json](src/i18n/locales/en.json). Use `feature.key` for most text, such as `notes.created` and `notes.createFailed`. Add one more level for a related set like `sync.status.running` or `api.user.credentials`. Use the feature name once and skip wrappers like `labels`, `messages` and `toasts`.

Use camelCase unless a key follows a runtime value or i18next plural suffix. Sort words first, then groups, alphabetically within each. New API messages can use their `api` key directly. [message-key.ts](src/i18n/message-key.ts) translates existing server and saved error identifiers.

## Native photo-library testing

Expo Go cannot provide full photo-library access on Android. Use a development build. Rebuild the client whenever a native dependency or Expo config plugin changes.

### Windows and Android

Expo SDK 58 uses Android SDK Platform 37 and Build-Tools 37.0.0. Gradle can install both if the SDK licenses are accepted.

```powershell
pnpm.cmd --filter @repo/native exec expo prebuild --clean --platform android
```

Build and install the development client.

```powershell
pnpm.cmd --filter @repo/native android
```

This creates the local native project if needed and starts the app.

If the build fails, check the following Windows toolchain settings.

- **CMake reports `A restricted method in java.lang.System has been called`.** Set `JAVA_HOME` to JDK 17 or 21. Android Studio's bundled JDK 25 can trigger this error.
- **Ninja reports `manifest 'build.ninja' still dirty after 100 tries`.** The SDK's CMake 3.22.1 bundles Ninja 1.10, which struggles with long pnpm paths. Replace `%LOCALAPPDATA%\Android\Sdk\cmake\3.22.1\bin\ninja.exe` with Ninja 1.12 or newer, for example from the SDK's CMake 3.31.6 package. Then delete the failed module's generated `android\.cxx` folder and rebuild.

### macOS and iOS

```sh
pnpm --filter @repo/native ios
```

### Restart the bundler

With the development client installed, run `pnpm.cmd --filter @repo/native client` on Windows or `pnpm --filter @repo/native client` on macOS.

## Android TV / Google TV

SpaceSilo uses `react-native-tvos` for both Android phones and TV. Set `EXPO_TV=1` only for TV builds and runs. A clean prebuild replaces the generated Android project.

For a fresh TV build, regenerate the native project and install it on the target device.

```powershell
$env:EXPO_TV='1'
pnpm.cmd --filter @repo/native prebuild:android:tv
pnpm.cmd --filter @repo/native android
```

For subsequent runs with the TV build installed, keep `EXPO_TV=1` set and run `pnpm.cmd --filter @repo/native tv`.

Clear `EXPO_TV` and regenerate the phone project before returning to Android phone development.

```powershell
Remove-Item Env:EXPO_TV
pnpm.cmd --filter @repo/native exec expo prebuild --clean --platform android
pnpm.cmd --filter @repo/native android
```
