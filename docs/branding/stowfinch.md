# Stowfinch · Perch

The finch keeps its blue body (`#4573B0`) and folder-shaped wing in both themes. The shelf turns white on dark backgrounds. The full-screen loader uses the light logo on a rounded white tile. The wordmark uses Inter, the app's typeface.

![Perch at 176, 52, 28 and 16 pixels in each theme, with colour and monochrome Android icons](perch-sizes.png)

The [shared vector paths](../../apps/shared/src/assets/perch.ts) and [theme colours](../../apps/shared/src/config/colors.ts) drive both the live [app mark](../../apps/shared/src/components/brand-mark.tsx) and [native artwork](../../apps/native/src/assets/images). After changing the design, run `node apps/native/scripts/render-perch.mjs` from the repository root to regenerate the icons, splash images, favicon and [Android TV banner](../../apps/native/src/assets/images/tv-banner.png). The script uses Core's Sharp dependency. Rebuild the native apps to pick up launcher and splash changes.

See the [empty-state illustrations](illustrations.md) for Perch in Gallery, Files, Notes and other screens.

## Original concepts

Each preview shows the same design in light and dark themes. The app uses warm grey `#F0EFEB` and charcoal `#0F0F0F` for its main surfaces.

[Perch](stowfinch-perch.png) · [Courier](stowfinch-courier.png) · [Fold](stowfinch-fold.png)

## Prompts

Each image was generated with the built-in image generator using the common brief followed by the corresponding concept.

Use case: logo-brand. Design a polished and original logo presentation proof for Stowfinch, a self-hosted personal cloud for photos, files and notes. Produce ONE landscape 3:2 sheet split horizontally into two perfectly equal rows edge to edge, no gutters. Top half solid warm off-white #F0EFEB, bottom half solid near-black charcoal #0F0F0F. Each row centers the exact SAME horizontal lockup at identical size and alignment: a distinct compact finch symbol on the left, comfortable gap, and the exact word "Stowfinch" (capital S then lowercase t o w f i n c h) on the right. Only text is "Stowfinch" once per row. Wordmark near-black in top row and warm white in bottom row. Match bird silhouette and details precisely in both rows and adapt colors for excellent high contrast in each theme. Generous clearspace, centered, lockup width around 76% of the canvas. Bird height approximately twice the capital letter height. Icon must be usable alone at 28px. Expert flat vector identity design. Pure solid fills, geometric economy, clean optical curves, no gradients, shadows, glow, gloss, 3D, frames, decorative lines, labels, mockups, textures or watermarks.

![perch in light and dark themes](stowfinch-perch.png)

Concept A, The Perch. A very charming compact plump little finch facing right, in profile with one dot eye and a small stout yellow triangular beak. Use a single bold horizontal shelf under the bird as its perch, the bird belly resting directly on it without legs. A graphic cutout in the wing subtly echoes a file folder tab. Broad, rounded friendly shapes, short angled tail. Use the existing app blue #4573B0 for the body, navy wing, warm golden yellow breast, and lighter periwinkle blue #91B9EE in the dark version. Wordmark in a sturdy, friendly contemporary humanist sans with subtly rounded edges and tight expert kerning.

![courier in light and dark themes](stowfinch-courier.png)

Concept B, The Courier. Spirited little teal finch in flight, facing right, with a single upturned sweeping wing and short notched tail. The beak is carrying ONE tiny angled instant photo by its corner, a bold white-bordered teal square with a simple golden sun and mountain cutout. The bird and photo visibly touch, acting as one compact symbol. A poetic graphic silhouette with only essential shapes. Deep forest teal #14665F on light, bright mint #6ED5BA on dark with a tiny contrasting eye and yellow-orange beak. Distinctive elegant bold, slightly soft old-style serif lettering, beautiful fi ligature. Aim for a timeless independent publishing house feel.

![fold in light and dark themes](stowfinch-fold.png)

Concept C, The Fold. Minimalist clever monogram. A single bold continuous folded ribbon forms an unmistakable capital S and also reads as a stylized finch in profile, with a small negative-space eye and a tiny pointed beak on the upper right terminal, the lower left terminal cut like a tail. This should be a refined abstract S-shaped bird graphic, no extra bird beside it. Use strong flat ultramarine blue #365CDB, light cornflower #89A9FF in the dark version, with ONE contrasting cut-paper tangerine orange fold on the lower curve. Clean chunky geometry. Pair with a bold crisp geometric sans wordmark with purposeful custom letter shapes, Swiss modernist.
