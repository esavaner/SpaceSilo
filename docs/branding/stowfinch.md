# Stowfinch · Perch

The finch keeps its blue body (`#4573B0`) and folder-shaped wing in both themes. The shelf turns white on dark backgrounds. The full-screen loader uses the light logo on a rounded white tile. The wordmark uses Inter, the app's typeface.

![Perch at 176, 52, 28 and 16 pixels in each theme, with colour and monochrome Android icons](perch-sizes.png)

The [shared vector paths](../../apps/shared/src/assets/perch.ts) and [theme colours](../../apps/shared/src/config/colors.ts) drive both the live [app mark](../../apps/shared/src/components/brand-mark.tsx) and [native artwork](../../apps/native/src/assets/images). After changing the design, run `node apps/native/scripts/render-perch.mjs` from the repository root to regenerate the icons, splash images, favicon and [Android TV banner](../../apps/native/src/assets/images/tv-banner.png). The script uses Core's Sharp dependency. Rebuild the native apps to pick up launcher and splash changes.

See the [empty-state illustrations](illustrations.md) for Perch in Gallery, Files, Notes and other screens.

## Original Perch concept

Earlier names and unused logo concepts are available in Git at `c5412460:docs/branding`.

Use case: logo-brand. Design a polished and original logo presentation proof for Stowfinch, a self-hosted personal cloud for photos, files and notes. Produce ONE landscape 3:2 sheet split horizontally into two perfectly equal rows edge to edge, no gutters. Top half solid warm off-white #F0EFEB, bottom half solid near-black charcoal #0F0F0F. Each row centers the exact SAME horizontal lockup at identical size and alignment: a distinct compact finch symbol on the left, comfortable gap, and the exact word "Stowfinch" (capital S then lowercase t o w f i n c h) on the right. Only text is "Stowfinch" once per row. Wordmark near-black in top row and warm white in bottom row. Match bird silhouette and details precisely in both rows and adapt colors for excellent high contrast in each theme. Generous clearspace, centered, lockup width around 76% of the canvas. Bird height approximately twice the capital letter height. Icon must be usable alone at 28px. Expert flat vector identity design. Pure solid fills, geometric economy, clean optical curves, no gradients, shadows, glow, gloss, 3D, frames, decorative lines, labels, mockups, textures or watermarks.

![perch in light and dark themes](stowfinch-perch.png)

Concept A, The Perch. A very charming compact plump little finch facing right, in profile with one dot eye and a small stout yellow triangular beak. Use a single bold horizontal shelf under the bird as its perch, the bird belly resting directly on it without legs. A graphic cutout in the wing subtly echoes a file folder tab. Broad, rounded friendly shapes, short angled tail. Use the existing app blue #4573B0 for the body, navy wing, warm golden yellow breast, and lighter periwinkle blue #91B9EE in the dark version. Wordmark in a sturdy, friendly contemporary humanist sans with subtly rounded edges and tight expert kerning.
