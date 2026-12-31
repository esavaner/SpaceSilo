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

## Apple TV

Use macOS with Xcode, a tvOS simulator runtime, CocoaPods and the repo dependencies installed. [Expo's TV plugin](https://docs.expo.dev/guides/building-for-tv/) generates the tvOS target in the same `ios/` directory used by the phone. **Save local native changes first.** A clean prebuild replaces that directory. Run from the repo root in a Mac terminal.

```sh
export EXPO_TV=1
pnpm --filter @repo/native prebuild:ios
pnpm --filter @repo/native ios:lock
open apps/native/ios/Stowfinch.xcworkspace
pnpm --filter @repo/native client
```

Use `ios:lock` for the first tvOS build or after pod changes. Review the generated `apps/native/Podfile.tvos.lock` before committing it. For subsequent installs use `pnpm --filter @repo/native exec node scripts/ios-pods.mjs` to enforce the reviewed lock. Keep `EXPO_TV=1` set for prebuild, pod installation and Metro. The [Apple TV plugin](plugins/with-apple-tv.js) removes phone permissions and background services. The target uses [layered icons and Top Shelf images](src/assets/images/apple-tv), SecureStore for sessions and plain text for Markdown.

1. In Xcode choose the **Stowfinch** scheme and an Apple TV simulator running tvOS 16.4 or newer. Run the app and use the simulator remote. For a build without Metro, set the Run configuration to Release.
2. For a [physical Apple TV](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices), open **Settings → Remotes and Devices → Remote App and Devices**. Pair it in Xcode on the same network and enable Developer Mode if prompted. Select the device and your development team under Signing & Capabilities. Use automatic signing with a tvOS development profile for the bundle ID. Keep signing files outside the repo.
3. Use a reachable HTTPS server and run the [Apple TV checks](../../docs/agents/tv-refinement.md#apple-tv). The simulator and a JavaScript export alone cannot verify the hardware remote or codecs.

To switch back to iPhone, save native changes, stop Metro, run `unset EXPO_TV`, then repeat `prebuild:ios` and run `pnpm --filter @repo/native ios`. The phone keeps its own `Podfile.lock`.

## Web TV preview

Browsers that identify themselves as Smart TV, VIDAA or LG webOS TV open the TV layout automatically. To test on a desktop, open [Expo Web in TV mode](http://localhost:8081/?tv=1) or append `?tv=1` to the Stowfinch home URL. TV mode lasts through sign-in and in-app navigation. Load the URL without the flag in a fresh desktop page to leave it.

Use the arrows to move focus, Enter to select and Escape to go back. In the viewer, Left and Right change items and Down opens the controls. A pointer also works. The preview uses the same saved sessions and permissions as the regular web app. Sign out on shared devices.

### LG webOS

Open the hosted URL on the TV or use `?tv=webos` to preview LG key codes. In the browser, Back at the root belongs to the browser. The installed app [handles Back itself](https://webostv.developer.lge.com/develop/guides/back-button) and asks before closing. The [Magic Remote](https://webostv.developer.lge.com/develop/guides/magic-remote) supports pointing, clicking and directional navigation.

### Samsung Tizen

Open the hosted Stowfinch URL in Samsung Internet. Append `?tv=tizen` to try Samsung remote codes when the TV reports a generic user agent. At the root, Return belongs to the browser. The [installed widget](#install-on-a-samsung-tv) adds [playback key registration](https://developer.samsung.com/smarttv/develop/guides/user-interaction/remote-control.html) and an [exit confirmation](https://developer.samsung.com/smarttv/develop/guides/fundamentals/terminating-applications.html). Browser and widget sessions are separate.

### Hisense VIDAA

Open the hosted Stowfinch home URL in the TV browser. If the TV reports a generic browser identity, append `?tv=vidaa` to enable the VIDAA remote codes. Save the original URL as a bookmark so a fresh launch uses the same entry point.

Back steps out of the viewer, albums and Settings. At the top level, the browser controls Back. Playback pauses when the browser signals that the page is hidden. Press Play to continue. See the [device checklist](../../docs/agents/tv-refinement.md#hisense-vidaa) for testing and the separate partner launcher workflow.

If the arrows move a pointer, use OK to click. Click a video to play or pause it, or a photo to show or hide the controls. Click the X in the top right to return to Gallery.

## Install on an LG TV

Use [webOS TV 23 or newer](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine) for the initial test. Install the [webOS CLI](https://webostv.developer.lge.com/develop/tools/cli-installation) with `npm install -g @webos-tools/cli`. The [manifest](src/tv/webos.appinfo.json) requests no Luna services. The LG and Samsung packages use the same [local Expo export](scripts/export-tv.mjs).

1. Install **Developer Mode** from the LG TV store. [Sign in with an LG developer account](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app), turn on Dev Mode, restart the TV and turn on Key Server. Connect the computer and TV to the same trusted network.
2. Run the following in PowerShell from the repo root. In `ares-setup-device`, add a device named `livingroom` using the TV's IP, port `9922` and user `prisoner`. Enter the passphrase shown on the TV when retrieving the key. Keep it private.

```powershell
ares-config --profile tv
ares-setup-device
ares-novacom --device livingroom --getkey
pnpm.cmd --filter @repo/native package:webos
ares-install --device livingroom apps/native/build/com.stowfinch.app_0.0.1_all.ipk
ares-launch --device livingroom com.stowfinch.app
```

3. Sign in to a configured Core server over trusted HTTPS. Run the [LG checks](../../docs/agents/tv-refinement.md#lg-webos). For [Web Inspector](https://webostv.developer.lge.com/develop/tools/cli-dev-guide), run `ares-inspect --device livingroom --app com.stowfinch.app --open`. Extend the Developer Mode session before it expires or the TV may remove sideloaded apps.

## Install on a Samsung TV

Target Tizen 7.0 or later. Samsung lists [Chromium 94 for 2023 models](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html). The widget bundles the same Expo app locally because [hosted applications lack Tizen APIs](https://developer.samsung.com/smarttv/develop/faq/hosted-applications.html). The [manifest](src/tv/tizen.config.xml) allows network access to user-entered servers. Use a configured Core server with a trusted HTTPS URL reachable from the TV.

1. Install Tizen Studio with the TV Extension and Samsung Certificate Extension. Put the SDK's `tools` and `tools/ide/bin` on PATH. Connect the computer and TV to the same trusted network.
2. Follow [Samsung's Developer Mode guide](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html). Open Apps or Apps Settings, enter `12345`, enable Developer Mode, enter the **computer's** LAN IP and restart the TV. In Device Manager, add and connect to the **TV's** IP.
3. In Certificate Manager, [create a Samsung TV certificate profile](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html) named `StowfinchTV`. Sign in with a Samsung account, keep the author certificate for updates and include the connected TV's DUID in the public distributor certificate. Keep profiles and credentials outside the repo. In Device Manager, right-click the connected device's file system and select **Permit to install applications**.
4. Run these [CLI commands](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/command-line-interface.html) from the repo root. Substitute the serial shown by `sdb devices`. The default SDK emulator signature won't authorize a physical TV.

```powershell
pnpm.cmd --filter @repo/native export:tizen
sdb devices
$serial = '<connected TV serial>'
$widget = Join-Path $PWD 'apps/native/build/tizen'
$out = Join-Path $PWD 'apps/native/build/tizen-device'
New-Item -ItemType Directory -Force $out | Out-Null
tizen package -t wgt -s StowfinchTV -o "$out" -- "$widget"
tizen install -s $serial -n Stowfinch.wgt -- "$out"
tizen run -s $serial -p Stowfinch1.Stowfinch
```

Sign in with the Core URL and run the [Samsung checks](../../docs/agents/tv-refinement.md#samsung-tizen). For debugging, import the exported widget directory as an existing TV web project in Tizen Studio. Select the connected TV and the same certificate profile, then choose **Debug As → Tizen Web Application** to open [Web Inspector](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/web-inspector.html). Inspect console errors, network requests and media events. Keep project files outside the export directory because Expo replaces it on rebuild.

## Localization and errors

- In [en.json](src/i18n/locales/en.json), alphabetize shared words first, then feature groups (`notes.created`). Use camelCase except for runtime values and plural suffixes. Use "you", straight quotes and straight apostrophes.
- Write counts as `${count} ${t('count.file', { count })}` with `_one` and `_other`. Reserve interpolation for sentences with named parameters.
- Register backend keys in the [API catalog](../shared/src/constants/api.ts) and validate public parameters in `readApiMessage`. Use [`tApiErr` for API failures and `LocalMessageError` for client validation](src/i18n/translate.ts). Give a next step. Never show exceptions, server IDs, paths or secrets.
- Let [queries](src/hooks/useServerQueries.ts) throw. Key by `[resource, serverId, ...params]`. Show successes beside [ServerErrors](src/components/ServerErrors.tsx), retry only failures and hide stale search errors. Use `disconnected="visible"` for visible connections.
- Invalidate affected queries after mutations. [Toast](src/lib/toast.ts) once per batch, name failed servers and skip background successes. Reserve [device history](src/constants/toast-history.ts) for useful outcomes missing from server Activity.
