# Mobile Device Sync implementation roadmap

Use the [fresh-session prompt](#fresh-session-prompt) unchanged. Select the first eligible issue below using live Linear state. [Linear P-SPA-4](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) owns the specification, progress, acceptance criteria and blockers. The [historical audit](mobile-device-sync-audit.md) describes `d157d81`. Its phone timings are estimates and its startup checking proposal is superseded.

## Architecture

- **Gallery** checks the selected signed-in account on demand, even without a backup profile. Derive visible device IDs from the measured, grouped, merged grid. The four extra mounted rows on each side serve rendering only. Publish ready results in small batches, reprioritize on scroll and optionally prefetch about two adjacent rows total while idle. Restore verified pairs from compatible SQLite evidence on relaunch. Preserve the visible scroll anchor during the first merge and subsequent updates. No launch sweep or Gallery-initiated transfer.
- **Gallery paging** keeps verified originals at their Camera Roll dates. For a server page that arrives first, check fresh SQLite candidates against current Camera Roll membership before deferring the server tiles. Only the device page can restore the full pair. Advance both feeds in bounded windows even when an entire upload has a different date. Test one continuous forward pass across both dates before reversing. A duplicate can appear in separate viewports without ever appearing twice in a single frame.
- **Status** keeps unchecked, checking, uploading and stale states internally. Show a badge only when that photo has a result. A fresh cached result qualifies immediately. Keep verified, confirmed local-only and actionable outcomes distinct. Keep server-only tiles unbadged. Skip rotating checks, the yellow progress cloud and Gallery-wide counters. Show ongoing transfer progress in Sync, the queue and the notification. Share SQLite hashes by component version and verification by compatible observation, server and account. Join in-flight work within a runtime. Detach obsolete consumers and reject late results. Use the runner’s rolling seven-day expiry plus targeted invalidation on known changes.
- **Automatic backup** independently schedules one-way Camera Roll and mapped-album work for one opted-in account. Keep foreground and headless execution on the shared runner. Bound work across pages and preserve server offsets, collision choices, complete manifests, receipts, Trash and purge suppression. Share cumulative progress, start time and a single local notification across batches and resumptions. Recheck eligibility on reconnect. Continue active transfers where the OS allows and recover from suspension with one owner per transfer. Verify placement separately. Keep originals safe. Scoped absence cannot justify global pruning or device cleanup.
- **Backup discovery** uses MediaStore generations or PhotoKit change history with a SQLite checkpoint per installation, account and scope. Process changed photos first, then revalidate cached evidence and album membership in batches. Use complete paged scans for gaps, ambiguous changes and periodic reconciliation. Gallery does not advance backup checkpoints.
- **Server** checks each manifest against relevant candidates. Keep integrity and deletion checks at commit. Generate replaceable derivatives after durable success. Measure before adding revision tokens, new endpoints or more concurrency.

## Implementation sessions

### Phases 1–3 — Complete

Phase 1 introduced Gallery and backup. Phase 2 improved browsing, progress and recovery. Phase 3 added incremental discovery and completed the first validation pass. Four Linear issues summarize the work and link to the original records.

| Completed work                                                            | Behavior                                                                                                                             |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| [SPA-129 · Gallery](https://linear.app/space-silo/issue/SPA-129)          | Merge verified pairs and show per-photo results for the selected account. Browsing never uploads.                                    |
| [SPA-73 · Uploads](https://linear.app/space-silo/issue/SPA-73)            | Resume from server offsets, verify originals and save receipts before generating previews.                                           |
| [SPA-111 · Automatic backup](https://linear.app/space-silo/issue/SPA-111) | Discover changes, reconcile mapped albums and resume eligible runs across interruptions.                                             |
| [SPA-130 · Performance](https://linear.app/space-silo/issue/SPA-130)      | Compare [phone measurements](mobile-device-sync-baseline.md) and [workstation runs](../../apps/core/benchmark/README.md) separately. |

The [Pixel 10 checkpoint](https://linear.app/space-silo/issue/SPA-145#comment-67a44668-7451-49f2-8d78-f88561b738f4) and [validation report](https://linear.app/space-silo/document/spa-135-gallery-and-backup-validation-workstation-results-and-open-c0d415d2ce32) retain the evidence. The Android emulator run verified all 127 originals and receipts after interruption. Five bugs and the remaining physical checks carry into Phase 4.

### Phase 4 — Test, fix and retest

**Pause manual testing while any bug is open.** Work on one eligible issue per session in the order below. Check live Linear blockers first. Use automated regression tests, package checks and relevant workstation benchmarks during fixes.

| Order | Issue                                                  | Fix                                                                       |
| ----- | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| 1     | [SPA-149](https://linear.app/space-silo/issue/SPA-149) | Preserve new and reused counts after process death.                       |
| 2     | [SPA-150](https://linear.app/space-silo/issue/SPA-150) | Count recovered bytes in opt-in diagnostics.                              |
| 3     | [SPA-151](https://linear.app/space-silo/issue/SPA-151) | Avoid January 1970 dates when capture metadata is missing.                |
| 4     | [SPA-152](https://linear.app/space-silo/issue/SPA-152) | Show that Sync has never run before the first backup.                     |
| 5     | [SPA-153](https://linear.app/space-silo/issue/SPA-153) | Keep Gallery rows in place when the account message changes.              |
| 6     | [SPA-154](https://linear.app/space-silo/issue/SPA-154) | Offer photo access on first use before sending Android users to settings. |
| 7     | [SPA-155](https://linear.app/space-silo/issue/SPA-155) | Keep Gallery rows visible during fast reverse scrolling on Android.       |
| 8     | [SPA-156](https://linear.app/space-silo/issue/SPA-156) | Load Gallery photos after repeated fast forward scrolls on Android.       |
| 9     | [SPA-157](https://linear.app/space-silo/issue/SPA-157) | Keep the visible photo in place when a later page merges after a fling.   |
| 10    | [SPA-158](https://linear.app/space-silo/issue/SPA-158) | Keep Gallery rows visible when a later page merges after a forward fling. |
| 11    | [SPA-159](https://linear.app/space-silo/issue/SPA-159) | Show each backed-up photo once during forward Gallery scrolling.          |

#### Retest checkpoint

1. Check live Linear status for every bug found in this cycle, including later additions. Wait until **all are Done** before running or requesting any manual checks on an emulator or physical device. In Review still counts as open. While waiting, report outstanding issues and defer the manual checklist.
2. Once clear, replay each bug’s reproduction on the same fixed build, then run the [manual checks](#manual-checks-on-android-and-ios). Record results, remaining risks and unmeasured scenarios in Linear. Keep emulator and physical evidence separate.
3. If testing uncovers any bug, pause manual testing. Reopen the affected bug or file a linked Backlog issue for a new defect. Add new bugs to the roadmap in priority order. Fix the open bugs, then repeat the checkpoint. Finish when the retest passes with no open bugs.

## Measurements

Keep comparable aggregate results in the [Linear project description](https://linear.app/space-silo/project/mobile-device-sync-615505895f9b) and link supporting evidence from the issue. Use the [SPA-136 workstation protocol](../../apps/core/benchmark/README.md) for relevant runs. Keep workstation, simulation and physical device results separate.

Use the local `spa-130-baseline` tag (`1824f59`) for phone comparisons. Keep probes small, opt-in and privacy-safe.

| Scenario                             | What to record                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| First Gallery screen with backup off | Time to first fresh badge and all visible results, scrolling stalls and zero automatic uploads |
| Warm Gallery reopen                  | Time to cached badges                                                                          |
| Foreground backup of 100 local JPEGs | Time to first upload byte and completion, with server finalize time separated where available  |
| Unchanged repeat                     | Assets inspected, bytes hashed, status checks and upload requests                              |

Each later issue measures its own additional metrics. If a counter was absent from SPA-130, run the same focused probe on the saved revision and the changed build. Match hardware, release configuration, fixture, network and cache state. Record sample counts and ranges for small samples. Separate physical device results from simulations and estimates. Complete the matched Android and iOS comparison at the Phase 4 retest checkpoint.

## Manual checks on Android and iOS

Run only after the [retest checkpoint](#retest-checkpoint) permits manual testing. Include the outstanding Phase 2 measurements.

1. Compare idle navigation, Gallery checks with backup off, backup with Gallery closed and both running. Record missed taps and drawer latency. Time placeholders, badges and images separately on first scroll, reverse scroll and relaunch. Measure the delay from the load threshold to the next usable rows.
2. Repeat the fixed 100-photo backup and the deferred 2,500+ item run. After each, use **Sync now** on the unchanged library with the same account, installation, cache and database. Measure discovery, first visible count and longest gap between updates separately. Record cumulative items and bytes at five minutes if still running and at completion. Skip the 30-minute upload check.
3. Check progress within pages and past 100, notification stability and original start time. Separate OS, network and charging waits. Confirm new acknowledged work after Wi-Fi returns without navigating, and after reopening without pressing Sync now.

#### Gallery and backup scenarios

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

Select the first Phase 4 issue in roadmap order that is Backlog, Todo or In Progress
and whose live Linear blockers are all Done. Skip In Review and Done.
If none is ready, check the Phase 4 retest checkpoint, report any open bugs
or readiness for a combined retest, and stop. Otherwise read the full issue
and its blockers. Move the selected issue to In Progress before implementation.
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
Do not run or request manual testing on emulators or physical devices
until all bugs from this cycle are Done in Linear, including later findings.
Defer per-issue manual checks to the combined Phase 4 retest.

Update Linear with results, unmeasured items and manual checks. Tick only
verified criteria. Move completed implementation to In Review. Leave Done
to me. Edit the roadmap only if architecture, dependencies or order change.

For issues affecting backup performance, verification, hashing, transfer
or finalization, consult apps/core/benchmark/README.md and use the existing
local benchmark when relevant. The reusable fixture is available at
C:\Users\Filip\Documents\sample_photos. Keep it unchanged.

Compare relevant aggregate metrics against project overview and subsequent
benchmark results. Use the same workload and configuration. Run only
the scenarios relevant to the change. Distinguish workstation benchmarks
from physical-device measurements. Never reset the development database
for benchmarking. Keep benchmark output compact and privacy-safe.

Finish with changes, validation, manual checks, remaining risks and the next
recommended issue. Include the phase checkpoint when applicable. Stop there.
```
