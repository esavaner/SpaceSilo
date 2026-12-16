# `@repo/core`

See the [root README](../../README.md) for setup and deployment.

Rolldown compiles core and its imports from `@repo/shared/common` and `@repo/shared/server` together. Keep JSX and platform-specific dependencies in the native entry points.

Both `dev` and `debug` build once, then use pnpm to run the Rolldown and Node watchers together. Press Ctrl+C in the parent terminal to stop both. If one watcher exits successfully on its own, pnpm leaves the other running.

Run `pnpm.cmd --filter @repo/core test` with Docker running. The test command builds core first.

Integration tests use the [core fixture](./test/core-fixture.ts), which provisions disposable PostgreSQL and temporary storage independently of the development database.
