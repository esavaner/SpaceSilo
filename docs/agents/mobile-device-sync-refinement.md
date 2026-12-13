# Mobile Device Sync - Working Refinement

> **Implementation update, 2026-12-13** — See the [photo backup audit](mobile-device-sync-audit.md) for the code at `d157d81`, measurements and known gaps. The execution order below is historical. SPA-121, SPA-122, SPA-124 and SPA-126 are Done. SPA-123 and SPA-125 remain in Backlog. Gallery checks loaded photos without a profile, but broader startup checks and status freshness are tracked in [SPA-129](https://linear.app/space-silo/issue/SPA-129/keep-photo-status-current-without-a-scheduled-backup-profile).

> Refined and applied to Linear on 2026-12-13 (superseding the 2026-12-07 v1 refinement). Linear is the canonical product specification; this file remains the readable working/design record.
>
> Reviewed sources:
>
> - [Mobile Device Sync project](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b)
> - Shipped v1 foundation (Done):
>   - [SPA-77](https://linear.app/space-silo/issue/SPA-77/browse-device-photos-with-backed-up-status), [SPA-73](https://linear.app/space-silo/issue/SPA-73/upload-selected-device-photos-manually), [SPA-111](https://linear.app/space-silo/issue/SPA-111/back-up-device-photos-on-a-schedule), [SPA-117](https://linear.app/space-silo/issue/SPA-117/enable-phone-photo-access-by-default-with-permission-recovery), [SPA-118](https://linear.app/space-silo/issue/SPA-118/open-automatic-sync-upload-queue-from-sync), [SPA-119](https://linear.app/space-silo/issue/SPA-119/keep-device-photo-loading-fast-and-stable), [SPA-120](https://linear.app/space-silo/issue/SPA-120/deduplicate-local-and-server-gallery-media-tiles)
> - Next phase — performance, Camera Roll default & always-on Gallery status:
>   - [SPA-124](https://linear.app/space-silo/issue/SPA-124/make-server-device-media-verification-and-upload-finalization-fast)
>   - [SPA-121](https://linear.app/space-silo/issue/SPA-121/replace-device-media-json-caches-and-queue-with-local-sqlite-ledger)
>   - [SPA-126](https://linear.app/space-silo/issue/SPA-126/default-gallery-and-sync-to-camera-roll-with-automatic-status-icons)
>   - [SPA-122](https://linear.app/space-silo/issue/SPA-122/optimize-device-sync-pipeline-with-batch-dedup-streaming-batches-and)
>   - [SPA-125](https://linear.app/space-silo/issue/SPA-125/generate-uploaded-media-thumbnails-and-previews-asynchronously)
>   - [SPA-123](https://linear.app/space-silo/issue/SPA-123/use-native-streaming-sha-256-hashing-for-device-media)
> - Related / future:
>   - [SPA-110](https://linear.app/space-silo/issue/SPA-110/free-device-storage-after-verified-backup) — free device storage after strict verified backup
>   - [SPA-72](https://linear.app/space-silo/issue/SPA-72/local-file-access-upload-from-device-saveshare-to-device) — Files picker / save / share
>   - [SPA-112](https://linear.app/space-silo/issue/SPA-112/automatically-purge-gallery-trash-after-an-optional-retention-period) — optional Gallery Trash retention

## Product decision summary

Mobile device photo backup is one-way:

- The phone is the source.
- The selected server is the backup destination.
- The backup always belongs to the signed-in user's personal group on that server.
- Several users on one server back up to separate personal groups.
- **Camera Roll only by default:** Gallery device browsing and automatic sync target the device's **Camera Roll** by default. Other folders/albums (such as Screenshots, Downloads, or third-party app folders) are skipped by default and only synced when the user explicitly adds them as a **Sync album** mapping.
- **Always-on per-photo sync status in Gallery:** Gallery automatically checks and displays single-photo sync status for visible device media against the active server **even when automatic sync is disabled**. The manual **Check backup status** button is removed.
- **Immutability-trusting fast verification:** Assume media bytes are immutable once captured on device (only path/URI can change) and immutable once stored on server (stored hashes never change). On device, key cached hashes and sync state by `(platformAssetId)` while `(size, modificationTime)` still matches — ignoring path/URI changes. On server, trust `MediaFile.hash` + `stat(size)` during routine `check()`/`start()` verification rather than re-hashing every stored file from disk on every sync. Reserve strict cryptographic disk verification for periodic integrity scrubs and destructive local cleanup (`SPA-110`).
- Device-side deletion, server-side trash, and server-side reorganization do not silently cause actions in the other direction.
- Server Trash counts as previously uploaded, not as a healthy backup or permission to delete the device original. Automatic sync never restores or reuploads intentionally trashed/purged content.
- Permanent server deletion leaves an account-owned deletion marker. Backing up the same logical content again requires an explicit `Back up again` action.
- Moving an uploaded item to another group later must not make the device think it has never been uploaded.
- One device has one automatic backup sync configuration.
- Automatic sync is schedule-based with fast incremental skipping via a local SQLite ledger, plus periodic full reconciliation.
- Automatic sync status is shown in the app, not as routine OS device notifications.
- Sync configuration is device-local. Server Gallery albums and media are separate server entities.

Shared-group upload is a separate, ordinary Gallery action. It is not part of automatic device backup.

## Scope

### Included

- Browse the phone's photos and videos.
- Select device source albums/folders for backup.
- Map device sources to target server Gallery albums.
- Check whether a logical asset is safely backed up.
- Manually upload selected device photos.
- Scan and upload missing photos on a configurable schedule.
- Resume interrupted uploads.
- Show and retry failures.
- Handle sidecars, Live Photos, and motion-photo equivalents as logical pairs/groups.

### Not included in the first implementation

- Freeing space on the phone.
- Bidirectional photo synchronization.
- Backing up different users into one shared group.
- Automatically organizing existing server files.
- A watched desktop sync folder.
- Windows cloud placeholders and Files On-Demand behavior.

## Core concepts

### Device and server ownership

Use these terms consistently:

| Entity | Lives on | Meaning |
| --- | --- | --- |
| Default Camera Roll | Device | The OS camera photo/video collection (Android `Camera` / `DCIM/Camera`; iOS primary Camera Roll / `Recents` excluding screenshots/non-camera albums where distinguishable). Displayed in Gallery and backed up automatically by default |
| Device source album/folder | Device | Any additional OS-provided local collection (Screenshots, Downloads, app folders). Excluded by default; opted in by adding a Sync album |
| Sync profile | Device | The one automatic backup configuration stored by this app installation |
| Sync album | Device | A local configuration record pairing one opted-in source root with one target server Gallery album |
| Local SQLite ledger (`expo-sqlite`) | Device | Durable per-asset hashes, per-`(serverId, accountId)` verified sync status, upload queue checkpoints, and album placement acknowledgements (replaces v1 flat JSON files) |
| Server Gallery album | Server | An ordinary Gallery album record that groups server media for display |
| Server media file | Server | The uploaded original and any related files |
| Server upload receipt/session | Server | Records commit identity or resumable transfer state for an account |

Unless a section explicitly says `Server`, sync configuration and sync-album status in this document are device-local. The server never owns a `Sync album` entity and deleting one never means deleting a server Gallery album.

### Gallery media tile status icons

Gallery always displays single-photo sync status on local/matched tiles (even when automatic sync is disabled), with no manual **Check backup status** button:

| Gallery tile icon | Color | State |
| --- | --- | --- |
| `Icon.Smartphone` | Gray (`colors.text.secondary`) | On device only (`local-only`) |
| `Icon.Cloud` | Green (`colors.success.default`) | Successfully backed up (`on-server`) |
| `Icon.CloudUpload` | Yellow (`colors.warning.default`) | Actively syncing, uploading, or checking (`queued`, `hashing`, `checking`, `uploading`) |
| `Icon.CloudAlert` | Red (`colors.error.default`) | Failed sync or needs attention (`failed`, `collision`, `partially-backed-up`, `in-server-trash`, `deleted-on-server`, `unknown`) |
| *(no icon)* | — | On server only (server media with no matched local device copy) |

### Immutability & fast verification model

To keep syncing and always-on Gallery badges fast on libraries of thousands of photos:

- **Device side (`SPA-121`, `SPA-123`):** Assume captured media bytes are immutable unless edited in place. Key cached SHA-256 hashes and sync ledger entries by `platformAssetId` and validate against `(size, modificationTime)` — **never** include `uri`/path in the cache key. Path/container moves cause zero re-hashing, while genuine in-place edits (which change `modificationTime` or `size`) automatically invalidate the cached hash and trigger re-verification.
- **Server side (`SPA-124`):** SpaceSilo never mutates stored media files under `_media/YYYY/MM/`. During routine `POST /gallery/device-media/check` and `POST /gallery/device-media/upload` deduplication, `DeviceMediaService.verifyCandidate()` trusts `MediaFile.hash` + `fs.promises.stat()` (`isFile()` and `size === file.size`) instead of reading and SHA-256 hashing gigabytes of stored files on every run.
- **Safety boundary:** Strict cryptographic disk re-hashing is reserved for an optional/scheduled integrity scrub and for destructive local storage cleanup (`SPA-110`).

### Sync profile

The sync profile is stored on one device and belongs to one server connection and app installation. It includes:

- target server connection;
- the user's personal group, resolved from the signed-in account;
- implicit default scope: Camera Roll only;
- optional user-configured Sync album mappings (to opt in additional device folders/albums and/or link items to target server Gallery albums);
- network rule;
- charging-only rule;
- sync interval, defaulting to one day;
- automatic filename-collision policy;
- enabled/disabled state.

Only one automatic backup sync profile exists on a device. To edit it, the user first disables it. Re-enabling or saving the enabled profile requests a sync immediately, subject to network, power, permission, and OS constraints, and establishes the next scheduled run.

The target group is not user-selectable in the automatic device backup flow. Manual uploads remain available as separate, ad hoc actions.

### Sync album

A sync album is an arbitrary device-side mapping, not an owner of files and not a server entity. It pairs one opted-in local source album/folder root (such as Screenshots, Downloads, or a specific camera album) with one target server Gallery album.

The Sync page displays one status icon per sync album. The icon and its text are local to this device's sync profile; the target server Gallery album does not gain a global `sync` status.

| Sync page icon | Sync album state |
| --- | --- |
| Green cloud (`Icon.Cloud`) | Synced: a complete scan of the configured permission/source scope freshly verified all required components and resolved requested album placement |
| Red cloud with exclamation (`Icon.CloudAlert`) | Needs attention: incomplete verification, missing/skipped components, trashed/purged content, unresolved album placement, or an unavailable source, target, permission, or session |
| Grey cloud off (`Icon.CloudOff`) | Disabled or Delayed |
| Yellow cloud upload (`Icon.CloudUpload`) | Running, Waiting, Interrupted, or awaiting the first complete verification |

The next scheduled run is separate text, not an icon override: a healthy album remains green while its next run is scheduled. Narrowed/limited permissions, unreadable originals, unavailable pair components, and skipped collisions cannot produce green merely because the queue is empty. A completed run can report exclusions or unresolved work without being a successful healthy backup. Intentional server deletions remain visible, but are not repeatedly retried or announced as new failures each run.

Deleting or removing a sync album is a device-only operation. The device deletes the mapping from its local sync profile. It sends no delete request to the target server Gallery album and it does not:

- delete the device source album/folder or its local media;
- delete the target server Gallery album;
- delete server media files;
- remove any media already linked to that server Gallery album;
- invalidate server upload receipts for already uploaded media.

Creating a new sync album with the same source and target is a new device-side mapping. It is not restoration of a server object. If the target server Gallery album still exists, the next scan verifies existing receipts/content and links existing items where needed instead of uploading exact duplicates.

Deleting the target server Gallery album is a separate Gallery action. It removes that server album and its membership relationships according to ordinary album behavior, not the uploaded media files. The device sync mapping still exists but becomes `Needs attention` the next time it checks. The device does not recreate or guess a replacement server album; the user must remove/reconfigure the local sync album.

| User action | Device result | Server result |
| --- | --- | --- |
| Remove a sync album in Sync settings | Delete only the local source-to-target mapping | No request; target Gallery album, files, membership, and receipts remain |
| Create the same sync album again | Create a new local mapping identity and scan on enable/save | Reuse the target Gallery album and existing receipts; do not duplicate exact content |
| Delete the target server Gallery album in Gallery | Existing local mapping becomes `Needs attention` when checked | Delete only the album record/memberships according to Gallery rules; media files remain |
| Delete local source media or its source folder | The next scan stops finding it at that source | Nothing is deleted |

### Logical asset

The queue works with logical assets rather than treating every file independently.

A logical asset may contain:

- a photo or video;
- an editable sidecar such as RAW, XMP, JSON, or AAE;
- an iOS Live Photo pair;
- an Android motion-photo component when exposed separately by the platform.

The logical asset is complete only after all required components have a committed server result. Track a component manifest containing each required role and its content hash. A known required component that the OS cannot provide is unavailable, not silently optional.

In the first implementation, exact-asset deduplication requires the same complete component manifest, not just the same main-image hash. The same JPEG with different Live Photo videos or edit sidecars is not the same logical asset. Do not attach different companions to one shared media record. Reuse acknowledged components when resuming the same asset identity; a partial match to another asset does not establish a complete duplicate or require cross-asset physical-file sharing.

### Same content at multiple device locations

Content identity is independent from source path.

If the user has the same complete logical asset (all required component roles and bytes) in `Downloads` and `Camera Roll`:

1. The first occurrence may create one Gallery media record with one physical file per required component.
2. The later occurrence matches by complete component manifest.
3. The second source occurrence gets its own receipt and any mapped album membership.
4. No second copy of those component files is written.
5. The configured collision policy is not involved because this is exact-content deduplication, not a filename collision.

The device-local receipt cache and the account-owned server receipts retain both source locations. The first committed original filenames are used for the shared component files unless future work adds source aliases.

If the same complete logical asset is exposed from two configured device source locations, a scheduled scan therefore reuses one server media record and its component files, linked to both applicable target server Gallery albums.

### Server upload receipt

Upload completion must create a durable receipt owned by the server account. It should identify:

- the device installation;
- a device-side asset identifier when available;
- the sync mapping or source location where the device observed it;
- the content hash of each component;
- stable server media/file IDs;
- enough state to re-check that the item still exists;
- the complete required-component manifest and verified content versions, not just a media ID that could later refer to changed bytes;
- source/mapping placement acknowledgements independent from byte-transfer completion.

The receipt must not expose host paths.

This receipt is needed because `hash exists in personal group` alone is not sufficient after the user moves the item to another group.

Receipts, Trash lifecycle state, and intentional-purge markers must survive Gallery index reset/rebuild and must not cascade away with deleted media rows. Reindexing cannot resurrect tracked Trash/purged content; only an explicit restore/rebackup changes that lifecycle. Reset can recreate media IDs without deleting originals: a missing index record during reset is `Unknown`, not evidence of physical deletion. Rebind a receipt only after verifying its complete content manifest within the account's accessible scope; preserve `Unknown` if the result is ambiguous. A replacement at the same path or media ID never verifies an older hash.

### Backup states

The UI should use honest states:

| State               | Meaning                                                                 |
| ------------------- | ----------------------------------------------------------------------- |
| Unchecked           | This target has not yet checked the asset                               |
| Checking            | The device is hashing or waiting for the server check                   |
| Local only          | A successful check proved there is no valid backed-up copy              |
| Partially backed up | Some logical-asset components are committed                             |
| On server           | All required components were freshly verified                           |
| In server Trash     | Previously uploaded, but not a healthy backup or safe for local deletion |
| Deleted on server   | Intentionally purged; automatic reupload is suppressed                   |
| Unknown             | The check could not be completed                                        |
| Queued              | The asset is waiting to upload                                          |
| Waiting             | The asset is waiting for network, power, permission, or login attention |
| Uploading           | Transfer is active                                                      |
| Needs attention     | The user or device must intervene                                       |
| Failed              | The upload failed and can be retried                                    |
| Canceled            | The user canceled this item                                             |

An unsuccessful or offline status check must not become `Local only`.

Backup health, transfer state, and album placement are separate facts. `On server` does not mean `In the requested album`; a deduplicated upload still needs a source receipt and any new requested album membership.

### Server Trash, purge, and deletion intent

- Inspect the account-owned receipt/deletion state before treating a hash miss as new upload work. Never use a personal-group hash fallback to bypass a known intentional deletion.
- Trashing a backed-up asset yields `In server Trash`. Do not upload it again, restore it, or add it back to active albums automatically. It remains in Trash until an explicit restore or permanent purge.
- Permanently purging it yields `Deleted on server`. Retain an account-owned tombstone for the affected receipt and complete logical-content manifest, independent of source path, mapping, and device installation. Recreating a mapping, reinstalling the app, or finding the same asset at another path must not bypass that marker on the same account/server.
- Offer an explicit `Back up again` action. For Trash, offer an explicit restore when authorized; neither ordinary manual selection nor a scheduled run silently clears deletion intent. Rebackup after purge must be confirmed and clears only the applicable marker as part of a successful new commit; a failed attempt keeps suppression.
- Restoring the original server item allows fresh verification and healthy backup status again.
- An unexpected missing physical file without an intentional-deletion marker is different: verify absence outside an index reset, then allow repair from a still-available local original. Uncertainty remains `Unknown`.
- Markers are scoped to the owning account/server and never reveal inaccessible group information. Do not automatically delete them with a future Trash-retention cleanup.
- Persist lifecycle/deletion intent before removing server bytes, and serialize it against upload finalization. Finalization must recheck current intent: a stale preflight, resumed session, or retried acknowledgement cannot resurrect content trashed/purged while transfer was in flight. Only an explicit authorized restore/rebackup may override the applicable intent.

Future automatic Trash retention, for example 30 days from `deletedAt`, must use these same purge semantics. It is separate Gallery work, not part of device sync.

Example: backup succeeds, the user trashes the server photo, then selects Free Up Space. SpaceSilo refuses local deletion because the only verified server copy is in Trash. The device original remains. A later retention purge removes the server copy and retains the marker; scheduled sync leaves the local original alone instead of uploading it again. The user must restore before purge, or explicitly back up again afterward.

## Storage and album behavior

### Physical storage

Completed media still uses the existing Gallery layout:

```text
STORAGE_PATH/<personalGroupId>/_media/YYYY/MM/<name>
```

The year/month comes from original capture time when available, with upload time as fallback.

Selecting a target server Gallery album must not change that physical layout.

### Device-to-server sync album mapping

One device source album/folder root can map recursively to:

- an existing server Gallery album;
- a new server Gallery album;
- an existing server Gallery album nested under another server album.

Examples:

```text
Device Camera, including descendants      -> Server Personal / Camera
Device Screenshots, including descendants -> Server Personal / Screenshots
Device Downloads, including descendants   -> Server Personal / Downloads
```

The target server Gallery album may itself be nested in another server Gallery album. This is a destination choice and does not mirror the device source folder tree.

The mapping is device-side metadata that references a server Gallery album. The original file still lives in the server's `_media/YYYY/MM/` storage; album membership is an independent Gallery relationship.

Rules:

- Device albums are identified by stable device IDs, not only names.
- Selecting a device folder root recursively includes every supported media item in that folder and all nested subfolders.
- All recursively discovered items belong to that one sync album and target the same server Gallery album.
- Nested source folders do not create nested server albums, additional sync albums, or a mirrored directory tree.
- A new subfolder created below an included root is included by the next scheduled scan.
- Platform media APIs that expose only flat albums cannot represent a filesystem hierarchy; for those sources, one selected album is one sync album containing every item the platform returns for that album.
- A photo in multiple explicitly configured sync albums is uploaded once and linked to every applicable target server Gallery album.
- A new top-level device source outside the selected roots is not backed up until the user explicitly creates another sync album for it.
- A source album may be excluded without deleting any server content.
- If a source album/folder ID or target server Gallery album no longer resolves, the device sync album becomes `Needs attention`.
- If the device/OS changes a source album or folder identity, SpaceSilo does not match it by display name. The mapping stays broken and the user must remove it and configure a new sync album.
- A broken mapping is not repaired, remapped, or reorganized automatically.
- Changing or recreating a device mapping does not move, reupload, or delete existing server files. The next scan verifies content and applies future album membership where appropriate.

Album placement is additive once per logical asset and mapping, not continuous server-organization repair:

- On the first successful placement for a new mapping, link eligible existing content as well as newly uploaded content, and acknowledge placement separately from upload completion.
- Once acknowledged, an intentional server-side album unlink is honored; later scans of that same mapping do not add it back. A new mapping or explicit user-requested placement can link it again.
- If a verified asset moved to another group, keep `On server` backup status but report `Backed up, not in target album`: Gallery forbids cross-group album membership. Do not copy/move/reupload it just to satisfy the old mapping.
- A placement failure does not invalidate committed bytes, but it does prevent reporting that requested placement as complete.

## Action walkthrough

Routine authentication, request validation, and access checks are assumed for every action and are intentionally omitted below.

## 1. First open and permission setup

### Device

1. Explain what SpaceSilo will read and why.
2. Request native photo/video-library access.
3. If the user grants limited access, show how to change the selected assets.
4. Enumerate source albums and supported media.
5. Read thumbnails and metadata without creating upload work.

### Server

No server action is required until the user selects a server connection and starts a status check or backup.

### Platform notes

- Android uses MediaStore and granular/read-only photo and video permissions.
- Android motion photos need capability detection and a graceful fallback to the main asset.
- iOS must support limited Photo Library authorization.
- iCloud-backed assets can be logical assets without immediately available original bytes. They enter `Waiting` or `Needs attention` if iOS cannot provide the original.
- iOS Live Photo pairing must be resolved as one logical asset.

## 2. Select a backup destination

### Device

1. User selects an existing server connection/account.
2. The app resolves and displays that user's personal group.
3. The user cannot select a shared group in this Device Sync flow.
4. The personal group becomes the fixed target for manual and automatic device backup on that connection.
5. Only one automatic backup sync profile can exist on the device. Selecting another target requires disabling and editing the existing device-side profile.

### Server

The server returns the user's personal group identity. It does not require the client to nominate a group for future sync requests.

## 3. Browse local media and automatic backup status

### Device

1. Enumerate visible **Camera Roll** assets by default (Android `Camera` / `DCIM/Camera`; iOS Camera Roll / `Recents` excluding screenshots/non-camera albums where distinguishable).
2. Look up cached hashes and per-`(serverId, accountId)` status in the local SQLite ledger (`expo-sqlite`), validating by `(platformAssetId, size, modificationTime)` without requiring a matching `uri`.
3. For assets without a cached hash, hash each component (moving to native streaming SHA-256 in `SPA-123`) and persist in SQLite.
4. Automatically batch-check unchecked assets via `POST /gallery/device-media/check` (up to 100 assets per request) whenever a server connection is active — **even when automatic sync is disabled**. Do not require or display a manual **Check backup status** button.
5. Display per-tile status icons (`Smartphone` gray for `local-only`, `Cloud` green for `on-server`, `CloudUpload` yellow for active sync/upload/check, `CloudAlert` red for failure/trash/purge/partial/unknown; no icon for server-only items) and deduplicate verified local + server items into one tile.

### Server

1. Resolve the signed-in user's personal group.
2. Resolve account-owned deletion markers and receipt state before checking matching content in the personal group.
3. Resolve the user's durable upload receipts even when a previously uploaded media item has moved.
4. Verify candidate stored files via DB `MediaFile.hash` + `fs.promises.stat()` (`isFile()` and `size === file.size`) — do not re-hash entire stored files from disk during routine status checks.
5. Return existence/status only. Do not return the location of an inaccessible group.
6. Distinguish active, trashed, intentionally purged, physically missing, and index-reset/unresolved content. A missing row is not proof of permanent deletion.
7. If a receipt resolves to an inaccessible item, return `unverifiable`, not `absent`.

This prevents a moved item from immediately entering `Local only` while keeping routine checks fast.

## 4. Create device sync albums for server Gallery albums

### Device

1. List source albums/folders and allow the user to include or exclude them.
2. For each included source root, select or create one target server Gallery album.
3. Persist each source-root-to-target-album pair as a device-side sync album with a new local configuration identity.
4. Recursively include media from descendants when the source is folder-like.
5. Do not create a new sync album or server Gallery album for each nested source folder. All media below that selected root uses the same target.
6. Record stable source and target server album IDs, not only display names.
7. If either side no longer resolves, show the device sync album's red needs-attention icon and stop that mapping.
8. Do not guess a replacement target. The user can remove the broken device sync album and create another.

### Server

1. When the user requests a new target, create an ordinary Gallery album inside the user's personal group.
2. Link uploaded or existing media to that target server Gallery album.
3. Keep album membership independent from physical storage paths.
4. Removing the device-side sync album does not call a server delete-album operation.

## 5. Manual upload

Manual upload remains user-controlled and uses the same resumable transfer protocol as automatic upload.

### Device

1. User selects local logical assets.
2. Optionally choose a target server Gallery album; the personal group remains fixed.
3. Create a durable batch.
4. Hash and check components in batches.
5. Skip byte transfer for exact, freshly verified complete-manifest matches, but still record each source receipt and perform any newly requested eligible album placement. Trashed/purged assets require an explicit restore/rebackup choice, not a silent upload.
6. Queue missing components, main file first and related files afterward.
7. Upload in chunks and persist acknowledged progress.
8. Mark the logical asset complete only after every required component commits.
9. Show ongoing progress in the app navigation, for example:

```text
12 of 48 photos, 34%
```

10. Use the existing Files collision modal for each logical-asset collision.
11. Show a final summary for uploaded, skipped, canceled, and failed assets.

Closing the details view does not cancel the batch.

### Server

1. Create or resume an upload session.
2. Acknowledge completed chunk ranges.
3. At finalization, verify the expected hash and length.
4. Deduplicate exact complete-manifest matches in the personal group or through the user's upload receipt. Do not deduplicate different logical pairs merely because their main-file hashes match.
5. Preserve original filename, capture time, and paired component relationship.
6. Install completed files atomically into the reserved `_media/YYYY/MM/` location.
7. Create/update server Gallery records, source receipts, and eligible target album membership idempotently, including when no bytes needed uploading. Report placement failures independently.
8. Return the committed media/file IDs used by the receipt.

The device may call an asset uploaded only after server finalization succeeds.

## 6. Manual filename collision

An exact content match is deduplication, not a collision.

A collision occurs when the intended filename/stem is occupied by different content.

For manual upload:

- pause the affected logical asset;
- show the same Windows-like modal used by Files upload;
- offer Keep both, Replace, or Skip;
- default to Keep both as the safe option.

For paired assets, the choice applies to the complete logical asset pair so the app does not create accidental partial pairs.

Replace invalidates verification of the replaced content version. Existing receipts must never claim that the old hashes still exist merely because a path or media ID was reused.

## 7. Configure automatic upload

Automatic backup starts from a device-only settings profile:

- selected server connection;
- fixed personal group;
- implicit default Camera Roll scope (other folders/albums skipped by default);
- optional device source-to-target server Gallery album mappings (`Sync albums`);
- Wi-Fi-only setting;
- charging-only setting;
- sync interval, defaulting to one day;
- automatic collision policy;
- enabled/disabled state.

The user can have only one automatic backup sync configuration. The profile must be disabled before its target, interval, charging/network rules, collision policy, or mappings can be edited.

Automatic sync is schedule-based. Routine runs scan the Camera Roll and configured Sync albums in streaming pages, skip unchanged already-verified items via the local SQLite ledger, batch-check unverified items against the server, and upload only what is missing or unplaced. Full reconciliation against the server runs on a slower periodic cadence (e.g., weekly) or on explicit user action.

Saving an enabled configuration or re-enabling it requests a scan now, at the earliest permitted opportunity. `Sync now` has the same meaning and never bypasses configured network/charging constraints. Saving a disabled profile only saves configuration.

Anchor the next due time to enable/save time plus the configured interval. Scheduled deadlines advance by that interval; a manual `Sync now` does not shift them. Allow at most one automatic run and one coalesced pending reconciliation for the profile. Repeated taps or missed schedule windows do not create concurrent runs or a backlog of historical runs; resume the active run first, then perform at most one pending full reconciliation.

The automatic collision policy is chosen for all future scheduled runs and may be edited only while sync is disabled:

- Keep both - recommended default;
- Skip.

Replace is available only for an explicit manual collision decision.

The policy applies to filename collisions, not to exact hashes.

### Server

No server-side phone configuration is necessary. Automatic and manual requests use the same upload API and produce the same Gallery records.

## 8. Automatic backup run (v2 fast pipeline)

### Device

1. Run through one unified sync engine shared by both foreground (`DeviceMediaSyncProvider`) and headless background (`expo-background-task`) execution.
2. Resolve active scopes: **Camera Roll** by default plus each explicitly configured **Sync album** mapping. Merge overlapping scopes into a single per-asset plan so a photo in both Camera Roll and a mapped album is processed **once**, not twice.
3. Stream discovery in pages of 50–100 items so uploading starts immediately on page 1 instead of scanning the entire library first. Skip per-asset iOS `getAssetInfoAsync` when unchanged metadata is already recorded in the local SQLite ledger.
4. Consult the local SQLite ledger first: during routine runs, skip assets already verified as `on-server` (or suppressed as `deleted-on-server` / `in-server-trash`) whose `(size, modificationTime)` has not changed and whose target album placement is already acknowledged. Reserve full reconciliation for a slower cadence (e.g., weekly) or explicit verification.
5. For remaining unverified assets, hash missing components (reusing cached hashes by `(platformAssetId, size, modificationTime)`), then batch-check via `POST /gallery/device-media/check` (up to 100 assets/request).
6. Call `POST /gallery/device-media/upload` **only** for `local-only` assets or assets needing new album placement — never send already-synced, unchanged photos through `/upload` one-by-one.
7. Process uploads with bounded concurrency (2–3 concurrent photos, 1 for large videos) so hashing item N+1 overlaps with uploading item N. Skip temporary `.chunk` file creation when a local `file://` component fits in a single ≤ 4 MiB chunk.
8. Monitor Wi-Fi and charging constraints via event listeners (stopping cleanly at safe chunk checkpoints when conditions fail) instead of polling native bridges before every chunk.
9. Apply the configured Keep both/Skip collision policy without opening a modal.
10. Persist only durable queue transitions and verified receipts/statuses to SQLite (never transient progress ticks); update Gallery state incrementally rather than waiting for the entire run to finish, and throttle progress notifications to at most once every 1–2s.
11. Record a terminal summary on the Sync page, including trashed/purged exclusions, incomplete source visibility, and unresolved placement where applicable.

### Server

1. Treat automatic and manual uploads identically.
2. In `POST /upload` and `POST /check`, verify existing candidates with DB `MediaFile.hash` + `stat(size)` instead of full-file disk hashing (`SPA-124`).
3. In `POST /chunks`, perform staging file writes without holding the Postgres `FOR UPDATE` row lock across disk I/O (`SPA-124`).
4. In `POST /finalize`, skip redundant `extractCapturedAt` when `session.capturedAt` is present, avoid repeating `verifyComponents`/`commitExistingMatch` on collision retries (`SPA-124`), and commit immediately while generating thumbnails, previews, HEIC conversions, and FFmpeg video frames in a bounded in-process background queue (`SPA-125`).
5. Validate target albums and check placement membership through a lightweight endpoint rather than returning every `photoId` of every album on each scope (`SPA-124`), and periodically clean up expired upload sessions and orphaned staging directories.

If the run cannot start at its planned time:

- mark the sync `Delayed`;
- preserve the existing queue and next actionable scan state;
- show an in-app explanation and an attention badge when the app next opens;
- attempt the scan at the next permitted opportunity;
- do not notify another device or send an email solely because the local schedule was missed.

`Delayed` means a due run has not started; it does not invent a finish deadline. After a run starts, unmet conditions are `Waiting` and process/OS suspension is `Interrupted`. Both retain progress and resume when permitted. A full scan with narrowed permission scope or unavailable required originals is incomplete even if every visible/queued item finished.

## 9. Sync page and in-app status

Add a top-level `Sync` navigation item for native clients.

The page shows:

- enabled/disabled state;
- target server and server personal group;
- next planned run and selected interval;
- last successful run and duration;
- current state: scheduled, scanning, uploading, waiting, delayed, interrupted, or failed;
- each device-side sync album with its green/yellow/red/grey status icon and local source/target-server labels;
- last summary, including uploaded, skipped, deduplicated, collision, failed, trashed/purged exclusions, incomplete verification, and unresolved placement counts;
- a list of failures with Retry where safe;
- `Sync now`;
- `Disable` or `Enable`.

Routine automatic progress and results are not sent as OS notifications. They are visible in this page and through the Sync navigation badge. The page may remain live while the app is open, but it does not require the user to keep the app in the foreground.

The global navigation bar remains appropriate for detailed manual-upload progress such as `12 of 48 photos, 34%`. It is not a background-sync progress indicator.

## 10. Android background behavior

When Android runs a longer batch:

1. A scheduled platform job evaluates the configured interval and queue.
2. If needed for a sustained transfer, the app starts a foreground service.
3. Android may require a minimal foreground-service notification. This is a platform requirement, not a SpaceSilo sync-progress notification feature.
4. The queue stops at a safe chunk checkpoint when conditions no longer pass.
5. A later job resumes from acknowledged progress.

Automatic progress, success, delay, and failure results are shown in the app on the Sync page. They are not sent as optional Android device notifications.

## 11. iOS background behavior

iOS should use the platform's background upload/scheduling facilities, but product UX must not promise continuous real-time progress.

iOS may:

- defer work to an OS-selected time;
- wait for charging or unmetered connectivity;
- suspend the app during low-power conditions;
- give less background time than Android;
- download an iCloud original only when the system can provide it.

The persistent queue remains the source of truth. The OS schedule determines when work runs.

If iOS delays a scheduled run, the app records it as delayed and surfaces that state on the Sync page when execution resumes or the user next opens the app. No routine iOS notification is required.

## 12. Pause, cancel, retry, and restart

### Pause

- Keep all queue entries.
- Stop creating new active work.
- Resume later from the saved checkpoint.

### Disable or edit the profile

- Stop automatic discovery and active transfers at safe chunk checkpoints, then acknowledge that the profile is disabled. Manual batches are independent.
- Preserve automatic work bound to its original server, account, profile revision, source mapping, and component manifest.
- Configuration edits never retarget old sessions or queued work. Resume compatible work only after revalidating its original binding; cancel obsolete uncommitted mapping work while retaining already committed files/receipts.
- Switching account/server leaves old work suspended or explicitly canceled, never sent using the new destination/session. Logout suspends all work for that account.

### Wi-Fi or power condition becomes false

- Stop at a safe boundary.
- Mark affected work `Waiting`.
- Do not remove the upload session.

### Cancel one asset

- Cancel active transfer work for that logical asset.
- Keep any already committed component.
- Do not reverse completed server files automatically.
- Cancellation applies to the current batch/run, not to permanent backup exclusion. Do not recreate canceled work inside the same run; a later scheduled run may discover and retry it. To stop future backup, disable the profile or remove the source mapping.

### Cancel remaining batch

- Cancel only uncommitted work.
- Keep successfully committed items and report them as uploaded.
- Do not restart the canceled batch automatically in the same run. Future scheduled runs may retry still-missing assets; server Trash/purge markers remain persistent exclusions until explicit user action.

### Retry

- Reuse the same client upload identity where possible.
- Resume from the server's acknowledged point.
- If the server session has expired, restart only that incomplete item.

### App or device restart

- The durable local queue survives.
- The server can resolve completed and incomplete upload identities.
- The restored app does not create a second queue for the same batch item.

## 13. Move an uploaded item on the server

This needs an explicit product/data-model decision before the future Move Media feature.

### Server

- Preserve the media identity while moving it between accessible groups.
- Preserve the user's upload receipt.
- Never require a copy/delete cycle that creates a new media identity unless necessary.
- A physical move must not invalidate the receipt merely because the group changed.

### Device status after the move

If the receipt still resolves and the signed-in user can verify every required component of the active moved item:

- show `On server`;
- do not upload another copy.

If the signed-in user cannot verify the moved item:

- show `Unknown` or `Needs attention`;
- do not reveal the new group;
- do not blindly reupload.

If the server item is permanently deleted:

- retain the account-owned receipt history and intentional-deletion marker;
- show `Deleted on server` and suppress automatic reupload;
- require an explicit `Back up again` action before committing another copy.

Album-only changes do not affect byte-backup status. A moved item in another group cannot be linked into the old personal-group album; report that placement separately, without creating another copy.

## 14. Files picked from the device

This remains SPA-72 and is separate from Gallery backup.

### Upload into Files

1. Open the native file picker.
2. Select one or more documents.
3. Upload to the current Files folder and selected writable group.
4. Reuse collision handling and the durable file queue.

### Download or share from Files

- Share temporarily downloads to app cache and opens the OS share sheet.
- A save/export action should use an OS destination picker when available.
- Saving into private app storage alone should not be described as saving to Downloads or Files.

### Available offline

Keep this as a stretch goal:

- pin one server file to a private local cache;
- remember its source identity/version;
- use the local copy offline;
- remove only the cached copy when unpinned.

## 15. Freeing space on the phone

This is a separate, high-risk feature and should not be bundled into SPA-73.

No local media deletion is part of:

- manual upload;
- automatic upload;
- successful backup completion;
- failed or partial upload recovery.

SPA-110 must have at least:

- a fresh server verification immediately before deletion;
- verification of every component in a logical asset;
- fresh verification that the current local source/version still matches those component hashes, after confirmation and before the OS deletion step; abort if identity changes or cannot be pinned/revalidated;
- active, accessible, physically available server content: neither `In server Trash` nor `Deleted on server` qualifies;
- explicit confirmation with the exact count and target;
- OS-mediated deletion where possible;
- abort-on-any-uncertainty behavior;
- reporting of every successful and failed deletion;
- an option to test in a development-only simulated mode;
- focused tests for permission, missing server file, moved file, trash state, inaccessible group, sidecars, Live Photos, and interrupted deletion;
- manual device testing across Android and iOS.

The server must atomically verify and durably protect the exact committed component versions before the device invokes OS deletion. Every SpaceSilo purge, replacement, reset/rebuild, and future retention path must preserve held content and its verification/deletion metadata. Trashing after acquisition may change the UI state but cannot purge the held bytes. If Trash wins before acquisition, verification fails and local deletion is blocked.

Release protection only after a known terminal OS result, with restart-safe reconciliation after a crash. Never expire protection blindly while a native deletion outcome is unresolved: the OS prompt can outlive a timer or the process. Surface unresolved holds for recovery instead of silently abandoning them. If a platform cannot guarantee stable local versions and this protected handoff, keep Free Up Space unavailable there. This is not a permanent backup guarantee after the operation: a later explicit purge or future retention rule may delete the server copy once protection is released. Out-of-band disk/admin deletion is outside this app-level protection.

For v1, exclude sources where device-only removal cannot be guaranteed. In particular, deleting an iCloud Photos library asset can delete it from iCloud and every synced device; it is not local-cache eviction. Do not describe that operation as `Free device storage` or enable it through a generic OS-delete adapter. Explain the unsupported capability without offering destructive library deletion as a fallback. See [Apple's deletion behavior](https://support.apple.com/en-us/104967).

## Future desktop sync folder

This should be a separate project/feature area, not part of Mobile Device Sync.

Goal:

- Pair the signed-in user's personal group `Files` area with a local desktop folder.
- Support ordinary two-way file creation, edit, rename, delete, and move.
- Resolve collisions without silent overwrite or deletion.
- Keep file/folder synchronization separate from Gallery photo backup.

Three capability levels are possible:

### 1. Ordinary watched sync folder

- A local desktop client watches one folder.
- It uploads local changes.
- It downloads server changes.
- The folder contains complete local files.
- Conflicts use generated conflict copies or an explicit user choice.

### 2. Offline pinning

- The client can keep selected files/folders locally.
- Other files may not be copied locally.
- The app supplies online/offline status.

### 3. Windows Files On-Demand

- Register SpaceSilo as a Windows cloud sync provider using the Cloud Files API.
- Represent remote files as placeholders.
- Hydrate content when opened.
- Support Always keep on this device and Free up space in File Explorer.

Important: Windows does not provide `Free up space` automatically for an arbitrary watched folder. SpaceSilo would need to implement a cloud sync provider to get OneDrive-like placeholder behavior.

Microsoft's current OneDrive behavior is documented here:

- [OneDrive Files On-Demand for Windows](https://support.microsoft.com/en-us/onedrive/save-disk-space-with-onedrive-files-on-demand-for-windows)

This desktop feature depends on:

- stable file identity and version metadata;
- resumable upload/download;
- conflict handling;
- deletion/tombstone semantics;
- a durable local sync database;
- a native desktop service;
- platform-specific Windows and later macOS implementations.

## Applied Linear structure

### Project description (`P-SPA-4`)

The [Mobile Device Sync](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) project now reflects:

> One-way device photo backup into the user's personal group: Camera Roll by default, optional Sync album mappings, always-on Gallery status, and fast incremental sync.

### Shipped foundation (Done)

- **SPA-77** — Browse device photos with backed-up status (manifests, receipts, deletion markers, check endpoint).
- **SPA-73** — Upload selected device photos manually (resumable chunked uploads, collision modal, receipts).
- **SPA-111** — Back up device photos on a schedule (Sync page, mappings, scheduling, foreground + headless runners).
- **SPA-117** — Enable phone photo access by default with permission recovery.
- **SPA-118** — Open automatic sync upload queue from Sync.
- **SPA-119** — Keep device photo loading fast and stable.
- **SPA-120** — Deduplicate local and server Gallery media tiles.

### Next phase — Performance, Camera Roll default & always-on Gallery status

Recommended execution order (enforced via Linear `blocked by` links):

1. **[SPA-124](https://linear.app/space-silo/issue/SPA-124/make-server-device-media-verification-and-upload-finalization-fast) (`Todo`, High, Backend + Shared)** — Make server device-media verification and upload finalization fast:
   - Replace full-file `hashFile()` in `verifyCandidate()` with DB `MediaFile.hash` + `stat(size)`.
   - Skip discarded `extractCapturedAt` when `session.capturedAt` is present; avoid re-hashing/re-checking on collision retry.
   - Move `writeChunk` disk I/O out of the Postgres `FOR UPDATE` lock; avoid companion derivatives and double Sharp decode.
   - Add `DeviceMediaUploadSession` lookup index, expired-session staging cleanup, and lightweight target-album lookup.
2. **[SPA-121](https://linear.app/space-silo/issue/SPA-121/replace-device-media-json-caches-and-queue-with-local-sqlite-ledger) (`Todo`, High, Client)** — Replace device media JSON caches and queue with local SQLite ledger:
   - Replace all 4 flat JSON stores (`hash-cache`, `status-cache`, `upload-queue`, `placementSourceIds`) with `expo-sqlite` (WAL mode shared safely by foreground and background task).
   - Key hashes by `(platformAssetId)` validated on `(size, modificationTime)` (ignoring path/URI changes).
   - Stop persisting transient per-tick upload `progress`; cache `installationId` and network/battery listeners in memory; prune removed device assets.
3. **[SPA-126](https://linear.app/space-silo/issue/SPA-126/default-gallery-and-sync-to-camera-roll-with-automatic-status-icons) (`Todo`, High, Client + Shared, blocked by `SPA-121`, `SPA-124`)** — Default Gallery and sync to Camera Roll with automatic status icons:
   - Target Camera Roll only by default in Gallery and automatic sync Scope 0 (Screenshots/Downloads/etc. opted in via Sync albums).
   - Automatically check and show single-photo status in Gallery even when automatic sync is disabled; remove the **Check backup status** button.
   - Export `Smartphone` in `apps/shared/src/assets/icons.ts` and update Gallery tile badges (gray `Smartphone` / green `Cloud` / yellow `CloudUpload` / red `CloudAlert` / no icon for server-only).
4. **[SPA-122](https://linear.app/space-silo/issue/SPA-122/optimize-device-sync-pipeline-with-batch-dedup-streaming-batches-and) (`Todo`, High, Client, blocked by `SPA-121`, `SPA-124`, `SPA-126`)** — Optimize device sync pipeline with batch dedup, streaming batches, and unified runner:
   - Unify foreground and headless runners; eliminate mapped-album double-processing; skip already-verified unchanged items locally; batch-check unverified items (100/request) before `/upload`.
   - Stream discovery in 50–100 item pages with bounded concurrency (2–3 photos, 1 large video); skip `.chunk` temp copy for ≤ 4 MiB single-chunk files; throttle notifications and refresh Gallery incrementally.
5. **[SPA-125](https://linear.app/space-silo/issue/SPA-125/generate-uploaded-media-thumbnails-and-previews-asynchronously) (`Backlog`, High, Backend + Client, blocked by `SPA-124`)** — Generate uploaded media thumbnails and previews asynchronously:
   - Return `committed` from `finalize` immediately and process thumbnails/previews/HEIC/FFmpeg in a bounded in-process background queue with startup recovery.
6. **[SPA-123](https://linear.app/space-silo/issue/SPA-123/use-native-streaming-sha-256-hashing-for-device-media) (`Backlog`, Medium, Client, blocked by `SPA-121`)** — Use native streaming SHA-256 hashing for device media:
   - Replace pure-JS `@noble/hashes` file reads with native streaming Android `MessageDigest` / iOS `CryptoKit` off the JS thread.

### Future / independent stories

- **[SPA-110](https://linear.app/space-silo/issue/SPA-110/free-device-storage-after-verified-backup) (`Backlog`, Low)** — Free device storage after verified backup (explicitly requires strict server-side verification before OS deletion, not routine fast stat-based sync checks).
- **[SPA-72](https://linear.app/space-silo/issue/SPA-72/local-file-access-upload-from-device-saveshare-to-device) (`Backlog`, Low)** — Local file access: upload from device, save/share to device.
- **[SPA-112](https://linear.app/space-silo/issue/SPA-112/automatically-purge-gallery-trash-after-an-optional-retention-period) (`Backlog`)** — Optional Gallery Trash retention.
- **Desktop File Sync (future project proposal)** — Watched sync folder, offline pinning, and Windows Cloud Files / Files On-Demand.

## Open questions

1. On iOS, since `Recents` (`smartAlbumUserLibrary`) includes saved images/downloads alongside camera photos, should Camera Roll filtering exclude only `Screenshots` (`mediaSubtypes.includes('screenshot')` / `Screenshots` smart album) or also attempt to exclude non-camera downloads/saved images? (Verify exact `expo-media-library` smart-album metadata on a physical iOS device during `SPA-126`.)
2. If the user moves an uploaded item into a group they later cannot access, which explicit recovery choices should accompany `Unknown`? It must never become `Local only` or trigger automatic reupload.
3. Which desktop platform ships first: Windows basic sync folder or Windows Cloud Files placeholders?
