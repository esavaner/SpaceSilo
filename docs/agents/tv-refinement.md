# Android TV and Google TV checks

Run the [configuration](../../apps/native/test/tv-config.test.mjs) and [viewer](../../apps/native/test/viewer.test.ts) tests from the root.

```powershell
pnpm.cmd --filter @repo/native test test/tv-config.test.mjs test/viewer.test.ts
```

## Remote-only checks

Use a [TV build](../../apps/native/README.md#android-tv) on an emulator and a physical TV at 1080p or higher.

1. Sign in, restart and reconnect. Check landscape and safe edges. Left/Right moves between [Gallery, Connections and Settings](../../apps/native/src/constants/routes.tsx). Down enters content. Upload, edit and admin actions should be absent.
2. Open nested albums, refresh and return from the viewer. Check [focus restoration](../../apps/native/src/components/gallery/GalleryBrowserGrid.tsx). Take one server offline and retry it independently.
3. Change the slideshow interval and restart. Photos and unsupported items advance after the saved interval. Videos play to completion.
4. In the [viewer](../../apps/native/src/components/media/MediaViewer.tsx), switch items with Left/Right and toggle playback with Select. Use Up/Down to focus controls and seek ±10 seconds. Back should hide controls, stop playback, close the viewer and exit one album at a time.

For shared UI changes, also check phone rotation and visible keyboard focus on web.
