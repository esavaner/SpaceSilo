# Device backup benchmark

## Requirements

- The project's [Node and pnpm versions](../../../README.md#prerequisites) and repository dependencies installed.
- Docker running.
- FFmpeg and ffprobe on `PATH` for video processing.
- Enough free disk space for copied originals, staging, derivatives and PostgreSQL.

## Run from the repository root

```powershell
pnpm.cmd benchmark:device-media
```

The default reads JPEGs directly under `$HOME\Documents\sample_photos`. Use a directory of distinct, readable, local originals. Each file represents one standalone asset. The benchmark ignores subdirectories, links and unrelated extensions. Source files are read-only. Files reach only a loopback test server with generated names. File modification times supply simulated capture dates and newest-first ordering. Keep the fixture outside the repository.

## Variations

```powershell
# JPEGs plus MP4s. Use 'videos' for MP4s alone or 'heic' for a separate HEIC fixture.
$env:DEVICE_MEDIA_BENCHMARK_MODE = 'all'
pnpm.cmd benchmark:device-media
Remove-Item Env:DEVICE_MEDIA_BENCHMARK_MODE

# Short smoke test with the newest five photos.
$env:DEVICE_MEDIA_BENCHMARK_LIMIT = '5'
pnpm.cmd benchmark:device-media
Remove-Item Env:DEVICE_MEDIA_BENCHMARK_LIMIT
```

Set `DEVICE_MEDIA_BENCHMARK_DIR` to an absolute directory to override the default. The limit applies after filtering and sorting. These are shell variables for the benchmark process. No Expo flag, phone, development server, database reset or sign-in is needed. The command builds core with its shared imports. If the build is current, repeat with `pnpm.cmd --filter @repo/core exec vitest run --config benchmark/vitest.config.mjs`.

## Reading results

- **Cold** starts with an empty SQLite ledger, test account and destination. Compare wall time (`elapsedMs`), time to dispatch the first chunk (`firstChunkMs`), first committed response (`firstCommitMs`), requests, bytes and first-pass uploads. Dispatch precedes actual receipt. OS file caches can already be warm.
- **Pipeline** reports the first status request dispatch (`firstCheckMs`), largest batch handed to the uploader (`peakBatch`) and maximum delay beyond a 10 ms Node timer (`maxLagMs`). Photo and video batches can overlap. The timer includes synchronous Node hashing and server work in the same process. Measure mobile JS stalls separately.
- **Recovery** appears only after failed finalizations matching server-side Prisma P2034 conflicts. Up to three additional runner passes reuse the same ledger and upload identities. File bytes must never be resent. These are explicit benchmark passes. A passing result with conflicts still indicates a production problem.
- **Processing** reports server finalize and commit-to-ready p50/p95 in milliseconds. Readiness runs from the session completion timestamp inside the transaction through worker completion. Backlog counts unfinished items when the runner returns. Drain measures additional milliseconds until the last worker finishes. CPU covers the Node process through drain. Peak RSS covers its lifetime in MiB. Both exclude external processes such as PostgreSQL and FFmpeg.
- **Unchanged** must inspect the same items with zero new hash bytes and zero status or transfer requests.
- **Complete** includes summed cold and recovery run times and throughput. Independent source and stored SHA-256 checks, original sizes, receipt links and a fresh server manifest recheck run outside these timings. Thumbnail and preview counts show files present at verification. A video normally has a poster and no still-image preview.

`summedMs` adds elapsed durations per operation. Hashing includes resolution, SQLite hash lookups and time waiting for space in the ready queue. HTTP timings include local request processing. Server finalize time includes manifest preparation and is inside HTTP finalize time. Device derivatives run after commit and drain before the unchanged pass. Concurrent durations overlap, so never add these columns to estimate wall time.

## What this covers

The harness runs the app's Camera Roll filtering, grouping, sync runner, hash cache, SQLite ledger SQL, upload concurrency, chunk preparation and transfer logic. The Node adapter keeps SPA-136's Noble SHA-256 with 1 MiB reads for comparable results. It cannot measure the Android or iOS native hash module. It uses Node filesystem, SQLite and multipart HTTP adapters with simulated Android library queries. NestJS, PostgreSQL, storage, media processing and receipts are real. The test fixture starts a random loopback port and cleans up its temporary directory and database container after the suite.

Use the same files, machine, versions and mode for comparisons. Record repetitions and ranges. Share only aggregate lines. Keep developer logs private. This measures a workstation in one Node process. It excludes mobile storage bridges, React rendering, the foreground provider queue, scheduling, physical network conditions and device performance. Use the [phone protocol](../../../docs/agents/mobile-device-sync-baseline.md) at the device checkpoints.
