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
