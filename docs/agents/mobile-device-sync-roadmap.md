# Mobile Device Sync implementation roadmap

Use the [fresh-session prompt](#fresh-session-prompt) unchanged, starting with SPA-130. [Linear P-SPA-4](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) owns the specification, progress, acceptance criteria and blockers. The [historical audit](mobile-device-sync-audit.md) describes `d157d81`. Its phone timings are estimates and its startup checking proposal is superseded.

## Architecture

- **Gallery** checks the selected signed-in account on demand, even without a backup profile. Show cached badges immediately. Derive visible device IDs from the measured, grouped, merged grid. The four extra mounted rows on each side serve rendering only. Publish ready results in small batches, reprioritize on scroll and optionally prefetch about two adjacent rows total while idle. No launch sweep or Gallery-initiated transfer.
- **Status** distinguishes unchecked, checking, confirmed local-only, verified, uploading, stale and attention. Keep server-only tiles unbadged. Merge verified pairs. Share SQLite hashes by component version and verification by compatible observation, server and account. Join in-flight work within a runtime. Detach obsolete consumers and reject late results. Start with the runner’s rolling seven-day expiry plus targeted invalidation on known changes.
- **Automatic backup** independently schedules one-way Camera Roll and mapped-album work for one opted-in account. Keep foreground and headless execution on the shared runner. Bound work across pages and preserve server offsets, collision choices, complete manifests, receipts, Trash and purge suppression. Verify placement separately. Keep originals safe. Scoped absence cannot justify global pruning or device cleanup.
- **Server** checks each manifest against relevant candidates. Keep integrity and deletion checks at commit. Generate replaceable derivatives after durable success. Measure before adding revision tokens, new endpoints or more concurrency.

## Implementation sessions

Work on one issue per session. The “Needs” column lists open prerequisites at planning time. Check live Linear relations before starting. Paths start at `apps/native/src/` unless prefixed with `apps/` or `core/`, which denotes `apps/core/src/services/`.

### Phase 1 — Fast, reliable Gallery status

| #   | Issue                                                  | Needs    | Outcome                                                         | Source entry points                                                                                                                                                                                              |
| --- | ------------------------------------------------------ | -------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [SPA-130](https://linear.app/space-silo/issue/SPA-130) | —        | Capture a lightweight baseline before changing behavior.        | `hooks/useDeviceMediaGallery.ts`, `lib/device-media-sync-runner.ts`, `core/device-media-upload.service.ts`                                                                                                       |
| 2   | [SPA-127](https://linear.app/space-silo/issue/SPA-127) | —        | Isolate server candidates. Compare single and batched answers.  | `core/device-media.service.ts`, `apps/core/test/device-media.integration.test.ts`                                                                                                                                |
| 3   | [SPA-128](https://linear.app/space-silo/issue/SPA-128) | —        | Protect scoped cache entries and complete component versions.   | `lib/device-media-store.ts`, `lib/device-media-sync-runner.ts`, `utils/device-media-status-cache.ts`                                                                                                             |
| 4   | [SPA-123](https://linear.app/space-silo/issue/SPA-123) | 130      | Stream native hashes off the JS thread.                         | `lib/device-media-library.ts`, `apps/native/modules/camera-roll/` (module example), `apps/native/test/device-media-native.test.mjs`                                                                              |
| 5   | [SPA-129](https://linear.app/space-silo/issue/SPA-129) | 127, 128 | Verify visible tiles progressively and share compatible checks. | `components/gallery/GalleryBrowser.tsx`, `components/gallery/GalleryBrowserGrid.tsx`, `utils/gallery-window.ts`, `utils/gallery-feed-merge.ts`, `hooks/useDeviceMediaGallery.ts`, `utils/device-media-status.ts` |

**Device check after SPA-129.** Compare first-screen badges and scrolling with the baseline. Confirm the warm screen does no new hashing or status requests and that browsing works with backup off.

### Phase 2 — Faster automatic backup

| #   | Issue                                                  | Needs         | Outcome                                                              | Source entry points                                                                                                                                 |
| --- | ------------------------------------------------------ | ------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6   | [SPA-131](https://linear.app/space-silo/issue/SPA-131) | 128, 130      | Pass resolved hashes to transfer and coalesce UI updates.            | `lib/device-media-sync-runner.ts`, `providers/DeviceMediaUploadProvider.tsx`, `providers/DeviceMediaSyncProvider.tsx`                               |
| 7   | [SPA-125](https://linear.app/space-silo/issue/SPA-125) | 130           | Commit originals before generating recoverable derivatives.          | `core/device-media-upload.service.ts`, `core/media.service.ts`, `apps/core/src/common/media-assets.ts`, `components/gallery/GalleryBrowserGrid.tsx` |
| 8   | [SPA-132](https://linear.app/space-silo/issue/SPA-132) | 123, 129, 131 | Overlap automatic stages with bounded queues and resumable work.     | `lib/device-media-sync-runner.ts`, `lib/device-media-upload.ts`, `api/core.client.ts`, `apps/native/test/device-media-sync-runner.test.ts`          |
| 9   | [SPA-133](https://linear.app/space-silo/issue/SPA-133) | 128, 130      | Reconcile membership once per target and honor acknowledged unlinks. | `lib/device-media-sync-runner.ts`, `utils/device-media-sync-run.ts`, `utils/device-media-status-cache.ts`, `core/album.service.ts`                  |

**Device check after SPA-133.** Repeat the 100-photo backup and warm run. Check interruption, restart and remote album unlink. Measure how much time an unchanged large library spends in discovery before choosing the simplest approach for SPA-134.

### Phase 3 — Large libraries and final validation

| #   | Issue                                                  | Needs    | Outcome                                                  | Source entry points                                                                                                                                                                                      |
| --- | ------------------------------------------------------ | -------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10  | [SPA-134](https://linear.app/space-silo/issue/SPA-134) | 132, 133 | Discover changes incrementally with safe fallback scans. | `lib/device-media-library.ts`, `lib/device-media-store.ts`, `lib/device-media-sync-runner.ts`, `apps/native/modules/camera-roll/ios/SpaceSiloCameraRollModule.swift`                                     |
| 11  | [SPA-135](https://linear.app/space-silo/issue/SPA-135) | 125, 134 | Compare matched releases and document remaining risks.   | SPA-130 probes, `apps/native/test/gallery.test.ts`, `apps/native/test/device-media-sync-runner.test.ts`, `apps/core/test/device-media.integration.test.ts`, `apps/core/test/gallery.integration.test.ts` |

## Measurements

**SPA-130** saves a runnable baseline revision and replay instructions. Use existing tools and small, opt-in, privacy-safe probes. Keep the first comparison focused.

| Scenario                             | What to record                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| First Gallery screen with backup off | Time to first fresh badge and all visible results, scrolling stalls and zero automatic uploads |
| Warm Gallery reopen                  | Time to cached badges                                                                          |
| Foreground backup of 100 local JPEGs | Time to first upload byte and completion, with server finalize time separated where available  |
| Unchanged repeat                     | Assets inspected, bytes hashed, status checks and upload requests                              |

Each later issue measures its own additional metrics. If a counter was absent from SPA-130, run the same focused probe on the saved revision and the changed build. Match hardware, release configuration, fixture, network and cache state. Record sample counts and ranges for small samples. Separate physical device results from simulations and estimates. Reserve the complete Android and iOS comparison for SPA-135.

## Manual checks on Android and iOS

1. Launch outside Gallery with no profile, then with backup disabled. Open Gallery, rotate, fling and reverse. Try phone (~3 × 7) and tablet (~4 × 7) layouts. Verify progressive badges, no distant checks and zero automatic uploads. Try a manual upload.
2. Start offline, reconnect, switch accounts mid-check and change photo permissions. Verify limited access, stale states, remote Trash and purge. Test Android Camera versus Downloads and content URIs, plus iOS screenshots, Live Photos and cloud-only originals.
3. Run a due backup with Gallery closed, then open it on the same and a different target. Change Wi-Fi and charging, interrupt a video, restart and resume. Check one committed copy, receipts, collision choices and untouched originals.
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
Keep diagnostics opt-in, local and privacy-safe. For SPA-130 capture the
lightweight baseline without optimizing behavior.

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
