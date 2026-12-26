# Stowfinch illustrations

![Eight illustrations in light and dark themes](illustrations.png)

Each row reads left to right. The first four illustrations cover empty folders, Gallery, Notes and Activity. The second four cover backups, search, sharing and Trash.

The shared [EmptyState](../../apps/shared/src/components/empty-state.tsx) displays these transparent PNGs at up to 160 pixels. Each file is 480 × 480 with the subject centred inside approximately 32 pixels of clear padding. The same artwork works on both themes.

## Generation prompts

The built-in image generator used the [Perch mark](../../apps/native/src/assets/images/splash.png) as its first reference and the corresponding illustration from commit `a629ac4a` as its second. The prompt for each image combined the following brief with the screen description below.

Use case: illustration-story. Create a professional, compact flat vector-style Stowfinch app empty-state illustration as a standalone square transparent PNG. This is a complete redesign. Reference 1 is our approved bird character Perch. Match its silhouette EXACTLY whenever drawn: a plump geometric blue finch #4573b0, broad short angular tail tilted up, navy #0b2245 wing like a folder tab, round dark dot eye, tiny triangular yellow beak and curved sunny golden breast #ffd33e. No legs or feet. Omit the black underline entirely; the subject itself replaces the perch. Reference 2 is the obsolete asset for this screen, use ONLY its functional object as guidance. Remove ALL its outer space styling. The new design must feel like the simple flat bird in reference 1.

Art direction: one clear integrated scene in flat, smooth solid fills with rounded corners, few big shapes, precise silhouettes, iconic and warm, simple enough to instantly read at 80px on BOTH white and near-black. Blue #4573B0, navy #0B2245, golden yellow #FFD33E, amber #F3A41F, sky blue #AFD4F1, warm ivory. Use sharp edges and minimal detail, no dark outlines. Absolutely NO rockets, planets, stars, sparkles, orbit rings, starscape, generic embellishments, speckles, leaves, shadow, texture, gradients, lighting, 3D, background sticker, framing square, badge behind scene, letters, labels, captions, text, watermarks or extra scenery. Clean true alpha transparency right up to object edges and inside any holes. Center a single balanced composition filling 84% of the square, with generous equal transparent clearance and NOTHING clipped.

### [Default and Files](../../apps/shared/src/assets/empty.png)

Default empty files. One empty open golden yellow cardboard archive box, viewed from slightly above, medium blue interior, broad flaps folded out and short dark horizontal handle slot on front. ONE small matching Perch bird, facing right, sitting comfortably ON TOP of the box's upper left back rim as its perch, looking out over the empty box. The bird width is about 42% of the whole subject. Give the bird room above the opening so it reads clearly against transparency. No objects in the box.

### [Gallery](../../apps/native/src/assets/images/gallery.png)

Empty photo gallery. A pair of slightly rotated overlapping instant photo prints, back print golden yellow and front print with a warm ivory border and the simplest scenic picture inside: flat sky blue sky, single round gold sun and two overlapping blue mountain silhouettes. A small matching Perch finch facing LEFT sits on the top right border of the front photo as its perch, outside the photograph. Its width is around 40% of the whole scene. No separate lines floating in the sky.

### [Notes](../../apps/native/src/assets/images/notes.png)

Empty notes. A slightly tilted blue-backed ivory spiral notepad with three broad short sky-blue strokes for writing and a chunky sharpened yellow pencil diagonally along the right edge. ONE small matching Perch finch sits on the upper left top edge of the notebook, looking right towards the pencil. Its width is around 40% of the whole illustration. Bindings are simple chunky blue loops. Absolutely no symbols or artwork on the paper apart from the three short horizontal strokes.

### [Activity](../../apps/native/src/assets/images/notifications.png)

No new activity. One sunny yellow notification bell, slightly tilted with an amber side and a single blue clapper, two simple curved blue sound strokes on each side. ONE small matching Perch finch facing right is comfortably balanced on the very top of the bell as if it were the perch. Its width around 45% of the composition. Clear bird silhouette above the gold curve. No other objects.

### [Backups and Sync](../../apps/native/src/assets/images/backup.png)

Device sync and server backup. Two stacked medium blue rounded server units with a single pale horizontal slot and yellow circular status light on each. A flat yellow circle with two bold navy curved sync arrows in front of the bottom right corner of the server stack. One small matching Perch bird sitting on top of the upper server like a shelf, just to the left of center, facing right. Its width around 46% of the composition. Do not cover the bird with arrows.

### [Search and missing pages](../../apps/native/src/assets/images/search.png)

No search results. A single tilted magnifying glass with a chunky medium blue rim, pale sky-blue solid lens, and bold golden yellow handle pointing to the lower right. Through the circular lens we see the full matching Perch finch in profile facing right, enlarged to fill the pale lens, clearly separated from the rim. The bird is the ONLY object inside the lens. No black underline, no line, no additional bird, no shine or reflections.

### [Sharing and guest links](../../apps/native/src/assets/images/sharing.png)

Shared links. One broad warm golden yellow closed mail envelope with a triangular folded flap, slightly darker amber fold, simple and geometric. Two small matching blue Perch finches facing each other sit next to each other on its top edge, the left facing right, the right facing left. Each bird is about 42% of the envelope width; keep a clear gap between the beaks. Envelope replaces the perch. No hearts, no seals, no swooshes or other objects.

### [Trash](../../apps/native/src/assets/images/trash.png)

Empty trash. One clean tapered blue wastebasket with three vertical pale blue rounded slots. A flat golden lid with a blue handle lies almost horizontally on the bin, slightly tilted. A single small matching Perch bird is perched on the LEFT part of the yellow lid, facing right, with a clear silhouette. Bird about 47% of the whole composition. The bird is on top of the lid, entirely outside the bin. No litter.
