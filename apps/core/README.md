# `@repo/core`

NestJS API for SpaceSilo.

Use the repository [README](../../README.md) for installation, development, database, environment, and production instructions. Environment values are validated before the application starts.

Useful commands from the repository root:

```powershell
pnpm.cmd --filter @repo/core dev
pnpm.cmd --filter @repo/core test
pnpm.cmd --filter @repo/core check
pnpm.cmd build:core
```

Backend stories require focused tests. Integration suites use the [core fixture](./test/core-fixture.ts) for disposable PostgreSQL and temporary storage.
