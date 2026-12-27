# Stowfinch Expo app

[Set up Core](../../README.md#development) first. Run commands from the root. If Core is already running, `pnpm.cmd --filter @repo/native dev` starts Expo Web alone.

**Web sessions** store refresh tokens in `localStorage`. Scripts on the same origin can read them. Serve the web app on its own [trusted HTTPS origin](../../SECURITY.md#https-proxy) and sign out on shared browsers.

## Phone builds

Start Core with `pnpm.cmd --filter @repo/core dev`. On a private network, connect the phone to `http://<computer-LAN-IP>:3100`.

| Task                                 | Command                                  |
| ------------------------------------ | ---------------------------------------- |
| Build Android                        | `pnpm.cmd --filter @repo/native android` |
| Choose an Android device             | `pnpm.cmd --filter @repo/native device`  |
| Build iOS on macOS                   | `pnpm --filter @repo/native ios`         |
| Restart Metro for an installed build | `pnpm.cmd --filter @repo/native client`  |

Rebuild after changing native code, dependencies or config plugins. The [media-sync package](modules/media-sync) handles Camera Roll, media hashing and backups.

- **Android builds** run Expo prebuild automatically. Full photo access requires a development build.
- **Windows** needs JDK 17 or 21, Android SDK Platform 37 and Build-Tools 37.0.0. If `build.ninja` stays dirty, use Ninja 1.12+ in the active CMake toolchain and clear the affected module's generated `android/.cxx` cache.
- **iOS builds** need a [refreshed lockfile](../../SECURITY.md#reviewing-changes) after pod changes.

Android and iOS use `com.stowfinch.app` and the `stowfinch` URL scheme. Android backup notifications open `stowfinch:///sync`. If your project still uses the Expo placeholder ID, save local native changes and regenerate it. The new ID installs a separate app with its own data.

## Android TV

Stop Metro before switching targets. **Save local native changes first.** A clean prebuild replaces the generated Android project.

- Switch to TV with `$env:EXPO_TV = '1'`.
- Switch back to phone with `Remove-Item Env:EXPO_TV`.

After either switch, rebuild from the same shell.

```powershell
pnpm.cmd --filter @repo/native prebuild:android
pnpm.cmd --filter @repo/native android
```

For later [TV runs](../../docs/agents/tv-refinement.md), keep `EXPO_TV=1` and use `pnpm.cmd --filter @repo/native tv`.

## Localization and errors

- In [en.json](src/i18n/locales/en.json), alphabetize shared words first, then feature groups (`notes.created`). Use camelCase except for runtime values and plural suffixes.
- Address the reader as "you" and avoid "we". Use straight quotes and apostrophes. Give people the next step in error messages and keep server identifiers out of the text.
- Compose counts as `${count} ${t('count.file', { count })}` using `_one` and `_other`. Reserve interpolation for sentences with named parameters.
- Register backend keys in the [API catalog](../shared/src/constants/api.ts) and validate public parameters in `readApiMessage`. Use [`tApiErr` for API errors and `LocalMessageError` for client validation](src/i18n/translate.ts). Never expose exceptions, paths or secrets.
- Let [server queries](src/hooks/useServerQueries.ts) throw. Key by `[resource, serverId, ...params]`. Keep successes visible beside [ServerErrors](src/components/ServerErrors.tsx), retry only failures and hide stale search errors. Use `disconnected="visible"` for visible connections.
- Invalidate affected queries after mutations. Use the [app toast helper](src/lib/toast.ts) once per batch. Name failed servers and skip background successes. Enable [device history](src/constants/toast-history.ts) only for outcomes worth revisiting that server Activity doesn't already record.
