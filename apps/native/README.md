# `@repo/native`

Expo Router client for mobile and web. It uses the shared native-first component library through react-native-web.

Use the repository [README](../../README.md) for installation, server connection, and development setup.

Useful commands from the repository root:

```powershell
pnpm.cmd --filter @repo/native dev
pnpm.cmd --filter @repo/native check
pnpm.cmd --filter @repo/native export:web
```

On iOS and Android, connection refresh tokens are stored separately with `expo-secure-store`. On web, the same
tokens stay in browser `localStorage` because SecureStore is unavailable there. `localStorage` is readable by scripts
running in the page, so the web app should not be used for sensitive sessions on a shared or untrusted browser.

Do not use `export:web` for routine UI validation. Build the shared package first when changing shared exports, and leave device/web visual checks to the user unless a browser reproduction is requested.
