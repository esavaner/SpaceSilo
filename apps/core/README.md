# `@repo/core`

See the [root README](../../README.md) for setup and deployment.

Rolldown compiles core and its imports from `@repo/shared/common` and `@repo/shared/server` together. Both `dev` and `debug` watch that dependency graph. Keep JSX and platform-specific dependencies in the native entry points.

Run `pnpm.cmd --filter @repo/core test` with Docker running. The test command builds core first.

Integration tests use the [core fixture](./test/core-fixture.ts), which provisions disposable PostgreSQL and temporary storage independently of the development database.
