# Android TV and Google TV checks

```powershell
pnpm.cmd --filter @repo/native test test/integration/tv-config.test.mjs test/unit/viewer.test.ts
```

## Remote-only checks

Use a [TV build](../../apps/native/README.md#android-tv) on an emulator and a physical TV at 1080p or higher.

1. Sign in, restart and reconnect. Verify landscape and safe edges. Left/Right switches [Gallery, Connections and Settings](../../apps/native/src/constants/routes.tsx). Down enters content. Upload, edit and admin actions stay hidden.
2. Open nested albums, refresh and check [focus after closing the viewer](../../apps/native/src/components/gallery/GalleryBrowserGrid.tsx). Take one server offline and retry it independently.
3. Change the slideshow interval and restart. Photos and unsupported items advance on schedule. Videos play to completion.
4. In the [viewer](../../apps/native/src/components/media/MediaViewer.tsx), Left/Right switches items, Select toggles playback and Up/Down focuses controls. Test seeking ±10 seconds. Back hides controls, stops playback, closes the viewer and exits one album at a time.

For shared UI changes, check phone rotation and visible web keyboard focus.
