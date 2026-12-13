# `@repo/core`

See the [root README](../../README.md) for setup and deployment.

Run `pnpm.cmd --filter @repo/core test` with Docker running. The test command builds shared and core first.

Integration tests use the [core fixture](./test/core-fixture.ts), which provisions disposable PostgreSQL and temporary storage independently of the development database.
