# Testing Stowfinch

Start with the failure a user would notice. Extend an existing feature scenario when it covers the same outcome. For a bug, run the regression case against the broken code first.

## Choose a suite

The folder describes what the test exercises. Name the file after the feature or behavior, for example `gallery-transfer.test.ts`. Use the same naming in both packages.

| Suite                                                    | Use it for                                                                                                          | Example                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [Core standalone](../../apps/core/test/standalone)       | Rules and file operations that run without a Core server or PostgreSQL. Temporary files and real codecs are fine.   | [Path containment](../../apps/core/test/standalone/shelf-path.test.ts)          |
| [Core integration](../../apps/core/test/integration)     | API permissions, database changes, migrations, jobs and recovery against a disposable server.                       | [Interrupted transfers](../../apps/core/test/integration/file-transfer.test.ts) |
| [Native unit](../../apps/native/test/unit)               | A single rule, transformation or state machine with controlled inputs.                                              | [Retry policy](../../apps/native/test/unit/device-media-sync-policy.test.mjs)   |
| [Native integration](../../apps/native/test/integration) | Cooperation between clients, hooks, providers, caches, platform adapters or build configuration.                    | [Server connections](../../apps/native/test/integration/connection.test.mjs)    |
| [Native components](../../apps/native/test/components)   | Actions, accessible labels, disabled states and other behavior exposed by a screen or control, including shared UI. | [Snapshot deletion](../../apps/native/test/components/backup-deletion.test.mjs) |

Keep helpers local until another suite needs them. Put reusable setup in the package's `test/fixtures` folder. For example, Core tests that need several access levels can use the [shared shelf fixture](../../apps/core/test/fixtures/shared-shelf.ts). Data shared by Core and native lives in [shared/test](../../apps/shared/test).

## Decide what to cover

- Prioritize access control, data integrity, interrupted work and recovery. Check what was stored, what stayed untouched and what a retry does.
- Cover a rule once where it is enforced. Add another layer when it can fail independently. For snapshot deletion, Core verifies which files survive. The component verifies which snapshot the user confirms and that cancel sends no request.
- Use a table for variations of the same rule. Label each input so failures identify it. Keep dependent steps of a single workflow together.
- Repeat a workflow across platforms when the behavior differs, such as keyboard insets on Android and iOS. Check input variations like [server addresses](../../apps/native/test/unit/validators.test.mjs) directly at the validator.
- Prefer observable results over mock call sequences. Check call counts when repeated work is itself the bug, such as a duplicate upload. Leave cosmetic layout and device feel to manual checks.
- When a test duplicates an existing one, merge the unique cases into the feature suite. Keep the case that reproduces the original failure.

## Browser E2E

Use browser tests when a workflow depends on the real screen, client and server working together. [Files](../../apps/core/e2e/files.e2e.ts) checks the result on disk. [Gallery](../../apps/core/e2e/gallery.e2e.ts) checks related files after a reload and selection across nested albums. Keep each scenario independently runnable. Remove overlapping mock assertions once the new scenario passes. Keep permission failures, interrupted work and device-specific behavior in focused tests.

Run from the root with Docker available. Install Chromium once and repeat after Playwright upgrades.

```powershell
pnpm.cmd --filter @repo/core exec playwright install --only-shell chromium
pnpm.cmd test:e2e
```

CI runs E2E separately from `pnpm.cmd test`. The E2E command exports Expo Web and builds Core. The [web fixture](../../apps/core/test/fixtures/web.ts) starts one disposable Core server and Chromium browser per test file. Use `signIn(ctx, uniqueName)` for a new account and shelf. Use `signInExisting(ctx, name)` for a second device or the [server owner](../../apps/core/e2e/server.e2e.ts). Each sign-in gets its own browser context.

While editing tests, reuse an unchanged web export to run one scenario.

```powershell
pnpm.cmd --filter @repo/core test --config e2e/vitest.config.mjs -t "keeps both files"
```

## Run and isolate tests

Run from the root in PowerShell. Select a category by directory, a feature by filename prefix, or a single file by path. Add `-t` to select a case by name.

```powershell
pnpm.cmd --filter @repo/core test test/standalone/
pnpm.cmd --filter @repo/core test test/integration/setup.test.ts -t "rate limits setup writes"
pnpm.cmd --filter @repo/core test test/integration/device-media-
pnpm.cmd --filter @repo/native test test/unit/
pnpm.cmd --filter @repo/native test test/integration/
pnpm.cmd --filter @repo/native test test/integration/device-media-
pnpm.cmd --filter @repo/native test test/components/
```

Each case must pass alone and in any order. A file can share a [disposable Core server](../../apps/core/test/fixtures/core.ts). Create the records and files each case needs. Restore shared settings, permissions, mocks and timers after changes. Use separate clients for independent rate limits.

After changing shared setup, shuffle the affected suite. Reuse a failing seed to reproduce the order and try a different seed after the fix.

```powershell
pnpm.cmd --filter @repo/core test --sequence.shuffle.tests --sequence.seed=42
pnpm.cmd --filter @repo/native test --sequence.shuffle.tests --sequence.seed=42
```

Run affected consumers of shared code. See [validation](../../README.md#validation) for full checks.

## Outside the package suites

- The [production image workflow](../../.github/workflows/image.yml) runs [release checks](../../scripts/release.test.mjs) and a [smoke test](../../scripts/smoke-image.mjs) for deployment, recovery and storage permissions.
- Use the [device backup benchmark](../../apps/core/benchmark/README.md) to compare throughput on the same machine and sample. Keep deterministic limits, such as avoiding a second upload, in the regular suites.
- Native Vitest runs in Node. The [Android module tests](../../apps/native/modules/media-sync/android/src/test) run separately under Gradle. Report any manual checks still needed for permissions, background execution, layout or [TV navigation](tv-refinement.md).
