# TV checks

```powershell
pnpm.cmd --filter @repo/native test test/integration/tv-config.test.mjs test/unit/viewer.test.ts test/unit/shared-navigation.test.mjs test/components/media-viewer.test.mjs test/components/gallery-account.test.mjs test/components/gallery-grid.test.mjs
```

## Remote-only checks

Use a [TV build](../../apps/native/README.md#android-tv) on an emulator and a physical TV at 1080p or higher.

1. Sign in, restart and reconnect. Verify landscape and safe edges. Left/Right switches [Gallery, Connections and Settings](../../apps/native/src/constants/routes.tsx). Down enters content. Upload, edit and admin actions stay hidden.
2. Open nested albums, refresh and check [focus after closing the viewer](../../apps/native/src/components/gallery/GalleryBrowserGrid.tsx). Take one server offline and retry it independently.
3. Change the slideshow interval and restart. Photos and unsupported items advance on schedule. Videos play to completion.
4. In the [viewer](../../apps/native/src/components/media/MediaViewer.tsx), Left/Right switches items, Select toggles playback and Up/Down focuses controls. Test seeking ±10 seconds. Back hides controls, stops playback, closes the viewer and exits one album at a time.

## Browser preview

Run the remote-only checks on the production web export. Open the [web TV preview](../../apps/native/README.md#web-tv-preview) in a fresh desktop page, then try the TV browser without the flag. Use arrows, Enter and Escape through sign-in, Settings, menus and dialogs. Scroll several rows down and back up before opening a photo. Verify that focus stays visible, including after switching between pointer and remote.

Check video seeking, unsupported media and slideshow playback with and without fullscreen. Escape should dismiss one layer per press. Repeat without the flag on desktop and mobile to check the ordinary layouts and keyboard controls.

For shared UI changes, check phone rotation and visible web keyboard focus. Record browser and installed-app results separately for each TV.
