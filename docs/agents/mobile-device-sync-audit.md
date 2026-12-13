# Mobile Device Sync audit

13 December 2026 · SpaceSilo `d157d81` · [Linear project](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) · [Design record](mobile-device-sync-refinement.md)

**Keep the one-way backup model. Separate finding out what is backed up from deciding when to upload.** A user should see an answer for a new photo quickly, even if there are 99 large files behind it. Today the first photo can wait for all 99 before the phone even asks the server.

I reviewed all 15 issues present at the start of the audit, including the implementation notes on SPA-121, SPA-122, SPA-124 and SPA-126. Those four are Done. SQLite, batched checks, bounded transfers, stored-hash verification and automatic Gallery checks have shipped. Native streaming hashes and deferred derivatives are still in Backlog. The original refinement lists several shipped changes as future work.

## What runs without a schedule

| Situation | Current behavior |
| --- | --- |
| App launches outside Gallery, no profile or backup disabled | Restores connections and the upload queue. No general Camera Roll verification pass. An earlier explicit upload can resume. |
| Open the main Gallery on a supported phone | With device photos shown, permission and a selected signed-in server, Gallery loads Camera Roll in pages of 40. It checks eligible loaded items even without a profile. No automatic upload follows from a Gallery check. |
| Open an album, Trash or albums-only mode, hide device photos or leave Gallery | The Gallery checker is disabled. Switching to albums-only also turns off device photos. The chosen Gallery server can differ from the backup target. |
| A backup is running for that account | Gallery cancels its own check logically and waits for the runner's updates. Switching away does not interrupt an already executing synchronous hash loop. |
| Return to the app with Gallery active, refresh or change the device library | Gallery reloads the first page. It can reuse old answers without a new server request. Scrolling loads more. |
| Manually upload a selection | Uses the upload queue and server start check even with automatic backup off. Manual items run one at a time. The separate **Sync now** action requires an enabled profile. |

**Why the badges can be misleading.** Gallery accepts a matching cached version when verification is at least as recent as the targeted profile's last run start, or while that run is active. With no matching profile the cutoff is zero. A cached local-only, green or uncertain result can survive indefinitely. A network failure is excluded from new persistent results, but the in-memory unknown state does not immediately retry. Unchecked and confirmed local-only both get a gray phone.

With a matching profile the opposite happens. A routine backup can correctly skip yesterday's verified item. After the run, Gallery sees that yesterday precedes today's run start, so it can recheck every such loaded item. Even disabling a previously bound profile does not clear that timestamp. The runner's seven-day rule and Gallery's rule are independent.

Sources include [Gallery selection and gates](../../apps/native/src/components/gallery/GalleryBrowser.tsx#L317), [Gallery cache and checks](../../apps/native/src/hooks/useDeviceMediaGallery.ts#L112), [refresh triggers](../../apps/native/src/hooks/useDeviceMediaGallery.ts#L378) and [badge tones](../../apps/native/src/utils/device-media-status.ts#L68).

## One new photo from cold launch to a green badge

Assume one readable, local 12 MP JPEG, 3.10 MB, a new manifest, Camera Roll, no collision, no album mapping and an automatic run due now. The costs below distinguish work from elapsed waiting. The device estimates use work counts and illustrative throughput. Measurements are from this workstation, with the method below.

| Step | Phone | Server and elapsed wait |
| --- | --- | --- |
| 1. Restore | Read profile and runtime JSON, open SQLite, restore queue, load saved connections and credentials. Queue restore scales with retained rows. | Normal reconnect refreshes the session then reads server state. About two sequential round trips plus authentication, storage and connection setup. Servers reconnect in parallel. The bound server can start independently. |
| 2. Decide whether to run | Check enabled, due, pending or interrupted state, signed-in account, personal group, Wi-Fi and charging. Save run state and prepare notifications. Low CPU. | No photo request. Default daily, Wi-Fi only, charging optional. Enabling requests an immediate run. A new picture by itself does not trigger a scheduled backup. |
| 3. Discover | Enumerate newest first, up to 100 assets per page. Check permission per page, group companions, look up statuses in SQLite. Android filters DCIM/Camera. iOS uses PhotoKit and excludes screenshots. | No server work for ordinary Camera Roll discovery. With mappings, the phone also lists source albums before starting. |
| 4. Resolve and hash | Resolve missing details in sequence across items. On iOS, avoid downloading cloud-only originals. Read each uncached component in 1 MiB blocks and compute SHA-256 synchronously in JS. Save hashes together. High CPU and one full file read. | Idle for this page until all required hashes are ready. A single large video can delay unrelated photos. |
| 5. Check status | Send installation, source and asset IDs plus component roles and hashes. Persist the answers. An existing complete match avoids upload. Local-only or partial items proceed. Trash and purge are suppressed. Unknown requires attention. | One round trip shared by up to 100 items. Resolve access, read markers, receipts and candidates, compare manifests and stat matching files. No routine full server file hash. |
| 6. Queue and start | Foreground saves queue state. Transfer calls the hash helper again. Normally this costs another SQLite lookup and file metadata inspection. The bytes are hashed once. | One start request per new item. Find an existing session or repeat the single-item status check and create a session. An existing match can complete here. |
| 7. Transfer | Native multipart upload. A complete local `file://` component up to 4 MiB goes directly. Larger or non-file sources pass through temporary chunk files. Components and chunks within a photo are sequential. | One request per chunk. Buffer and write staged data at the acknowledged offset, then update PostgreSQL. Foreground waits for local session and checkpoint writes. Server offsets govern resume. |
| 8. Finalize | Await a separate finalize response even when byte progress reads 100%. | Verify staged size and SHA-256, repeat the match check, resolve capture date and file conflicts, copy to final storage. Prepare the main thumbnail and, when needed, preview **before commit**. Video probe and poster work also block. Commit media, component rows, receipt, placement and session, clean staging and refresh album dates if needed. |
| 9. Publish | Persist the verified version, media ID and receipt ID. Update queue and badge, merge the verified server and local tiles. Each foreground success invalidates Gallery and album queries. | Active queries can refetch. Batch settlement and run completion can invalidate again. The next page waits for this page's entire upload batch and any placement reconciliation. |

Automatic work allows three transfers in flight, including at most one video-bearing item. The headless path shares discovery and transfer logic but uses deterministic upload IDs and server resume state instead of the foreground React queue. Scope progress survives interruption. The current page cursor and in-run deduplication map do not.

A cold single-chunk upload therefore needs **one shared check plus three per-photo requests** after authentication. A page of 100 such photos needs **301 requests** before any Gallery refetches. The server executes the check logic **201 times** for that page, once for the batch, then at start and finalize for each photo. These internal checks do not add separate phone requests. A fresh cached local-only answer skips the batch check for that item. Manual upload goes directly to start.

Code paths include [reconnect](../../apps/native/src/api/core.client.ts#L206), [scheduler](../../apps/native/src/providers/DeviceMediaSyncProvider.tsx#L522), [runner](../../apps/native/src/lib/device-media-sync-runner.ts#L407), [hashing](../../apps/native/src/lib/device-media-library.ts#L862), [chunk preparation](../../apps/native/src/lib/device-media-upload.ts#L40), [transfer](../../apps/native/src/lib/device-media-sync-runner.ts#L81), [server check](../../apps/core/src/services/device-media.service.ts#L193), [finalization](../../apps/core/src/services/device-media-upload.service.ts#L570) and [UI publication](../../apps/native/src/providers/DeviceMediaUploadProvider.tsx#L201).

## What the waits cost

**Measured locally.** Windows, Ryzen 9 7900X3D, Node 26.13.0. One synthetic 4000 × 3000 JPEG of 3,103,942 bytes, 11 timed iterations after two warm-ups. JS used the app's Noble SHA-256 with 1 MiB in-memory slices. Server hashing and derivatives used the repository functions with fresh output paths. Staging and copying were isolated filesystem operations. CPU is process time across threads, so it can exceed elapsed time. Small CPU measurements are noisy.

| Operation | Median elapsed | Mean CPU |
| --- | ---: | ---: |
| JS hash, excluding mobile file reads | 11.3 ms | 11.4 ms |
| Write staging file | 1.7 ms | 1.5 ms |
| Stream and hash staged file | 7.1 ms | 11.3 ms |
| Copy into final storage | 1.6 ms | 7.1 ms |
| 300 px thumbnail and preview within 1920 × 1080 | 148.2 ms | 211.7 ms |

The [image pipeline](../../apps/core/src/common/media-assets.ts#L447) already shares a decode. Derivatives still took roughly 21 times the elapsed time of the server checksum. Moving this work after commit removes a wait while retaining the CPU cost. A slower server, HEIC conversion, video, storage contention and concurrent workers can change the balance.

**Illustrative phone and network estimates.** At effective hashing rates of 20, 50 and 100 MB/s, this photo takes 155, 62 and 31 ms respectively. At 50 MB/s, 40 new photos take about 2.5 seconds and 100 take 6.2 seconds before the check, plus metadata and scheduling. A 500 MB video adds 10 seconds at that rate. I did not measure a phone.

The payload alone takes 1.24 seconds at 20 Mb/s or 0.25 seconds at 100 Mb/s. Four sequential requests at 30 ms round-trip time add about 120 ms for a lone cold photo. At 50 MB/s hashing, adding the measured server stages gives approximately **1.58 seconds at 20 Mb/s** or **0.59 seconds at 100 Mb/s**. This excludes launch, queueing, page peers, database time, device metadata, protocol overhead and retries. Parallel uploads share bandwidth. For 100 such photos the payload floor alone is about 124 or 25 seconds.

**Avoidable delay versus policy.** Due-at-launch work is requested on a zero-delay timer after queue restoration. The foreground scheduler polls every 30 seconds, so a newly due run or retry may wait another tick. The background task requests at least 15 minutes or the configured interval, whichever is greater, and OS execution is best effort. There is no fixed 30-second pause per photo. The app's 15-second JSON timeout covers GET requests. Check, start and finalize POSTs lack that deadline. Add bounded timeouts and resume using existing identities when a response is lost.

## The next run and the caches

1. **Every run** enumerates Camera Roll and mapped albums again. A per-run map keyed by main asset ID and modification time avoids repeating content work across scopes. The scan still reads the pages. A library of 10,000 Camera Roll photos needs about 100 page reads even with no changes.
2. **Before seven days** a matching on-server version skips file hashing, status requests and transfer. Trash and purge also skip. A recent local-only or partial answer goes straight to the upload path. Unknown is retried by the runner. Android's installed legacy Expo list omits byte size, so unchanged items commonly require file inspection. iOS can often validate from lightweight size and timestamp.
3. **At seven days per item** the next run rechecks the manifest, normally reusing hashes. This is a rolling expiry. It does not force a full content rehash. **Sync now** uses the same logic. Same-size server corruption can escape routine checks. These results are insufficient for destructive cleanup.
4. **For a mapped album** the runner checks target availability, reads membership for eligible IDs in batches of 100, adds missing links and writes acknowledgements. This can run again immediately after an upload placed the photo. The stored placement helper is unused by this runner. A prior acknowledgement alone cannot prove nobody removed the link remotely.

| Location | What survives | Gap |
| --- | --- | --- |
| [Native SQLite](../../apps/native/src/lib/device-media-store.ts#L11), `device-media.db`, WAL | `hashes` keyed by component ID, size and modification time regardless of URI. `statuses` keyed by server, account and main asset ID with component version, status, media and receipt IDs, placements and verification time. `upload_queue` stores foreground items, sessions and checkpoints. | A lightweight main-file match can hide a changed companion. A scoped prune can evict unrelated entries. There is no durable discovery cursor or server change token. |
| App documents under `SpaceSilo` | `device-media-sync-profile-v1.json` and `device-media-sync-runtime-v1.json` hold binding, policy, schedule, mappings, run and scope state. | A restart can rescan a scope. Headless checks also read profile state from disk at transfer checkpoints. |
| SecureStore, memory and temporary cache | Installation ID is persisted and memoized. Progress, active work, Gallery items, verified-update signals and in-run deduplication are in memory. Wi-Fi and charging listeners have a 30-second fallback sample. Temporary upload chunks live in app cache. | Ongoing Gallery and runner checks have no shared per-version result promise. A verified update can reload statuses for all loaded items. |
| [Server](../../apps/shared/src/prisma/schema.prisma#L168) | PostgreSQL holds file hashes and sizes, media, receipts, deletion markers, sessions and received offsets. Disk holds staging, ordinary originals and replaceable derivatives. Session lifetime is 24 hours. | Verification results are memoized per request. Fresh matches can still write one receipt timestamp per item. No client-visible change feed invalidates cached answers. |

See [routine freshness](../../apps/native/src/utils/device-media-status-cache.ts#L66), [album placement](../../apps/native/src/lib/device-media-sync-runner.ts#L299) and [pruning](../../apps/native/src/lib/device-media-store.ts#L207).

## Reproductions and priorities

I exercised the real runner, transfer helper, hash helper and ledger SQL with in-memory SQLite, Android-shaped metadata, simulated file reads and fake network responses. I also ran the server check service with stubbed database results and local file stats. These are isolated probes. They exclude React rendering, a physical phone, PostgreSQL latency and actual network transfer.

- **Cold versus warm.** With 100 new 3.10 MB synthetic files, the first check arrived after 1.30 seconds on desktop Node. There were 100 hash opens, 101 hash-store reads and 200 pairs of file existence and metadata calls. The unchanged repeat made one status read, 100 metadata inspections and zero photo requests. A single mapped photo repeated two membership calls and a placement write on each run.
- **[SPA-127](https://linear.app/space-silo/issue/SPA-127/keep-unrelated-photos-independent-in-batch-backup-checks) — isolate server candidates.** With one distinct match per photo, 100 checks produced 10,000 candidate comparisons, 100 stats and 100 receipt updates. Updates are awaited inside the asset loop. At a hypothetical 2 ms per write that adds 200 ms. An unavailable candidate for A made unrelated new B return unknown. B alone returned local-only. Index candidates by relevant hashes, preserve ambiguous and inaccessible receipt handling and batch timestamp writes safely.
- **[SPA-128](https://linear.app/space-silo/issue/SPA-128/preserve-companion-hashes-and-out-of-scope-photo-status-after-backup) — stop evicting valid cache entries.** Seed older hash rows for `one`, `one:live-photo-video` and `outside`. A successful Camera Roll scan containing main ID `one` retained only that key. The runner globally prunes using scoped main IDs, contrary to earlier implementation notes. The originals are unaffected. Preserve component IDs and require authoritative evidence of disappearance.
- **[SPA-129](https://linear.app/space-silo/issue/SPA-129/keep-photo-status-current-without-a-scheduled-backup-profile) — separate status from automatic backup.** Use one account-scoped checker on launch, resume, reconnect and library changes, where permission and the intended server are clear. Show cached answers immediately with freshness. Prioritize visible, new and changed items, then catch up gradually. Mark unchecked, stale and offline states distinctly. Keep uploads and album writes behind automatic backup or explicit user action. A status request currently updates receipt metadata on the server, so it is not strictly read-only.
- **[SPA-123](https://linear.app/space-silo/issue/SPA-123/stream-device-media-hashes-in-native-code) — improve time to first answer.** Stream hashes off the JS thread. Start with a small batch or a byte/time budget, flush completed manifests and overlap the next discovery page with bounded transfers. Pass resolved hashes into transfer after validating the source version. Show progress during hashing. Keep large videos from holding up photos.
- **[SPA-125](https://linear.app/space-silo/issue/SPA-125/generate-thumbnails-and-previews-after-upload-commits) — improve time to committed.** Return once verified originals, receipts, placement and session state are durable. Generate previews in a bounded recoverable queue. Keep placeholders until ready. Preserve the final transactional check for deletion intent and collisions.

Then coalesce UI updates, patch only changed IDs, use server revisions to invalidate album and status caches, and keep a periodic reconciliation fallback. If database timings warrant it, combine batch verification and upload-session preparation for authorized backup runs. Keep Gallery checks independent of session creation. Preserve the server's final integrity checks.

**Device validation plan.** Record launch to account ready, first cached badge, first fresh badge, first byte, last byte, server commit, green badge and run completion separately. Compare one new photo in 10,000 unchanged items, 100 cold photos, a mixed video page and an overlapping mapping. Repeat with no profile, disabled and enabled backup, then after a server Trash change and offline recovery. Count hash bytes, metadata reads, SQL queries, HTTP requests, cache hits and JS stalls. Verify zero automatic transfer requests with backup off. Report medians and p95 on release builds of both platforms.
