# Stowfinch Expo app

[Set up Core](../../README.md#development). With Core running, start Expo Web from the root with `pnpm.cmd --filter @repo/native dev`. Use a [dedicated web origin](../../SECURITY.md#https-proxy) and sign out on shared browsers.

## Tests

`pnpm.cmd --filter @repo/native test` runs [unit](test/unit), [integration](test/integration) and [component](test/components) tests in Node. See the [testing guide](../../docs/agents/testing.md) for focused runs, shared controls and device checks.

## Phone builds

Connect to `http://<computer-LAN-IP>:3100` on a private network. Rebuild after changing native code, dependencies or config plugins.

| Task                                  | Run from the root                        |
| ------------------------------------- | ---------------------------------------- |
| Android build with automatic prebuild | `pnpm.cmd --filter @repo/native android` |
| Choose an Android device              | `pnpm.cmd --filter @repo/native device`  |
| iOS build on macOS                    | `pnpm --filter @repo/native ios`         |
| Restart Metro for an installed build  | `pnpm.cmd --filter @repo/native client`  |

- **Windows** needs JDK 17 or 21, Android SDK Platform 37 and Build-Tools 37.0.0. If `build.ninja` stays dirty, use Ninja 1.12+ in the active CMake toolchain and clear the affected module's `android/.cxx` cache.
- **Android** needs a development build for full photo access. [media-sync](modules/media-sync) handles Camera Roll, hashing and backups. Backup notifications open `stowfinch:///sync`.
- **iOS** needs a [lockfile refresh](../../SECURITY.md#reviewing-changes) after pod changes.

## Android TV

Stop Metro and **save local native changes**. Switching targets replaces the generated Android project.

Set `$env:EXPO_TV = '1'` for TV or run `Remove-Item Env:EXPO_TV` to return to phone. Rebuild in the same shell after either switch.

```powershell
pnpm.cmd --filter @repo/native prebuild:android
pnpm.cmd --filter @repo/native android
```

For later [TV runs](../../docs/agents/tv-refinement.md), keep `EXPO_TV=1` and use `pnpm.cmd --filter @repo/native tv`.

## Web TV preview

Browsers that identify themselves as Smart TV, VIDAA or LG webOS TV open the TV layout automatically. To test on a desktop, open [Expo Web in TV mode](http://localhost:8081/?tv=1) or append `?tv=1` to the Stowfinch home URL. TV mode lasts through sign-in and in-app navigation. Load the URL without the flag in a fresh desktop page to leave it.

Use the arrows to move focus, Enter to select and Escape to go back. In the viewer, Left and Right change items and Down opens the controls. A pointer also works. The preview uses the same saved sessions and permissions as the regular web app. Sign out on shared devices.

### Hisense VIDAA

Open the hosted Stowfinch home URL in the TV browser. If the TV reports a generic browser identity, append `?tv=vidaa` to enable the VIDAA remote codes. Save the original URL as a bookmark so a fresh launch uses the same entry point.

Back steps out of the viewer, albums and Settings. At the top level, the browser controls Back. Playback pauses when the browser signals that the page is hidden. Press Play to continue. See the [device checklist](../../docs/agents/tv-refinement.md#hisense-vidaa) for testing and the separate partner launcher workflow.

If the arrows move a pointer, use OK to click. Click a video to play or pause it, or a photo to show or hide the controls. Click the X in the top right to return to Gallery.

## Localization and errors

- In [en.json](src/i18n/locales/en.json), alphabetize shared words first, then feature groups (`notes.created`). Use camelCase except for runtime values and plural suffixes. Use "you", straight quotes and straight apostrophes.
- Write counts as `${count} ${t('count.file', { count })}` with `_one` and `_other`. Reserve interpolation for sentences with named parameters.
- Register backend keys in the [API catalog](../shared/src/constants/api.ts) and validate public parameters in `readApiMessage`. Use [`tApiErr` for API failures and `LocalMessageError` for client validation](src/i18n/translate.ts). Give a next step. Never show exceptions, server IDs, paths or secrets.
- Let [queries](src/hooks/useServerQueries.ts) throw. Key by `[resource, serverId, ...params]`. Show successes beside [ServerErrors](src/components/ServerErrors.tsx), retry only failures and hide stale search errors. Use `disconnected="visible"` for visible connections.
- Invalidate affected queries after mutations. [Toast](src/lib/toast.ts) once per batch, name failed servers and skip background successes. Reserve [device history](src/constants/toast-history.ts) for useful outcomes missing from server Activity.
