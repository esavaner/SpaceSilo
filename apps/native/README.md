# Stowfinch Expo app

[Local setup](../../README.md#development) · [Tests](../../docs/agents/testing.md) · [TV builds and checks](../../docs/agents/tv-refinement.md) · [Shared UI](../../docs/agents/shared-components.md)

With Core running, start Expo Web from the root with `pnpm.cmd --filter @repo/native dev`. Use a [dedicated web origin](../../SECURITY.md#https-proxy) and sign out on shared devices.

## Phone builds

Connect to `http://<computer-LAN-IP>:3100` on a private network. Rebuild after native code, dependency or config plugin changes.

| Task                                 | Run from the root                        |
| ------------------------------------ | ---------------------------------------- |
| Android build                        | `pnpm.cmd --filter @repo/native android` |
| Choose Android device                | `pnpm.cmd --filter @repo/native device`  |
| iOS build on macOS                   | `pnpm --filter @repo/native ios`         |
| Restart Metro for an installed build | `pnpm.cmd --filter @repo/native client`  |

- **Windows** needs JDK 17 or 21, Android SDK Platform 37 and Build-Tools 37.0.0. For a persistently dirty `build.ninja`, use Ninja 1.12+ in the active CMake toolchain and clear the module's `android/.cxx` cache.
- **Android** needs a development build for full photo access. [media-sync](modules/media-sync) handles Camera Roll, hashing and backups. Backup notifications open `stowfinch:///sync`.
- **iOS** needs a [lockfile refresh](../../SECURITY.md#reviewing-changes) after pod changes.

## Localization and errors

- In [en.json](src/i18n/locales/en.json), alphabetize shared words first, then feature groups (`notes.created`). Use camelCase except for runtime values and plural suffixes. Use "you", straight quotes and straight apostrophes.
- Write counts as `${count} ${t('count.file', { count })}` with `_one` and `_other`. Reserve named interpolation for sentences.
- Register backend keys in the [API catalog](../shared/src/constants/api.ts). Validate public parameters in `readApiMessage`. Use [`tApiErr` for API failures and `LocalMessageError` for client validation](src/i18n/translate.ts). Give a next step. Never expose exceptions, server IDs, paths or secrets.
- Let [queries](src/hooks/useServerQueries.ts) throw. Key by `[resource, serverId, ...params]`. Show successes beside [ServerErrors](src/components/ServerErrors.tsx), retry only failures and hide stale search errors. Use `disconnected="visible"` for visible connections.
- Invalidate affected queries after mutations. [Toast](src/lib/toast.ts) once per batch, name failed servers and skip background successes. Reserve [device history](src/constants/toast-history.ts) for useful outcomes missing from server Activity.

## Android TV

Stop Metro and **save local native changes**. Switching targets replaces the generated Android project. Set `$env:EXPO_TV = '1'` for TV or `Remove-Item Env:EXPO_TV` for phone. Rebuild in the same shell.

```powershell
pnpm.cmd --filter @repo/native prebuild:android
pnpm.cmd --filter @repo/native android
```

For later [TV runs](../../docs/agents/tv-refinement.md#remote-only-checks), keep `EXPO_TV=1` and run `pnpm.cmd --filter @repo/native tv`.

## Apple TV

Follow the [tvOS build and signing steps](../../docs/agents/tv-refinement.md#apple-tv). **Save native changes before switching** because iPhone and tvOS share the generated `ios/` directory.

## Web TV preview

[Recognized TV browsers](src/tv/input.ts) switch automatically. On desktop open [Expo Web in TV mode](http://localhost:8081/?tv=1). Use arrows, Enter and Escape. Open a fresh page without the flag to leave TV mode. The preview shares your web session.

| Platform      | Preview flag | Device guide                                                                     |
| ------------- | ------------ | -------------------------------------------------------------------------------- |
| LG webOS      | `?tv=webos`  | [Install the IPK](../../docs/agents/tv-refinement.md#lg-webos)                   |
| Samsung Tizen | `?tv=tizen`  | [Sign and install the widget](../../docs/agents/tv-refinement.md#samsung-tizen)  |
| Hisense VIDAA | `?tv=vidaa`  | [Browser and partner launcher](../../docs/agents/tv-refinement.md#hisense-vidaa) |
