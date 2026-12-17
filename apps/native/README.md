# @repo/native

See [local setup](../../README.md#development) for Expo Web and the API. Run commands from the repository root.

**Session storage** — Native saves refresh tokens in SecureStore. Web saves them in `localStorage`, where any script running on the app's origin can read them. Serve the app on a trusted origin.

## Native photo-library testing

Use a development build for full Android photo access and [local native modules](modules/). Rebuild after native dependency or config plugin changes.

- Android on Windows — `pnpm.cmd --filter @repo/native android`
- iOS on macOS — `pnpm --filter @repo/native ios`
- Restart Metro with the installed client — `pnpm.cmd --filter @repo/native client`

For Windows builds, use JDK 17 or 21, Android SDK Platform 37 and Build-Tools 37.0.0. If Ninja reports a dirty `build.ninja` after 100 tries, use Ninja 1.12 or newer in the active CMake toolchain and clear the affected module's generated `android/.cxx` cache.

## Android TV / Google TV

Phones and TV share `react-native-tvos`. [Expo configuration](app.config.js) selects the TV build with `EXPO_TV=1`. Switching targets replaces the generated Android project.

```powershell
$env:EXPO_TV = '1'
pnpm.cmd --filter @repo/native prebuild:android:tv
pnpm.cmd --filter @repo/native android
```

For later runs keep `EXPO_TV=1` and use `pnpm.cmd --filter @repo/native tv`. See the [TV checks](../../docs/agents/tv-refinement.md) for emulator and device testing.

To return to phone development, stop Metro and regenerate the phone project.

```powershell
Remove-Item Env:EXPO_TV
pnpm.cmd --filter @repo/native exec expo prebuild --clean --platform android
pnpm.cmd --filter @repo/native android
```

## Localization and errors

- In [en.json](src/i18n/locales/en.json), keep shared words at the root and group feature text under keys like `notes.created`. Sort words first, then groups, alphabetically. Use camelCase except for runtime values and plural suffixes.
- Register backend messages in the [shared catalog](../shared/src/constants/api.ts). Validate public parameters in `readApiMessage` and translate the mapped key. Keep host paths, secrets and exception text private.
- Let queries throw. [useServerQueries](src/hooks/useServerQueries.ts) keys each source by `[resource, serverId, ...params]`. Keep successful data visible beside [ServerErrors](src/components/ServerErrors.tsx). Use `disconnected="visible"` for visible connections. Retry only failed sources and show search errors only for the current debounced term.
- Invalidate affected queries after mutations. Use `toast` from `@repo/shared/native/toast` with `toast.success(t('notes.created'))` or `toast.error(tApiErr(t, error, 'notes.createFailed'))`. Use [LocalMessageError](src/i18n/translate.ts) for client validation. Summarize batches once, identify failed servers and skip success toasts for background work.
