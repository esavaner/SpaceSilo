# Mobile Device Sync implementation roadmap

Use the [fresh-session prompt](#fresh-session-prompt) unchanged. Select the first eligible issue below using live Linear state. [Linear P-SPA-4](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) owns the specification, progress, acceptance criteria and blockers. The [historical audit](mobile-device-sync-audit.md) describes `d157d81`. Its phone timings are estimates and its startup checking proposal is superseded.

## Architecture

- **Gallery** checks the selected signed-in account on demand, even without a backup profile. Derive visible device IDs from the measured, grouped, merged grid. The four extra mounted rows on each side serve rendering only. Publish ready results in small batches, reprioritize on scroll and optionally prefetch about two adjacent rows total while idle. Restore verified pairs from compatible SQLite evidence on relaunch. Preserve the visible scroll anchor during the first merge and subsequent updates. No launch sweep or Gallery-initiated transfer.
- **Status** keeps unchecked, checking, uploading and stale states internally. Show a badge only when that photo has a result. A fresh cached result qualifies immediately. Keep verified, confirmed local-only and actionable outcomes distinct. Keep server-only tiles unbadged. Skip rotating checks, the yellow progress cloud and Gallery-wide counters. Show ongoing transfer progress in Sync, the queue and the notification. Share SQLite hashes by component version and verification by compatible observation, server and account. Join in-flight work within a runtime. Detach obsolete consumers and reject late results. Use the runner’s rolling seven-day expiry plus targeted invalidation on known changes.
- **Automatic backup** independently schedules one-way Camera Roll and mapped-album work for one opted-in account. Keep foreground and headless execution on the shared runner. Bound work across pages and preserve server offsets, collision choices, complete manifests, receipts, Trash and purge suppression. Share cumulative progress, start time and a single local notification across batches and resumptions. Recheck eligibility on reconnect. Continue active transfers where the OS allows and recover from suspension with one owner per transfer. Verify placement separately. Keep originals safe. Scoped absence cannot justify global pruning or device cleanup.
- **Backup discovery** uses MediaStore generations or PhotoKit change history with a SQLite checkpoint per installation, account and scope. Process changed photos first, then revalidate cached evidence and album membership in batches. Use complete paged scans for gaps, ambiguous changes and periodic reconciliation. Gallery does not advance backup checkpoints.
- **Server** checks each manifest against relevant candidates. Keep integrity and deletion checks at commit. Generate replaceable derivatives after durable success. Measure before adding revision tokens, new endpoints or more concurrency.

## Implementation sessions

Work on one issue per session. The “Needs” column lists direct blockers, including completed prerequisites. Check live Linear relations before starting. Paths start at `apps/native/src/` unless prefixed with `apps/` or `core/`, which denotes `apps/core/src/services/`.

### Completed work

The four Done issues link to the original implementation records, tests and device notes. Completed prerequisites still use their original IDs in Linear.

- [Gallery and backup status](https://linear.app/space-silo/issue/SPA-129) covers permissions, Camera Roll, merged tiles and visible checks.
- [Photo and video uploads](https://linear.app/space-silo/issue/SPA-73) covers account-bound transfers, verification and commit retries.
- [Automatic backup](https://linear.app/space-silo/issue/SPA-111) covers scheduling, the queue, SQLite, native hashing and companion versions.
- [Performance baselines](https://linear.app/space-silo/issue/SPA-130) covers the [phone protocol](mobile-device-sync-baseline.md) and [workstation replay](../../apps/core/benchmark/README.md).

**Phase 1 checkpoint after SPA-129.** The first phone check found faster browsing and uploads, repeated badge transitions and unstable tile positions. The Phase 2 follow-ups below cover the remaining first-merge and relaunch problems. Linear holds the observations and outstanding measurements.

### Phase 2 — Stable Gallery and faster, reliable automatic backup

| #   | Issue                                                  | Needs              | Outcome                                                                                                                  | Source entry points                                                                                                                                                                        |
| --- | ------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | [SPA-131](https://linear.app/space-silo/issue/SPA-131) | 128, 129, 130      | Stabilize merged tiles and badges, remove the Gallery counter, reuse prepared hashes and coalesce refreshes.             | `components/gallery/GalleryBrowser.tsx`, `lib/device-media-gallery.ts`, `utils/gallery-feed-merge.ts`, `lib/device-media-sync-runner.ts`, `providers/DeviceMediaUploadProvider.tsx`        |
| 2   | [SPA-138](https://linear.app/space-silo/issue/SPA-138) | 131                | Show cumulative progress and the original start across Sync, queue and one quiet notification. Fix missing translations. | `providers/DeviceMediaSyncProvider.tsx`, `lib/device-media-sync-notifications.ts`, `components/modals/DeviceMediaSyncQueue.modal.tsx`, `components/UploadQueue.tsx`, `app/(tabs)/sync.tsx` |
| 3   | [SPA-125](https://linear.app/space-silo/issue/SPA-125) | 124, 130           | Commit originals before generating recoverable derivatives.                                                              | `core/device-media-upload.service.ts`, `core/media.service.ts`, `apps/core/src/common/media-assets.ts`, `components/gallery/GalleryBrowserGrid.tsx`                                        |
| 4   | [SPA-132](https://linear.app/space-silo/issue/SPA-132) | 123, 129, 131, 138 | Overlap bounded stages, measure sustained throughput and resume eligible work on Wi-Fi return.                           | `lib/device-media-sync-runner.ts`, `providers/DeviceMediaSyncProvider.tsx`, `lib/device-media-upload.ts`, `api/core.client.ts`, `apps/native/test/device-media-sync-runner.test.ts`        |
| 5   | [SPA-139](https://linear.app/space-silo/issue/SPA-139) | 132                | Continue active transfers when minimized where supported and recover safely from OS suspension.                          | `providers/DeviceMediaSyncProvider.tsx`, `providers/DeviceMediaUploadProvider.tsx`, `lib/device-media-sync-runner.ts`, `apps/native/modules/`                                              |
| 6   | [SPA-133](https://linear.app/space-silo/issue/SPA-133) | 128, 130           | Reconcile membership once per target and honor acknowledged unlinks.                                                     | `lib/device-media-sync-runner.ts`, `utils/device-media-sync-run.ts`, `utils/device-media-status-cache.ts`, `core/album.service.ts`                                                         |

#### Phase 2 follow-ups from the phone checkpoint

At the earlier phone checkpoint, the notification showed progress and backup continued while minimized. Reverse scrolling kept verified pairs stable within the session. Closing the app, losing Wi-Fi and merging Gallery tiles for the first time exposed the problems below.

| #   | Issue                                                  | Needs    | Outcome                                                                                  | Source entry points                                                                                                                  |
| --- | ------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 7   | [SPA-141](https://linear.app/space-silo/issue/SPA-141) | 139      | Resume an interrupted run on relaunch without an error or Sync now.                      | `providers/DeviceMediaSyncProvider.tsx`, `providers/DeviceMediaUploadProvider.tsx`, `lib/device-media-sync-execution.ts`             |
| 8   | [SPA-142](https://linear.app/space-silo/issue/SPA-142) | 132, 139 | Resume actual work on Wi-Fi return while the same screen stays open.                     | `providers/DeviceMediaSyncProvider.tsx`, `providers/DeviceMediaUploadProvider.tsx`, `lib/device-media-sync-policy.ts`                |
| 9   | [SPA-143](https://linear.app/space-silo/issue/SPA-143) | 131      | Anchor the first merge and restore verified pairs without duplicate flashes on relaunch. | `lib/device-media-gallery.ts`, `utils/gallery-feed-merge.ts`, `utils/gallery-window.ts`, `components/gallery/GalleryBrowserGrid.tsx` |
| 10  | [SPA-144](https://linear.app/space-silo/issue/SPA-144) | 131      | Show each photo’s result when ready, without intermediate Gallery badges.                | `utils/device-media-status.ts`, `components/gallery/GalleryBrowser.tsx`, `components/gallery/GalleryBrowserGrid.tsx`                 |
| 11  | [SPA-145](https://linear.app/space-silo/issue/SPA-145) | 132, 138 | Update “Already backed up” progressively during long pages of cached matches.            | `lib/device-media-sync-runner.ts`, `lib/device-media-sync-progress.ts`, `utils/device-media-status-cache.ts`                         |

#### Phase 2 follow-ups from the Pixel 10 checkpoint

The [Pixel 10 checkpoint](https://linear.app/space-silo/issue/SPA-145#comment-67a44668-7451-49f2-8d78-f88561b738f4) used a fresh install after the tester cleared the app cache and reset the database. Backup resumed after Wi-Fi returned and after the app reopened. Gallery tiles stopped jumping. The fresh run reached **535 items at 5 minutes** and **1,747 at 30 minutes**. The [project results](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) record the limits of comparing these counts across runs.

Start with navigation because missed taps can prevent switching screens. The tester saw this while Gallery checked visible photos. Whether automatic backup was also running is unknown. A placeholder and badge took about 1 second to appear, then the image took about 2 more seconds, even on reverse scroll. Loading the next page took roughly 3–5 seconds. Measure these delays separately.

| #   | Issue                                                  | Needs | Outcome                                                                                      | Source entry points                                                                                                                 |
| --- | ------------------------------------------------------ | ----- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 12  | [SPA-148](https://linear.app/space-silo/issue/SPA-148) | —     | Open side navigation reliably with one tap while Gallery checks visible photos.              | `components/base-layout.tsx`, `app/(tabs)/_layout.tsx`, `lib/device-media-gallery.ts`                                               |
| 13  | [SPA-146](https://linear.app/space-silo/issue/SPA-146) | —     | Show recently viewed images promptly on reverse scroll while keeping verified pairs stable.  | `components/gallery/GalleryBrowserGrid.tsx`, `utils/gallery-window.ts`                                                              |
| 14  | [SPA-147](https://linear.app/space-silo/issue/SPA-147) | —     | Reduce the wait for the next usable Gallery rows while preserving order and scroll position. | `components/gallery/GalleryBrowser.tsx`, `hooks/useGalleryFeed.ts`, `hooks/useDeviceMediaGallery.ts`, `lib/device-media-gallery.ts` |

#### Phase 2 device checkpoint before SPA-134

- **Gallery.** Compare idle, Gallery checks with backup off, backup with Gallery closed and both running. Record missed taps and time from tap to drawer opening. On first scroll, reverse scroll and process relaunch, time the placeholder, result badge and image from viewport entry. Separately time the next usable rows from the load threshold. Check for jumps and duplicate tiles.
- **Backup.** Repeat the fixed 100-photo backup and complete the deferred 2,500+ item run. After each finishes, use **Sync now** on the unchanged library with the same account, installation, cache and database. Measure discovery time separately from the first visible count and longest gap between updates. Use the unchanged results to choose the simplest approach for SPA-134.
- **Progress and recovery.** Record cumulative items and bytes at 5 minutes, 30 minutes and completion. Separate time spent waiting for OS execution, network or charging. Check progress within pages and past 100, notification stability, original start time, minimize and lock, restart and remote album unlink. Confirm new acknowledged work after Wi-Fi returns without navigating, and after reopening without pressing Sync now.

### Phase 3 — Large libraries and final validation

| #   | Issue                                                  | Needs                   | Outcome                                                  | Source entry points                                                                                                                                                                                      |
| --- | ------------------------------------------------------ | ----------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 15  | [SPA-134](https://linear.app/space-silo/issue/SPA-134) | 132, 133, 141, 142, 145 | Discover changes incrementally with safe fallback scans. | `lib/device-media-library.ts`, `lib/device-media-store.ts`, `lib/device-media-sync-runner.ts`, `apps/native/modules/camera-roll/ios/SpaceSiloCameraRollModule.swift`                                     |
| 16  | [SPA-135](https://linear.app/space-silo/issue/SPA-135) | 125, 134, 139, 143, 144 | Compare matched releases and document remaining risks.   | SPA-130 probes, `apps/native/test/gallery.test.ts`, `apps/native/test/device-media-sync-runner.test.ts`, `apps/core/test/device-media.integration.test.ts`, `apps/core/test/gallery.integration.test.ts` |

## Measurements

Keep comparable aggregate results in the [Linear project description](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) and link supporting evidence from the issue. Use the [SPA-136 workstation protocol](../../apps/core/benchmark/README.md) for relevant runs. Keep workstation, simulation and physical device results separate.

Use the local `spa-130-baseline` tag (`1824f59`) for phone comparisons. Keep probes small, opt-in and privacy-safe.

| Scenario                             | What to record                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| First Gallery screen with backup off | Time to first fresh badge and all visible results, scrolling stalls and zero automatic uploads |
| Warm Gallery reopen                  | Time to cached badges                                                                          |
| Foreground backup of 100 local JPEGs | Time to first upload byte and completion, with server finalize time separated where available  |
| Unchanged repeat                     | Assets inspected, bytes hashed, status checks and upload requests                              |

Each later issue measures its own additional metrics. If a counter was absent from SPA-130, run the same focused probe on the saved revision and the changed build. Match hardware, release configuration, fixture, network and cache state. Record sample counts and ranges for small samples. Separate physical device results from simulations and estimates. Reserve the complete Android and iOS comparison for SPA-135.

## Manual checks on Android and iOS

1. Launch outside Gallery with no profile, then with backup disabled. Open Gallery, rotate, fling, reverse and reopen after process exit. Try phone (~3 × 7) and tablet (~4 × 7) layouts. Check the first merge for jumps and relaunch for duplicate tiles. Expect no interim badges, no distant checks, no repeated hashing or requests for valid warm results and zero automatic uploads. Try a manual upload.
2. Start offline, reconnect, switch accounts mid-check and change photo permissions. Verify limited access, stale states, remote Trash and purge. Test Android Camera versus Downloads and content URIs, plus iOS screenshots, Live Photos and cloud-only originals.
3. Run a due backup with Gallery closed, then open it on the same and a different target. Track progress across page boundaries. Test minimize, lock and OS suspension separately from restart. Change Wi-Fi and charging, verify automatic recovery when eligible, interrupt a video, restart and resume. Check one committed copy, receipts, collision choices and untouched originals.
4. Edit a companion, import an older photo and unlink a previously placed item remotely. Verify missed-change recovery and missing placement without relinking. Restart the server with previews pending and check placeholders, covers and eventual readiness.

## Fresh-session prompt

Paste this unchanged into a fresh session. Linear supplies the current issue status and scope.

```text
Continue the SpaceSilo Mobile Device Sync roadmap. Follow AGENTS.md and
docs/agents/linear-workflow.md. Read docs/agents/mobile-device-sync-roadmap.md,
the Linear SpaceSilo — Product Overview and project P-SPA-4.

Select the first issue in roadmap order that is Backlog, Todo or In Progress
and whose live Linear blockers are all Done. Skip In Review and Done.
Read the full issue and its blockers. If none is ready, report what remains.
Otherwise move the selected issue to In Progress before implementation.
Work on that issue only.

Verify current code. Consult relevant sections of mobile-device-sync-audit.md
for historical evidence and the older refinement only if needed. Reuse existing
code and keep changes simple. Preserve account isolation, original files,
complete verification and independent Gallery and automatic backup behavior.
Keep diagnostics opt-in, local and privacy-safe.

Use one main agent. Faster, cheaper subagents are optional for independent
investigation or regression review when they save time or context.
Run focused tests and package checks, then review the scoped diff.
Do not start development servers, Expo, browsers or Playwright.
I will test on physical devices.

Update Linear with results, unmeasured items and manual checks. Tick only
verified criteria. Move completed implementation to In Review. Leave Done
to me. Edit the roadmap only if architecture, dependencies or order change.

For issues affecting backup performance, verification, hashing, transfer
or finalization, consult apps/core/benchmark/README.md and use the existing
local benchmark when relevant. The reusable fixture is available at
C:\Users\Filip\Documents\sample_photos. Keep it unchanged.

Compare relevant aggregate metrics against SPA-136 and subsequent
benchmark results. Use the same workload and configuration. Run only
the scenarios relevant to the change. Distinguish workstation benchmarks
from physical-device measurements. Never reset the development database
for benchmarking. Keep benchmark output compact and privacy-safe.

Finish with changes, validation, manual checks, remaining risks and the next
recommended issue. Include the phase checkpoint when applicable. Stop there.
```
