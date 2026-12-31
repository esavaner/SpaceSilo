# Stowfinch logo

<img src="../../apps/shared/src/assets/brand/perch.svg" width="144" alt="Perch" />
<img src="../../apps/shared/src/assets/brand/perch.svg" width="28" alt="" />
<img src="../../apps/shared/src/assets/brand/perch.svg" width="16" alt="" />

1. Edit [perch.svg](../../apps/shared/src/assets/brand/perch.svg). Keep the transparent background and the `wing` and `eye` IDs used by the Android monochrome mask.
2. Run `node apps/native/scripts/render-perch.mjs` from the root. The [renderer](../../apps/native/scripts/render-perch.mjs) updates the shared PNG and [launcher artwork](../../apps/native/src/assets/images/launcher).
3. [Rebuild native apps](../../apps/native/README.md#phone-builds) for launcher and splash changes.

## Where the logo appears

- [BrandMark](../../apps/shared/src/components/brand-mark.tsx) and the splash screen share [perch.png](../../apps/shared/src/assets/brand/perch.png) across themes. Check logo sizes on the [Components screen](<../../apps/native/src/app/(tabs)/components.tsx>).
- [Expo](../../apps/native/app.config.js) uses the launcher icon, Android adaptive layers, favicon and Android TV banner. The [Tizen and webOS exporter](../../apps/native/scripts/export-tv.mjs) resizes the launcher icon during packaging.
- [Apple TV](../../apps/native/src/assets/images/apple-tv) needs separate front and back layers at three sizes and four Top Shelf images. Update these separately when the logo changes.

See the [empty-state illustrations](illustrations.md) for screen artwork.
