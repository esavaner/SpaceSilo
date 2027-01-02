# Testing Stowfinch

[Package checks and full runs](../../README.md#validation) · [Browser E2E](#browser-e2e) · [Benchmarks](../../apps/core/benchmark/README.md) · [Image smoke test](../../README.md#production-image-smoke-test)

## Choose a suite

Start with the feature name. For example, `pnpm.cmd --filter @repo/native test gallery` runs the Gallery tests across all three native suites. For bugs, reproduce the failure in the closest existing test first.

| Behavior                                                   | Suite                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------- |
| Rules and filesystem operations without a server           | [Core standalone](../../apps/core/test/standalone)       |
| Permissions, database, migrations, jobs and recovery       | [Core integration](../../apps/core/test/integration)     |
| Client rules, transformations and state machines           | [Native unit](../../apps/native/test/unit)               |
| Hooks, clients, caches, platform adapters and build config | [Native integration](../../apps/native/test/integration) |
| UI states, gestures and platform differences               | [Native components](../../apps/native/test/components)   |
| User actions through web UI to persisted data              | [Browser E2E](../../apps/core/e2e)                       |

## Run and isolate tests

Filter by directory, filename prefix or path. Add `-t` for a case name. Run from the root.

```powershell
pnpm.cmd --filter @repo/native test test/components/
pnpm.cmd --filter @repo/native test test/integration/device-media-
pnpm.cmd --filter @repo/core test test/integration/setup.test.ts -t "rate limits setup writes"
```

- **Core** builds before testing. Import providers via `#build/*` so Nest and tests use the same compiled classes. Standalone skips Docker. Each [integration server](../../apps/core/test/fixtures/core.ts) gets a [disposable database](../../apps/core/test/fixtures/postgres.ts) and temporary storage. Two-server tests need OpenSSL on `PATH` or from Git for Windows.
- **Isolation** — Cases must pass alone and in any order. Isolate accounts, rate limits and server-wide changes. Restore settings, permissions, mocks and timers. After changing shared setup, append `--sequence.shuffle.tests --sequence.seed=42`. Replay failing seeds and try a fresh seed after fixing.
- **Fixtures** — Move reused helpers to `test/fixtures` (e.g. [shared shelf](../../apps/core/test/fixtures/shared-shelf.ts)). Cross-package data lives in [shared/test](../../apps/shared/test).

## Decide what to cover

- Test each rule where the code enforces it. Before adding a case, identify the failure that would still pass the existing tests. Use another layer or platform when it can fail independently.
- Keep independent outcomes separate. Use named table cases for branches that need fresh setup. For equivalent inputs to a pure function, use a short loop and label the failing input.
- Check persisted changes, untouched data and retries, especially for permissions, interrupted writes and recovery. Count requests when duplication matters. Keep throughput measurements in the [benchmarks](../../apps/core/benchmark/README.md).

For example, Gallery [unit tests](../../apps/native/test/unit/gallery.test.ts) cover merging and paging. The [cache tests](../../apps/native/test/integration/gallery-cache.test.ts) cover stale responses and account changes. The [GalleryBrowser tests](../../apps/native/test/components/gallery-browser.test.mjs) cover selection and viewer navigation.

Native Vitest runs in Node. [Android module tests](../../apps/native/modules/media-sync/android/src/test) run separately under Gradle. Flag manual checks for permissions, background execution, layout and [TV navigation](tv-refinement.md).

## Browser E2E

With Docker and OpenSSL, install Chromium once and after Playwright upgrades. `test:e2e` exports Expo Web and builds Core separately from `pnpm.cmd test`.

```powershell
pnpm.cmd --filter @repo/core exec playwright install --only-shell chromium
pnpm.cmd test:e2e
```

With an unchanged web export, run [one scenario](../../apps/core/e2e/files.e2e.ts) directly.

```powershell
pnpm.cmd --filter @repo/core test --config e2e/vitest.config.mjs -t "keeps both files"
```

Seed prerequisites outside the UI. Exercise the feature through the UI and verify visible and persisted results. Keep one independent scenario per outcome and merge duplicate coverage.

The [web fixture](../../apps/core/test/fixtures/web.ts) shares Core and Chromium per file. Use `signIn(ctx, uniqueName)` for a new account and shelf, `signInExisting(ctx, name)` for another device or owner, `newPage(ctx)` for guests and [`signInAt`](../../apps/core/e2e/backup-restore.e2e.ts) to choose a peer.

### Library recovery drill

With the browser prerequisites above, run from the root. All servers, databases and storage are disposable.

```powershell
pnpm.cmd --filter @repo/native export:web
pnpm.cmd --filter @repo/core test --config e2e/vitest.config.mjs library-recovery
pnpm.cmd --filter @repo/core test test/integration/recovery- test/integration/backup-coverage
```

The [Chromium drill](../../apps/core/e2e/library-recovery.e2e.ts) saves hashes and grants, creates two complete dates and a newer partial date, then removes the source, database, storage and browser session. It selects the middle date from the retained backup, drops a transfer request, closes the client during retry and stops the replacement during import. After restart it checks all three snapshots, takes the archive offline and verifies access, originals, albums, previews and an editable Markdown task. Only the test browser accepts the self-signed certificate automatically. The replacement trusts the fixture CA.

The integration tests also check denied access, occupied targets, ineligible dates, damaged bytes, expiry and cancellation. For a deployment drill, check certificate trust and proxy forwarding on the actual network, free space on the intended mounts and **Sync** review on each phone. Use isolated test data.
