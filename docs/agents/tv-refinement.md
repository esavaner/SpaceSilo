# Android TV and Google TV checks

Use the [native build instructions](../../apps/native/README.md#android-tv--google-tv). [SPA-74](https://linear.app/space-silo/issue/SPA-74) covers the shell. [SPA-75](https://linear.app/space-silo/issue/SPA-75) tracks playback and device acceptance.

- [Expo config tests](../../apps/native/test/tv-config.test.mjs) cover phone rotation, TV landscape and phone-only permissions. Run `pnpm.cmd --filter @repo/native test test/tv-config.test.mjs` from the root.
- [TvTabLayout](<../../apps/native/src/app/(tabs)/_layout.tsx>) limits TV routes. [TvNavigation](../../apps/native/src/components/navigation.tsx) puts the destinations in the page header. Check Left and Right between destinations, Down into content and Back out of nested views.
- Check [Gallery focus](../../apps/native/src/components/gallery/GalleryBrowserGrid.tsx) and [viewer controls](../../apps/native/src/components/media/MediaViewer.tsx) on an Android TV emulator and physical Android TV or Google TV at 1080p or higher.

## Manual checks

1. Sign in, restart and reconnect. Navigate Gallery, Connections and Settings by D-pad alone. Check safe edges and confirm there are no upload, edit or admin actions.
2. Enter nested albums, refresh and return from the viewer. Check focus restoration and per-server retry with one server offline.
3. Change the slideshow interval in Settings, restart and check that photos advance at that interval. Include a video and an unsupported codec. The slideshow should play the video to the end and move past the failed item after one interval.
4. With the viewer focused, use Left and Right to change items and Select to play or pause a video. Use Up or Down to focus the controls and seek 10 seconds in either direction. Check Back hides the controls, stops playback, closes the viewer and returns through each album in order.
5. For shared UI changes, check phone rotation and visible keyboard focus on web.
