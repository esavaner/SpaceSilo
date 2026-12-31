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

Run the remote-only checks on the production web export. Open the [web TV preview](../../apps/native/README.md#web-tv-preview) in a fresh desktop page, then try the TV browser without the flag. Use arrows, Enter and Escape through sign-in, Settings, menus and dialogs. Scroll several rows down and back up before opening a photo. Verify that focus stays visible, including after switching between pointer and remote.

Check video seeking, unsupported media and slideshow playback with and without fullscreen. Escape should dismiss one layer per press. Repeat without the flag on desktop and mobile to check the ordinary layouts and keyboard controls.

For shared UI changes, check phone rotation and visible web keyboard focus. Record browser and installed-app results separately for each TV.

## LG webOS

Record model, firmware, webOS version, viewport and [browser engine](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine). Test the hosted page and [installed IPK](../../apps/native/README.md#install-on-an-lg-tv) separately.

1. Run the remote-only checks. Point at a different tile, switch to directional input and verify the cursor hands off focus without opening it. Click an album, press Back and confirm focus returns to that album. Repeat in Settings and with a modal open.
2. Use Back in the viewer, a nested album and Settings. At the installed app root, cancel the exit prompt, then confirm exit. Reopen and verify session and preferences. In the browser, check that root Back stays with the browser.
3. Switch to Home while a slideshow or video is playing. Return to the app and check the item, focus and paused state. Test seeking on screen and any available media keys. Record codec failures and whether the TV resumed or restarted the app.

## Samsung Tizen

Record separate results for Samsung Internet and the [installed widget](../../apps/native/README.md#install-on-a-samsung-tv). Include the model year, firmware, Tizen version, reported browser engine and viewport. Omit device IDs, credentials and tokens.

1. In the browser, open the hosted URL without a flag, then try `?tv=tizen` if needed. Run the remote-only checks. Record any keys reserved by the browser. At the Gallery root, Return stays under browser control.
2. Launch the signed widget from Apps. Sign in, verify Backspace in text fields, then cold-start again to check session persistence. Test Return in a dropdown, the viewer, a nested album and Settings. Each press dismisses one layer. At the root, cancel the exit confirmation with Return, then reopen it and confirm Exit with the remote.
3. Test the available Play/Pause, Stop, seek and track keys. Compare playback of representative H.264 and WebM files and an unsupported file. Record codecs, time to first frame, stutter and Gallery scroll responsiveness. Check that Home during playback pauses the video or slideshow. On resume, check focus, position and explicit Play. Record if the OS relaunched the app.
4. If connection fails, use Web Inspector to check DNS, TLS, the request origin and the response. Keep Core's origin policy intact. Check the [widget network permissions](https://developer.samsung.com/smarttv/develop/faq/networking-and-connectivity.html) and record actual device behavior.

## Hisense VIDAA

Use the production web export served by Core on a [dedicated HTTPS origin](../../SECURITY.md#https-proxy). The TV needs a reachable hostname and a trusted certificate. A computer's localhost URL points to the TV itself when typed on the TV.

### Browser

1. Record the TV model, firmware, VIDAA version and browser engine if reported. Open the home URL without a flag. Record whether it opens the TV layout automatically, then try `?tv=vidaa` if necessary.
2. Sign in with a test account. Check Backspace in a text field, OK on a button, and Back in a dropdown, a nested album and the viewer. At the Gallery root, Back belongs to the browser. The [VIDAA key table](https://www.vidaa.com/wp-content/uploads/2020/12/WebApp_Development_Guide_for_VIDAA.pdf#page=19) lists the numeric codes used by the adapter.
3. Run the remote-only checks above. Record the file formats tested and any keys the browser reserves. Leave during video and slideshow playback, then return. Check focus, the current item and that playback waits for Play. Record if the TV reloads the page instead.
4. If the arrows move a pointer, repeat without keyboard input. Check that Settings fits at 1280 × 720 without scrolling. Open a photo, advance to another item and use browser Back once. Check that Gallery restores focus to that item. Click the center of a video to start and pause it, then use the on-screen Close button. Compare playback of the same file directly in the browser and in Gallery. Record whether the time advances and whether frames appear.
5. Close and reopen the same URL. Verify the saved session and slideshow interval, then sign out. Record whether storage survived the restart. Never include tokens, passwords or device identifiers in the issue.

### Partner launcher

[VIDAA Support](https://vidaasupport.freshdesk.com/support/solutions/articles/80001177513-devkit-source-code) restricts secure DevKit keys to approved partners. Record access as unavailable if the TV requires a key you do not have. A browser bookmark only tests the browser.

With authorized DevKit access, follow the partner instructions for that firmware to register the hosted test URL with `?tv=vidaa-app`. Launch from the TV's app list, repeat the browser checks, and verify that Back at the root [requests window closure](https://www.vidaa.com/wp-content/uploads/2020/12/WebApp_Development_Guide_for_VIDAA.pdf#page=20). Leave the system Exit key to the TV. Record launcher results separately, including cold launch and resume.
