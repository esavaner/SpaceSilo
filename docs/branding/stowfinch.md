# Stowfinch · Perch

Edit [perch.svg](../../apps/shared/src/assets/perch.svg) to change the logo. It has a transparent background, a blue finch (`#4573B0`), a folder-shaped wing and a warm brown shelf (`#A86F46`). The artwork stays the same in both themes.

<img src="../../apps/shared/src/assets/perch.svg" width="144" alt="Perch" />
<img src="../../apps/shared/src/assets/perch.svg" width="52" alt="" />
<img src="../../apps/shared/src/assets/perch.svg" width="28" alt="" />
<img src="../../apps/shared/src/assets/perch.svg" width="16" alt="" />

Run `node apps/native/scripts/render-perch.mjs` from the repository root after changing the SVG. The [script](../../apps/native/scripts/render-perch.mjs) uses Core's Sharp dependency. Keep the SVG IDs `wing` and `eye` so the Android mask can cut out those details. Rebuild native apps to pick up launcher and splash changes.

## Where the logo appears

[BrandMark](../../apps/shared/src/components/brand-mark.tsx) and the native splash screen share the generated [perch.png](../../apps/shared/src/assets/perch.png). Only the splash background changes with the theme. [Expo](../../apps/native/app.config.js) uses a [taller export of the same SVG](../../apps/native/src/assets/images/favicon.png) for browser tabs and home page shortcuts.

| Location                                                                                                               | Presentation                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Login and setup](../../apps/native/src/components/onboarding/auth-form.tsx)                                           | Up to 144 px when space permits                                                                                                                                                         |
| [Navigation](../../apps/native/src/components/navigation.tsx) and [public shares](../../apps/native/src/app/share.tsx) | 28 px beside the app name                                                                                                                                                               |
| [Full-screen loader](../../apps/shared/src/components/loader.tsx)                                                      | 40 px on a white tile for contrast against the blue gradient                                                                                                                            |
| [Components screen](<../../apps/native/src/app/(tabs)/components.tsx>)                                                 | 16, 28, 52 and 112 px                                                                                                                                                                   |
| [App icon](../../apps/native/src/assets/images/icon.png)                                                               | One opaque launcher image                                                                                                                                                               |
| Android launcher                                                                                                       | A padded [foreground](../../apps/native/src/assets/images/android-icon-foreground.png) and a [mask](../../apps/native/src/assets/images/android-icon-monochrome.png) for system tinting |
| [Android TV](../../apps/native/src/assets/images/tv-banner.png)                                                        | Banner with the Inter wordmark                                                                                                                                                          |

See the [empty-state illustrations](illustrations.md) for Perch in Gallery, Files, Notes and other screens.

Git retains the original Perch proof and prompt at `ab8b09e8:docs/branding` and earlier logo concepts at `c5412460:docs/branding`.
