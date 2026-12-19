# Android TV and Google TV checks

From the repository root, test [Expo configuration](../../apps/native/test/tv-config.test.mjs) and [viewer controls](../../apps/native/test/viewer.test.ts).

```powershell
pnpm.cmd --filter @repo/native test test/tv-config.test.mjs test/viewer.test.ts
```

## Manual checks

Use a [TV build](../../apps/native/README.md#android-tv--google-tv) on an emulator and a physical TV at 1080p or higher. Use only the remote.

1. Sign in, restart and reconnect. Check safe edges and landscape orientation. Move Left/Right between [destinations](../../apps/native/src/components/navigation.tsx) and Down into content. Expect Gallery, Connections and Settings without upload, edit or admin actions.
2. Open nested albums, refresh and return from the viewer. Check [focus restoration](../../apps/native/src/components/gallery/GalleryBrowserGrid.tsx). Take one server offline and retry it independently.
3. Change the slideshow interval in Settings and restart. Photos should use the saved interval, videos play to completion and unsupported items advance after one interval.
4. In the [viewer](../../apps/native/src/components/media/MediaViewer.tsx), switch items with Left/Right and play or pause video with Select. Use Up/Down to focus controls and seek ±10 seconds. Repeated Back presses should hide controls, stop playback, close the viewer and exit one album at a time.

For shared UI changes also check phone rotation and visible keyboard focus on web.
