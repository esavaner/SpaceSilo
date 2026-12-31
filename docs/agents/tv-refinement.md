# TV checks

```powershell
pnpm.cmd --filter @repo/native test test/integration/tv-config.test.mjs test/unit/viewer.test.ts test/unit/shared-navigation.test.mjs test/components/media-viewer.test.mjs test/components/gallery-account.test.mjs test/components/gallery-grid.test.mjs
```

## Remote-only checks

Use a [TV build](../../apps/native/README.md#android-tv) on an emulator and a physical TV at 1080p or higher.

1. Sign in, restart and reconnect. Verify landscape and safe edges. Left from the first tile of any row opens the [navigation rail](../../apps/native/src/components/navigation.tsx). Up/Down moves between Gallery, Connections and Settings. OK opens the selected page. Right returns to content and collapses the rail to icons. Login and the viewer hide the rail.
2. Move several rows down in Gallery. Go Left to the rail and Right to the same tile without losing the row. Open nested albums, refresh and check [focus after closing the viewer](../../apps/native/src/components/gallery/GalleryBrowserGrid.tsx). Upload, edit and admin actions stay hidden.
3. In Connections, add a server and sign out. Verify the card moves from Online servers to Other servers with focus on Sign in again. Sign in again and check the removal confirmation. Cards should have no focus target for server details. Take one server offline and retry it independently.
4. In Settings, use Up/Down to switch between Appearance, Language, Viewer and About. Right enters the controls. Left returns to the tabs and then to the rail. Change the slideshow interval and restart. Photos and unsupported items advance on schedule. Videos play to completion.
5. In the [viewer](../../apps/native/src/components/media/MediaViewer.tsx), Left/Right switches items, Select toggles playback and Up/Down focuses controls. Test seeking ±10 seconds. Back hides controls, stops playback, closes the viewer and exits one album at a time.

## Apple TV

Use the [tvOS build guide](../../apps/native/README.md#apple-tv). Record Xcode and tvOS versions, Apple TV model and Siri Remote generation. Separate simulator results from physical device results.

1. Run the remote-only checks. Test clicks and swipes across the rail, long Gallery rows and viewer controls. Check that Play/Pause and Select fire once. Use Menu or Back to dismiss one layer at a time, then verify the system takes over at the root.
2. Check that the icon and Top Shelf artwork render. Verify saved login after a cold launch, reconnect after a server outage and sign-out. Verify no photo, sync or notification prompts appear.
3. Test slideshow timing, seeking, unsupported media and playback after switching apps. Check an iPhone build after switching back, including phone permissions and Markdown rendering.

## Browser preview

Serve the production web export from Core on a [dedicated HTTPS origin](../../SECURITY.md#https-proxy) the TV can reach and trust. On a TV, `localhost` points to the TV itself.

On desktop, open the [TV preview](../../apps/native/README.md#web-tv-preview) in a fresh page. Use arrows, Enter and Escape through sign-in, Settings, menus and dialogs. Scroll down several rows and back before opening a photo. Switch between pointer and remote and check visible focus. Test seeking, unsupported media and slideshows with and without fullscreen. Reload without the flag on desktop and mobile to check ordinary layouts and keyboard controls. For shared UI changes, check phone rotation.

## Web TV checklist

Run the remote-only checks and these steps for each browser and installed app. Record results separately with model year, firmware, OS version, browser engine and viewport. Omit credentials, tokens and device IDs.

1. Open the hosted URL without a flag. Record automatic TV detection and any keys the browser reserves. Try the [platform flag](../../apps/native/README.md#web-tv-preview) if necessary.
2. Sign in with a test account. Check Backspace in a text field and OK on a button. Back or Return should dismiss one layer in a dropdown, the viewer, nested albums and Settings. At the root, the browser controls Back. In installed LG and Samsung apps, cancel the exit prompt with Back, reopen it and confirm Exit.
3. Check supported codecs, seeking and available media keys. Go Home during a video and a slideshow. On return, check the current item, focus and position. Playback should wait for Play. Record if the OS restarted the app.
4. Cold-start the app or reopen the same URL. Verify the saved session and slideshow interval, then sign out.

## LG webOS

Run the [checklist](#web-tv-checklist) in the browser and [installed IPK](../../apps/native/README.md#install-on-an-lg-tv). Record the [browser engine](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine). Point at another tile and switch to directional input. Focus should move there without opening it. Click an album, press Back and confirm focus returns to that album. Repeat in Settings and with a modal open.

## Samsung Tizen

Run the [checklist](#web-tv-checklist) in Samsung Internet and the [signed widget](../../apps/native/README.md#install-on-a-samsung-tv) launched from Apps. Test Play/Pause, Stop, seek and track keys. Compare H.264, WebM and an unsupported file. Record time to first frame, stutter and Gallery scroll responsiveness.

If connection fails, use Web Inspector to check DNS, TLS, the request origin and the response. Keep Core's origin policy intact. Check [widget network permissions](https://developer.samsung.com/smarttv/develop/faq/networking-and-connectivity.html) and record actual device behavior.

## Hisense VIDAA

### Browser

Run the [checklist](#web-tv-checklist). See the [VIDAA key table](https://www.vidaa.com/wp-content/uploads/2020/12/WebApp_Development_Guide_for_VIDAA.pdf#page=19) for remote codes.

If the arrows move a pointer, repeat without keyboard input. Check that Settings fits at 1280 × 720 without scrolling. Open a photo, advance to another item and use browser Back once. Gallery should restore focus to that item. Click the center of a video to start and pause it, then use the on-screen Close button. Play the same file directly in the browser and in Gallery. Record whether the time advances and frames appear.

### Partner launcher

[VIDAA Support](https://vidaasupport.freshdesk.com/support/solutions/articles/80001177513-devkit-source-code) restricts secure DevKit keys to approved partners. Record access as unavailable if the TV requires a key you do not have. A browser bookmark only tests the browser.

With authorized DevKit access, follow the partner instructions for that firmware to register the hosted test URL with `?tv=vidaa-app`. Launch from the TV's app list, repeat the browser checks, and verify that Back at the root [requests window closure](https://www.vidaa.com/wp-content/uploads/2020/12/WebApp_Development_Guide_for_VIDAA.pdf#page=20). Leave the system Exit key to the TV. Record launcher results separately, including cold launch and resume.
