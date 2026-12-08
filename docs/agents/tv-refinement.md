# TV App - Working Refinement

> Refined and applied to Linear on 2026-12-08. Linear is the canonical product specification; this file remains the readable design record.
>
> Reviewed sources:
>
> - [TV App project](https://linear.app/space-silo/project/tv-app-7e67f51a7f06)
> - [SPA-74 - Build the Android TV / Google TV target and TV shell](https://linear.app/space-silo/issue/SPA-74/build-the-android-tv-google-tv-target-and-tv-shell)
> - [SPA-75 - Browse Gallery and play media on Android TV / Google TV](https://linear.app/space-silo/issue/SPA-75/browse-gallery-and-play-media-on-android-tv-google-tv)
> - [SPA-113 - Pair a TV from a signed-in phone or browser](https://linear.app/space-silo/issue/SPA-113/pair-a-tv-from-a-signed-in-phone-or-browser)
> - [SPA-114 - Add Apple TV support after Android TV](https://linear.app/space-silo/issue/SPA-114/add-apple-tv-support-after-android-tv)
> - [SPA-33 - Video playback with range streaming](https://linear.app/space-silo/issue/SPA-33/video-playback-with-range-streaming-and-video-thumbnails)
> - [SPA-69 - Focus states and keyboard / D-pad navigation](https://linear.app/space-silo/issue/SPA-69/focus-states-and-keyboard-d-pad-navigation-for-all-interactive-components)
> - [Server Connections project](https://linear.app/space-silo/project/server-connections-7d0c83aafeae)
> - Current native package and configuration: [apps/native/package.json](../../apps/native/package.json), [apps/native/app.config.js](../../apps/native/app.config.js), and [apps/native/README.md](../../apps/native/README.md)

## Product decision summary

The TV App should not attempt to cover every television operating system.

- **MVP target:** Android TV / Google TV, including devices commonly branded as Chromecast with Google TV. These are one Android TV-family target, not separate products.
- **Second target:** Apple TV / tvOS, after the Android TV flow works. It can share the TV-oriented code, but it is not an MVP release blocker while the project lacks a macOS build and physical-test path.
- **Compatibility candidate:** Amazon Fire TV. It may work from the Android work, but launcher behavior, distribution, store certification, and remote behavior must be tested separately. It is not an initial supported target.
- **Not in the MVP scope:** Samsung Tizen, LG webOS, Roku, VIDAA, vendor web runtimes, game consoles, and generic Smart TV browsers. These require separate runtimes, SDKs, packaging, or maintained compatibility testing.
- **Casting is separate:** Chromecast, AirPlay, and "send to TV" are optional playback features, not part of the TV app target.
- **MVP login:** Use the existing server URL, email, and password form. QR/device-code pairing is useful later, but it is not required to ship the TV client.
- **Shared input feedback:** Visible focus is an app-wide accessibility and keyboard behavior, not a TV-only effect. Remote/D-pad behavior may be TV-specific around the shared focused state.
- **Orientation:** Add phone and tablet landscape support at the same time by changing Expo from `portrait` to `default`. The TV shell itself remains landscape-oriented.

The first release should be a single read-only TV experience built from `apps/native`: sign in to a server, browse Gallery and albums, view photos, run a slideshow, and play supported video. It should reuse the existing server, gallery, token, range-streaming, signed-URL, and shared-component behavior instead of creating a TV-specific backend.

## What "supported" means

Support is a quality promise, not just a successful compile.

For Android TV / Google TV, the TV project is supported when:

- a clean development build installs and launches on the Android TV emulator;
- the same build is smoke-tested on at least one physical Google TV / Android TV device;
- the complete primary flow works with a remote: sign in, choose a gallery or album, focus an item, open it, go back, and start playback;
- the app behaves correctly at common 1080p and 4K landscape resolutions without content entering the unsafe screen edge;
- unsupported codecs and disconnected servers fail visibly without breaking navigation or stored connections;
- keyboard users on web and desktop see the same clear currently-focused item;
- phones and tablets remain usable in portrait and landscape, and web behavior does not regress.

Publishing to a store is an independent distribution decision. The first technical milestone can be a documented, installable Android TV APK. Store listing, review, signing automation, and vendor certification do not need to delay the feature itself.

## Platform policy

| Platform family | Position | Reason |
| --- | --- | --- |
| Android TV / Google TV | Official MVP target | Broad device coverage from one runtime, buildable on Windows, and already aligned with the Expo / React Native TV approach in SPA-74 |
| Apple TV / tvOS | Phase 2 target | The UI can be shared, but a useful build needs macOS, Xcode, signing, and Apple TV testing |
| Amazon Fire TV | Best-effort compatibility candidate | Android-adjacent and potentially useful, but it is not the same launcher, distribution, or release contract as Android TV |
| Samsung Tizen | Out of MVP scope | Separate web SDK, application packaging, and device behavior |
| LG webOS | Out of MVP scope | Separate web SDK, application packaging, and device behavior |
| Roku / VIDAA | Out of MVP scope | Separate development model and runtime |
| Smart TV web browser | Not a supported experience | Browser versions and remote input vary too much, and the current web app is not a 10-foot UI |
| Gaming consoles | Out of scope | Separate SDK, approval, and certification requirements |

Do not add another platform merely because SpaceSilo can technically render on it. A new platform should enter scope only when there is usable test hardware, a maintainable build and distribution path, and demand sufficient to justify keeping that target in the regression matrix.

## Android TV emulation and available hardware

Yes, Android TV can be emulated on Windows with Android Studio. After SPA-74 adds the TV build setup:

1. Create an Android TV / Google TV virtual device in Android Studio Device Manager. Do not use a phone AVD for this check.
2. Install/run the `EXPO_TV=1` development build in that TV AVD.
3. Use the emulator D-pad, Select, Home, and Back input for the primary flow.
4. Verify both 1080p and 4K image profiles where the machine can run them.
5. Use a physical device before calling the target supported.

The emulator is useful for navigation, focus, layouts, and repeatable development. It does not replace physical testing for remote quirks, performance, video codecs, network behavior, or TV safe-area handling.

Available test paths:

- **Standalone Android TV / Google TV device:** the best physical reference device for the MVP. It can be used on any TV as a display and tests the actual supported Android runtime.
- **Hisense TV:** this unit runs VIDAA, so it cannot install or test the Android TV / Google TV build. Record it as a future VIDAA target, not as MVP hardware coverage.
- **Samsung TV:** this unit runs Tizen and has no separate Android TV device attached, so it cannot install or test the Android TV / Google TV build. Record it as a future Tizen target, not as MVP hardware coverage.

The initial physical acceptance therefore uses the separate Android TV / Google TV device. The Hisense VIDAA and Samsung Tizen TVs stay outside the MVP matrix. Their testers may provide future requirements or UX feedback, but an installed and working app on either TV is a separate platform project rather than a validation of this one.

## MVP product scope

### Included

- Sign in to a server with URL, email, and password using the TV's normal keyboard/remote input.
- Store and reconnect the normal refresh session through the existing secure native connection flow.
- Reuse the existing multi-server connection model and per-server error handling.
- Browse only Gallery content available to the signed-in account.
- Browse albums and return from an album without losing the focused grid item.
- Open photos full screen and move with left/right on the remote.
- Run a photo slideshow with interval and shuffle controls.
- Play videos through the existing signed streaming URLs and HTTP range support.
- Pause, play, seek, and exit video playback from the remote.
- Use a landscape TV layout with large targets, clear focus, safe-edge spacing, and predictable Back behavior.
- Keep clear focus feedback for keyboard, D-pad, and assistive navigation on every platform.
- Allow portrait and landscape on phones/tablets while retaining a landscape 10-foot TV layout.
- Show unsupported video, expired session, and server/network errors as recoverable TV states.

### Not included

- Files, Notes, Backups, uploads, editing, deletion, Trash, media scanning, sharing, or account administration on the TV.
- A TV-specific data model or API.
- Transcoding, HLS, adaptive bitrate, or a server-side compatibility codec.
- QR/device-code pairing in the first TV release.
- A custom TV web runtime for vendors such as Samsung or LG.
- Casting or AirPlay receiving.
- App Store / Play Store certification as a prerequisite for the first playable build.
- LAN server discovery. SPA-42 may improve first-run setup later, but the TV flow should not depend on it.

## TV UX decisions

### First-run connection and login

The first version uses the existing server login flow:

1. The TV opens the Connections screen and asks for the server URL.
2. The URL is normalized by the same code used by phone and web.
3. The user enters email and password using the TV's on-screen keyboard or a connected keyboard.
4. The existing login endpoint authenticates the account and verifies the connection.
5. The existing native secure-storage path saves the refresh session and reconnects it after restart.

Use large TV-friendly fields, labels, errors, and focus targets, but do not add a separate TV login API. Passwords must remain masked and normal rate limits and server error handling still apply.

QR/device-code pairing remains a Backlog improvement after this flow works. It should improve convenience, not delay or replace the ordinary connection story.

### Shared focus behavior

Focused-item feedback is a shared interaction contract:

- Every interactive control has a visible focus state when keyboard, D-pad, or assistive navigation gives it focus.
- On web, use `:focus-visible` so pointer-only interaction does not leave an unnecessary focus treatment behind.
- On native TV, keep the existing `focusable` plus `onFocus`/`onBlur` state and add target-specific spatial navigation.
- Cards and controls use the same shared focus primitives and tokens; TV layout may increase size or distance from the safe edge.
- Arrow-key/D-pad movement, focus guides, and preferred initial focus can be added where a screen needs spatial rules.
- Returning from a modal, album, viewer, or dialog restores the previous focused item when it still exists.

This is not a separate TV mode of the components. It should also make the web and native app clearer with a hardware keyboard, while touch and pointer use keep their current interaction.

### Top-level TV navigation

Use one simple left-rail navigation:

- Gallery
- Connections
- Settings

The rail appears only in the top-level TV layout. It is the direct answer to the current open question about the mobile side drawer: do not port the mobile drawer interaction to a remote.

The TV-specific shell should additionally provide:

- a single preferred focus target when entering a screen;
- directional navigation at grid and row boundaries;
- Back to close viewer/slideshow first, then the album, then the current top-level flow;
- no TV-only route that depends on touch gestures.

### Orientation and landscape

Set Expo's app-level orientation to `default`, changing the current `portrait` lock. In Expo, `default` means no orientation lock, so the same native application can:

- run portrait or landscape on phones and tablets;
- rotate when the user rotates a device;
- run in landscape on an Android TV / Google TV device;
- use the same source target without a separate "mobile landscape" build.

This is a layout requirement, not just a manifest change. Screens must reflow rather than render a fixed portrait canvas. The TV work can introduce wide 10-foot layout rules, while normal phone/tablet screens need only remain readable and usable when rotated. The Gallery, connections form, settings, modal, and viewer routes are the minimum rotation checks.

No per-screen orientation dependency is needed for MVP. If a future screen genuinely requires a lock, that can be decided independently; MVP should keep the app-level behavior unlocked.

### Gallery, viewer, and slideshow

Reuse the Gallery feed, album hierarchy, previews, and signed originals where possible. The TV layer owns layout density and remote interaction, not duplicate loading or authorization logic.

The gallery grid:

- uses large thumbnails and stable spacing;
- makes the focused tile obvious through scale and outline/border treatment;
- preserves one logical focus position across data refreshes where the same item still exists;
- uses existing thumbnail derivatives and duration badges rather than full originals in the grid;
- keeps per-server errors visible and retryable.

The photo viewer:

- opens full screen;
- uses the left/right remote directions to move between items;
- shows minimal controls that hide while playing a slideshow;
- keeps slideshow interval and shuffle state local to the current viewer session.

### Video playback

Use the work completed by SPA-33:

- signed original URL;
- HTTP range streaming;
- native playback;
- seek, pause/resume, fullscreen, and mute or system volume where the target supports it.

TV playback supports the codecs the target device can decode. There is no promise that every `.mov`, `.mkv`, or codec variant will work. If the OS player cannot open a file, show a clear unsupported-media error and keep the Back action usable. Transcoding and adaptive streaming remain future work.

### Multi-server behavior

Do not create a TV-specific server store or query model.

The TV uses the existing `ServerProvider`, visible-server rules, per-server React Query keys, and saved connections. If the shared Gallery already aggregates multiple visible servers, TV Gallery uses that result; otherwise the user selects an existing connection. The TV project does not redefine what "many servers" means.

## Technical boundaries

- Use `react-native-tvos` and `@react-native-tvos/config-tv` with an `EXPO_TV=1` build path, as proposed in SPA-74.
- Keep TV code inside `apps/native` and use `Platform.isTV` or an equivalent TV-only route/layout boundary.
- Change Expo `orientation` from `portrait` to `default`; preserve portrait while enabling responsive mobile/tablet landscape and landscape TV layouts.
- Audit native Expo modules before enabling a TV build. In particular, phone-only photo-library, document-picker, sharing, or permission surfaces must not be required merely to start the TV bundle.
- Keep component focus states shared across TV, keyboard/web, and accessibility use. Add TV primitives such as `TVFocusGuideView` around navigation and grids rather than creating a parallel component library.
- Store TV refresh/session tokens with the same secure native storage used by other native connections.
- Keep TV-specific behavior testable without a vendor-branded app. The initial source target is Android TV; brand-specific work is not acceptable as a reason to fork the app.

## Refined Linear structure

### Project description

Applied project definition:

> # TV App
>
> ## Goal
>
> Browse a SpaceSilo Gallery on a television, with photos, albums, slideshows, and supported video, while using the same Expo application as mobile and web.
>
> ## Supported targets
>
> The official MVP target is Android TV / Google TV, including Chromecast with Google TV. Apple TV / tvOS is a second target after Android TV is stable. Fire TV is compatibility work to evaluate later. Tizen, webOS, Roku, VIDAA, TV browsers, and console platforms are out of scope unless separately approved.
>
> ## Scope
>
> A read-only TV client can sign in with a server URL, email, and password; manage/select existing connections; browse Gallery and albums; open photos; run a slideshow; and play device-supported video. Files, Notes, uploads, edits, deletion, casting, QR pairing, and administrative tasks stay out of the MVP.
>
> ## Approach
>
> Build the TV target from `apps/native` with `react-native-tvos` and the Expo TV config plugin. Use a landscape left-rail layout, D-pad navigation, and predictable Back behavior. Keep visible focus as shared app behavior for TV, keyboard, and accessibility users. Change the Expo orientation policy from `portrait` to `default` so phones keep portrait and gain landscape. Reuse existing Gallery, login, connection, token, signed-URL, and range-streaming code.
>
> ## Delivery policy
>
> Android TV / Google TV is the only target that blocks the MVP TV project. Apple TV requires a separate follow-up issue and may not delay Android TV delivery.
>
> ## Dependencies
>
> Shared focus states and video range streaming are complete. The TV foundation remains a prerequisite for TV content. QR pairing is Backlog convenience work and does not block the first release.

### SPA-74 - Build the Android TV / Google TV target and TV shell

SPA-74 is the foundation story, narrowed to:

- Configure `react-native-tvos`, `@react-native-tvos/config-tv`, and an `EXPO_TV=1` build profile.
- Build and launch the existing `apps/native` app as Android TV / Google TV.
- Keep phone and web builds working.
- Change `orientation` from `portrait` to `default` and verify phone/tablet portrait plus landscape behavior.
- Reuse standard URL/email/password login, secure session storage, and reconnect behavior on TV.
- Add a landscape TV shell with a left rail containing Gallery, Connections, and Settings.
- Hide phone-only navigation and unsupported media-library features on TV.
- Verify shared visible focus on TV, keyboard/web, and accessibility navigation.
- Add TV-specific preferred focus, focus guides, predictable grid movement, and Back behavior.
- Document TV build/run commands in [apps/native/README.md](../../apps/native/README.md).
- Verify an Android TV emulator and the standalone physical Android TV / Google TV device at 1080p or higher.

Remove `tvOS` from SPA-74's release acceptance. A tvOS compile may be done opportunistically, but it should not delay or define completion of the Android TV foundation.

SPA-69 is already Done and remains the shared-component prerequisite.

### SPA-75 - Browse Gallery, run slideshows, and play video on Android TV / Google TV

SPA-75 owns the TV media story:

- D-pad-navigable Gallery and albums with focused-item treatment and focus restoration.
- Full-screen image viewer with previous/next controls and a slideshow.
- Slideshow interval and shuffle.
- Video play, pause, seek, exit, and native codec failure states.
- Reuse existing signed URLs, range streaming, previews, and per-server error handling.
- Read-only behavior; no upload, edit, delete, share, or Trash actions.
- Proper viewer, slideshow, and video Back behavior.

SPA-33 is Done and SPA-74 remains the blocker. The standard login flow belongs to SPA-74 because the TV must have an ordinary authenticated connection before Gallery can load.

### SPA-113 - Pair a TV from an existing signed-in phone or browser

SPA-113 owns QR/device-code pairing as a low-priority Backlog idea. It is not part of the Android TV MVP and does not block SPA-74 or SPA-75.

Suggested story:

> As a user setting up SpaceSilo on a TV, I want to approve the TV from a device I am already signed into, so that I do not have to type my email and password with a remote.

Acceptance criteria:

- The TV accepts a server URL and requests a short-lived device code.
- The TV displays a large QR code plus a readable fallback code.
- The phone/web approval page resolves the server URL from the QR input and uses the current signed-in session to approve.
- The backend expires, rate-limits, and single-consumes pairing codes.
- Approval creates the normal authenticated TV session; the code itself is not a bearer token.
- The TV stores refresh credentials through the existing secure native path and reconnects after restart.
- Expired, rejected, invalid, and already-used codes produce retryable TV states.
- Integration tests cover issuance, expiry, single use, approval, authorization, and rate limiting.

Suggested labels: `Backend`, `Client`, `Security`, `Feature`, `Idea`.

This issue belongs to the TV App project, but remains below the standard-login client in priority. It should use the existing Server Connections and Auth APIs rather than add a TV-only auth system.

### SPA-114 - Add Apple TV / tvOS after Android TV

SPA-114 owns the separate low-priority Backlog tvOS work:

- build and run the TV shell on macOS with Xcode;
- test focus, remote, standard login, gallery, slideshow, and playback on tvOS;
- resolve any tvOS native-module or video differences;
- document Apple signing and test commands;
- decide package/store distribution separately.

This issue is blocked by the Android TV foundation and the TV media story. It cannot be treated as "optional" inside a story that is otherwise considered complete; either the tvOS issue is done or tvOS remains unclaimed.

## Dependency order

1. SPA-69 - Done.
2. SPA-33 - Done.
3. SPA-74 - TV target, shell, focus, and navigation.
4. SPA-75 - TV Gallery, slideshow, and video after SPA-74.
5. SPA-113 - Backlog QR pairing, independent convenience work after standard login.
6. SPA-114 - only after the Android TV experience is complete.

The existing Server Connections implementation is far enough along for TV to reuse its standard login, persistence, reconnect, visibility, and per-server errors.

## Manual validation matrix

The smallest useful regression matrix is:

| Check | Android TV / Google TV MVP | Apple TV later | Fire TV later |
| --- | --- | --- | --- |
| Emulator/simulator boots | Required | Required | Not required initially |
| Physical-device smoke test | Required on one representative device | Required before claiming support | Required before claiming compatibility |
| D-pad / Siri or vendor remote | Android D-pad required | Siri Remote required | Vendor remote required if supported |
| URL/email/password login and reconnect | Required | Required | Required |
| Gallery and album focus restoration | Required | Required | Required |
| Photo slideshow | Required | Required | Required |
| Signed video seek and error recovery | Required | Required | Required |
| 1080p and 4K layout | Required | Required | Required if claimed |
| Phone/tablet portrait and landscape | Required | Required | Required |
| Web/keyboard visible focus | Required | Required | Required |
| Phone and web build unaffected | Required for every TV change | Required | Required |

## Recommended resolution of current open questions

1. **Login UX:** Use the existing server URL, email, and password flow for v1. Keep QR/device-code pairing in Backlog so it does not delay the TV app.
2. **Navigation:** Use the left rail with Gallery, Connections, and Settings. Do not port the mobile drawer.
3. **Focus feedback:** Treat visible focus as shared component behavior for remote, keyboard/web, and accessibility. Keep only spatial navigation and D-pad/Back routing TV-specific.
4. **Orientation:** Change the Expo orientation from `portrait` to `default`; validate mobile and tablet landscape alongside the TV landscape layout.
5. **Platform breadth:** Ship Android TV / Google TV first. Add tvOS separately. Treat Fire TV as compatibility work, and do not claim support for web-based TV ecosystems.
6. **Available hardware:** Use the Android TV emulator and the standalone Android TV / Google TV device for MVP validation. Hisense runs VIDAA and Samsung runs Tizen, so neither can validate this native Android TV build.
7. **Distribution:** Start with a documented installable Android TV APK. Decide Play Store publication after the app passes the physical-device matrix.
8. **Codec policy:** Native device playback only. Report unsupported media; do not start transcoding as a TV-project dependency.
9. **Multi-server policy:** Reuse current Server Connections behavior and errors. Do not invent separate TV-only connection or aggregation rules.

## Remaining decisions

- Should Play Store publication be part of the first user release or a separate distribution task?
- Is there enough demand later to justify separate VIDAA or Tizen projects after the Android TV release?
- When QR pairing eventually enters scope, should it prefer a mobile deep link, a web approval route, or both?

These choices do not change the platform policy: the MVP still has one official runtime family and does not fork for individual TV brands.