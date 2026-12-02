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

Backend stories require focused tests. Integration tests use a disposable PostgreSQL container and temporary storage; see `apps/core/test/`.
