# TV builds and checks

[Android TV](../../apps/native/README.md#android-tv) · [Apple TV](#apple-tv) · [Browser preview](#browser-preview) · [LG](#lg-webos) · [Samsung](#samsung-tizen) · [Hisense](#hisense-vidaa)

Run commands from the repo root. On a TV, use a reachable [HTTPS server](../../SECURITY.md#https-proxy). `localhost` points to the TV.

```powershell
pnpm.cmd --filter @repo/native test test/integration/app-config.test.mjs test/unit/viewer.test.ts test/unit/shared-navigation.test.mjs test/components/media-viewer.test.mjs test/components/gallery-browser.test.mjs test/components/gallery-grid.test.mjs
```

## Remote-only checks

Use a remote at 1080p or higher. Record simulator, device, browser and installed app results separately. Include model, firmware, OS, remote, browser engine and viewport. Omit credentials, tokens and device IDs.

- **Navigation** — Check landscape and safe edges. Left from the first tile opens the [rail](../../apps/native/src/components/navigation.tsx). Up/Down selects Gallery, Connections or Settings. OK opens it. Right collapses the rail and restores focus. Login and viewer hide it.
- **Gallery** — Scroll several rows, visit the rail and return to the same tile. Check [focus](../../apps/native/src/components/gallery/GalleryBrowserGrid.tsx) after nested albums, refresh and viewer exit. Upload, edit and admin actions stay hidden.
- **Connections** — Sign in, restart and reconnect. Sign out and check focus on **Sign in again** under **Other servers**. Sign back in, check removal confirmation and retry an offline server independently. Details should have no focus target.
- **Settings** — Up/Down switches tabs. Right enters controls. Left returns to tabs then rail. Change slideshow interval and restart. Photos and unsupported items advance on schedule. Videos finish first.
- **[Viewer](../../apps/native/src/components/media/MediaViewer.tsx)** — Left/Right changes items, Select toggles playback and Up/Down focuses controls. Seek ±10 seconds. Back dismisses controls, playback, viewer and albums one layer at a time.

## Apple TV

On macOS install Xcode, a tvOS simulator, CocoaPods and [repo dependencies](../../README.md#prerequisites). Stop Metro and **save native changes**. Clean prebuild replaces `ios/`. Keep `EXPO_TV=1` for prebuild, pods and Metro.

```sh
export EXPO_TV=1
pnpm --filter @repo/native prebuild:ios
pnpm --filter @repo/native ios:lock
open apps/native/ios/Stowfinch.xcworkspace
pnpm --filter @repo/native client
```

Use `ios:lock` for the first build or pod changes. Review `apps/native/Podfile.tvos.lock`. For subsequent installs use `pnpm --filter @repo/native exec node scripts/ios-pods.mjs` to enforce the lock.

1. In Xcode run **Stowfinch** on tvOS 16.4+. Select Release to run without Metro. For [hardware](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices), pair on the same network via **Settings → Remotes and Devices → Remote App and Devices**. Enable Developer Mode if prompted. Select the device and signing team and use automatic tvOS signing.
2. Run the [remote checks](#remote-only-checks) with simulator and Siri Remote. Test swipes, single Play/Pause and Select events, system Back at root, Top Shelf artwork and playback after switching apps. Check saved login and [absence of phone permission prompts](../../apps/native/plugins/with-apple-tv.js).
3. To return to iPhone, save changes, stop Metro, `unset EXPO_TV`, repeat `prebuild:ios` and run `pnpm --filter @repo/native ios`. Check phone permissions and Markdown rendering.

## Browser preview

Use the [desktop preview and platform flags](../../apps/native/README.md#web-tv-preview). Switch between pointer and remote, check focus, seek and run a slideshow with and without fullscreen. Reload without flags to verify desktop and phone layouts, keyboard and rotation.

## Web TV checklist

Run the [remote checks](#remote-only-checks) in each browser and installed app.

1. Open the hosted URL without flags. Check automatic detection and reserved keys. Try the platform flag if needed.
2. Check Backspace in fields, OK on buttons and Back in menus and dialogs. At root the browser handles Back. Installed LG and Samsung apps should let you cancel or confirm exit.
3. Check codecs and media keys. Go Home during video and slideshow playback. On return, check item, position and focus. Playback waits for Play. Note OS restarts.
4. Cold-start, verify saved session and slideshow interval, then sign out.

## LG webOS

Use webOS TV 23+ and `npm install -g @webos-tools/cli`. On the same trusted network, sign into [Developer Mode](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app), enable Dev Mode, restart and enable Key Server. Add `livingroom` with the TV IP, port `9922` and user `prisoner`. Enter the private TV passphrase when retrieving the key.

```powershell
ares-config --profile tv
ares-setup-device
ares-novacom --device livingroom --getkey
pnpm.cmd --filter @repo/native package:webos
ares-install --device livingroom apps/native/build/com.stowfinch.app_0.0.1_all.ipk
ares-launch --device livingroom com.stowfinch.app
```

Run the [checklist](#web-tv-checklist) in browser and IPK. Switch from pointer to arrows without opening the pointed tile. Check focus after Back in albums, Settings and dialogs. Inspect with `ares-inspect --device livingroom --app com.stowfinch.app --open`. Extend Developer Mode before expiry to keep sideloaded apps.

## Samsung Tizen

Target [Tizen 7.0+](../../apps/native/src/tv/tizen.config.xml). Install Tizen Studio with TV and Samsung Certificate extensions. Add `tools` and `tools/ide/bin` to `PATH`.

1. On a trusted LAN, open Apps or Apps Settings, enter `12345`, enable [Developer Mode](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html), enter the **computer IP** and restart. Connect to the **TV IP** in Device Manager.
2. Create a [Samsung TV certificate profile](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html) named `StowfinchTV`. Include the TV DUID in the public distributor certificate. Preserve the author certificate for updates. Keep signing files outside Git. In Device Manager right-click the device filesystem and select **Permit to install applications**.
3. Substitute the serial from `sdb devices` below.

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

Run the [checklist](#web-tv-checklist) in Samsung Internet and the signed widget. Test media keys, H.264, WebM and unsupported media. Check first frame, stutter and Gallery scrolling.

For Web Inspector import the export as a TV web project and choose **Debug As → Tizen Web Application**. Keep project files outside the replaced export. Check DNS, TLS, request origin and [permissions](https://developer.samsung.com/smarttv/develop/faq/networking-and-connectivity.html) before changing Core. Preserve origin checks.

## Hisense VIDAA

### Browser

Run the [checklist](#web-tv-checklist). If arrows move a pointer, use OK to click. Check Settings at 1280 × 720, Gallery focus after Back, photo controls and on-screen Close. Click video center to play or pause. Compare playback time and visible frames in Gallery and the browser.

### Partner launcher

With [authorized DevKit access](https://vidaasupport.freshdesk.com/support/solutions/articles/80001177513-devkit-source-code), register the hosted URL with `?tv=vidaa-app` per firmware instructions. Launch from the app list, repeat browser checks and verify [Back requests closure](https://www.vidaa.com/wp-content/uploads/2020/12/WebApp_Development_Guide_for_VIDAA.pdf#page=20) at root. Leave Exit to the TV. Record browser-only results if a required partner key is unavailable.
