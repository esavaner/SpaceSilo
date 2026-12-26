# Stowfinch · Perch

The finch keeps its blue body (`#4573B0`) and folder-shaped wing in both themes. The shelf turns white on dark backgrounds. The full-screen loader uses the light logo on a rounded white tile. The wordmark uses Inter, the app's typeface.

![Perch at 176, 52, 28 and 16 pixels in each theme, with colour and monochrome Android icons](perch-sizes.png)

The [shared vector paths](../../apps/shared/src/assets/perch.ts) and [theme colours](../../apps/shared/src/config/colors.ts) drive both the live [app mark](../../apps/shared/src/components/brand-mark.tsx) and [native artwork](../../apps/native/src/assets/images). After changing the design, run `node apps/native/scripts/render-perch.mjs` from the repository root to regenerate the icons, splash images, favicon and [Android TV banner](../../apps/native/src/assets/images/tv-banner.png). The script uses Core's Sharp dependency. Rebuild the native apps to pick up launcher and splash changes.

See the [empty-state illustrations](illustrations.md) for Perch in Gallery, Files, Notes and other screens.

Git retains the original Perch proof and prompt at `ab8b09e8:docs/branding` and earlier logo concepts at `c5412460:docs/branding`.
