# Stowfinch logo

<img src="../../apps/shared/src/assets/perch.svg" width="144" alt="Perch" />
<img src="../../apps/shared/src/assets/perch.svg" width="28" alt="" />
<img src="../../apps/shared/src/assets/perch.svg" width="16" alt="" />

1. Edit [perch.svg](../../apps/shared/src/assets/perch.svg). Keep the transparent background and the `wing` and `eye` IDs used by the Android monochrome mask.
2. Run `node apps/native/scripts/render-perch.mjs` from the root. The [renderer](../../apps/native/scripts/render-perch.mjs) uses Core's Sharp dependency.
3. [Rebuild native apps](../../apps/native/README.md#phone-builds) for launcher and splash changes.

## Where the logo appears

[BrandMark](../../apps/shared/src/components/brand-mark.tsx) and the splash screen share [perch.png](../../apps/shared/src/assets/perch.png) across themes. [Expo](../../apps/native/app.config.js) uses the generated favicon, launcher images and TV banner. Check logo sizes on the [Components screen](<../../apps/native/src/app/(tabs)/components.tsx>).

[Empty-state illustrations](illustrations.md) use separate PNGs.
