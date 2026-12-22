# Expo app

Follow [local setup](../../README.md#development). If [Core](../core/README.md) is already running, start Expo Web with `pnpm.cmd --filter @repo/native dev`. For devices, run Core separately and use the commands below from the root.

## Native photo-library testing

Use a development build for full Android photo access and [native modules](modules/). Rebuild after native dependency or config plugin changes. Connect to `http://<computer-LAN-IP>:3100`.

| Task                                 | Command                                  |
| ------------------------------------ | ---------------------------------------- |
| Android                              | `pnpm.cmd --filter @repo/native android` |
| iOS on macOS                         | `pnpm --filter @repo/native ios`         |
| Restart Metro for an installed build | `pnpm.cmd --filter @repo/native client`  |

On Windows use JDK 17 or 21, Android SDK Platform 37 and Build-Tools 37.0.0. For a repeatedly dirty `build.ninja`, use Ninja 1.12+ in the active CMake toolchain and clear the affected module's generated `android/.cxx` cache.

## Android TV / Google TV

Stop Metro before switching targets. [Expo](app.config.js) selects TV with `EXPO_TV=1`. A clean prebuild **replaces the generated Android project**.

```powershell
$env:EXPO_TV = '1'
pnpm.cmd --filter @repo/native prebuild:android:tv
pnpm.cmd --filter @repo/native android
```

For later TV runs keep `EXPO_TV=1` and use `pnpm.cmd --filter @repo/native tv`. See [TV checks](../../docs/agents/tv-refinement.md).

Switch back to phone builds in the same shell.

```powershell
Remove-Item Env:EXPO_TV
pnpm.cmd --filter @repo/native exec expo prebuild --clean --platform android
pnpm.cmd --filter @repo/native android
```

## Localization and errors

- In [en.json](src/i18n/locales/en.json), alphabetize shared words first, then feature groups (`notes.created`). Use camelCase except for runtime values and plural suffixes.
- Register backend messages in the [API catalog](../shared/src/constants/api.ts). Validate public parameters in `readApiMessage`. Use [tApiErr](src/i18n/translate.ts) for API errors and `LocalMessageError` for client validation. Never expose exception text, paths or secrets.
- Let [server queries](src/hooks/useServerQueries.ts) throw. Key by `[resource, serverId, ...params]`. Keep successful results beside [ServerErrors](src/components/ServerErrors.tsx) and retry only failures. Use `disconnected="visible"` for visible connections. Hide errors for stale searches.
- After mutations invalidate affected queries. Use [the app toast helper](src/lib/toast.ts) once per batch, name failed servers and skip background success messages. Set the event’s [device history switch](src/constants/toast-history.ts) to `true` for outcomes worth revisiting. Leave routine feedback, progress and results already in server Activity off.
