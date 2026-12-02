# SpaceSilo agent guide

This is the canonical engineering guide for agents working in this repository. It wins over generated framework READMEs. If this guide is already present in the prompt, do not reread it unless the on-disk version may have changed.

## Start here

Precedence is: explicit user instruction, then the Linear issue, then its project spec, then this guide. Code is the truth for completed behavior; when code and specifications disagree, report the mismatch and update the relevant specification instead of silently changing behavior.

For a Linear task:

1. Read the `SpaceSilo — Product Overview` once per session.
2. Read the issue's project description, the issue, and its blockers. Do not start blocked work.
3. Follow `docs/agents/linear-workflow.md` for status and issue updates.
4. Move the issue to **In Progress** before implementation.
5. Before reading source code, keep a compact trace of every instruction, config, and documentation resource read, including byte size and approximate token impact when requested or when auditing context use.

Read these only when relevant:

- `docs/agents/shared-components.md` before changing `apps/shared/src/components`.
- `README.md` for development, runtime, deployment, and environment setup.
- `.agents/skills/*` when a skill matches the task.
- `apps/*/README.md` for package-specific notes, not general setup.

When product work is finished, tick the issue acceptance criteria, comment with the implementation summary and manual checks, and move it to **In Review**. The user moves it to **Done**. Put newly discovered work in a new Backlog issue rather than expanding scope.

## Repository map

- `apps/core`: NestJS backend on Node.js.
- `apps/shared`: Prisma schema/client, DTOs, shared constants, and native-first UI components.
- `apps/native`: Expo app for web and mobile.
- `apps/docs`: future Next.js documentation site; parked. Do not edit or validate it unless requested.
- `README.md`: canonical install, development, production, and environment guide.
- `apps/shared/src/prisma/schema.prisma`: canonical data model.
- `apps/shared/src/common.ts`: environment-safe types and runtime values at `@repo/shared/common`.
- `apps/shared/src/server.ts`: DTO classes and Prisma at `@repo/shared/server`; backend-only imports belong on this entry.
- `apps/shared/src/components/index.ts`: native-first UI at `@repo/shared/native`; toast is available at `@repo/shared/native/toast`.

TypeScript is used throughout. The workspace uses pnpm 10, Prisma 7, ESLint 9, Prettier, React 19, and SWC builds. On Windows PowerShell, use `pnpm.cmd`.

## Change rules

- Implement full-stack stories in this order when all layers are in scope: shared contract/schema → core → native.
- Keep changes scoped. Inspect callers, tests, exports, fixtures, and configuration affected by the change.
- Reuse existing helpers, components, and dependencies before adding abstractions or packages.
- Preserve security, boundary validation, accessibility, explicit errors, and data safety.
- Backend contracts that reach the client usually require `apps/shared`, `apps/core`, tests, and `apps/native`.
- Import NestJS DTO classes as runtime values in controllers. `import type` breaks emitted SWC metadata and validation.
- If shared exports change, rebuild `@repo/shared` before validating consumers.
- Every backend story adds focused integration coverage. A security fix should remove or enable any corresponding skipped security test.
- Before the project reaches MVP, keep one Prisma migration: `apps/shared/src/prisma/migrations/20260127001311_init`. Fold schema changes into it and reset development databases.
- Do not start dev servers, Expo, Playwright, or browsers unless requested or needed for a web-only reproduction. The user tests UI manually.

## Commands

Run commands from the repository root.

### Routine validation

```powershell
pnpm.cmd install
pnpm.cmd lint
pnpm.cmd --filter <package> typecheck
pnpm.cmd --filter <package> check
pnpm.cmd build
pnpm.cmd build:core
```

- Prefer package-local lint/typecheck commands for scoped changes.
- Root `typecheck` builds shared first. Root `build` builds shared and core.
- `pnpm.cmd --filter @repo/native export:web` is for dependency, package-export, Metro/Babel, or bundling changes, not routine UI validation.
- CI runs on pushes to `master` and pull request open/synchronize events.

### Database and backend tests

```powershell
docker compose -f compose.dev.yml up -d
pnpm.cmd reset
pnpm.cmd --filter @repo/shared db:push
pnpm.cmd --filter @repo/core test
docker compose -f compose.dev.yml down
```

Backend tests use a disposable PostgreSQL container; they do not use the development database. To expose pending security tests:

```powershell
$env:RUN_PENDING_SECURITY_TESTS='1'
pnpm.cmd --filter @repo/core test
Remove-Item Env:RUN_PENDING_SECURITY_TESTS
```

Runtime setup and all required variables are documented in `README.md`. At minimum, core requires `DATABASE_URL`, `FILES_PATH`, `STORAGE_PATH`, `APPDATA_PATH`, and a 32-character `JWT_SECRET`. If port 3100 is already in use, do not kill the existing backend.

## Native and shared UI

- Build native-first React Native components that also work through react-native-web.
- Keep shared components in one platform-neutral file unless there is a documented exception.
- Preserve web enhancements where supported.
- Follow `docs/agents/shared-components.md` for component-specific lessons, test-page rules, and validation.
- Shared spacing, radius, border, font-size, and line-height tokens already include their CSS units.
- Theme placeholder colors resolve in styled templates; raw icon, placeholder, and inline-color props require `useThemeColors()`.

## Localization

Every user-facing string is localizable:

- Put English keys in `apps/native/src/i18n/locales/en.json`; do not add other locales.
- Keep existing feature key structure aligned.
- For simple counts, compose the count with a translated noun: `${count} ${t('files')}`.
- Reserve i18next interpolation for full sentences and use meaningful parameter names.
- Backend responses must contain stable message keys and params, not user-facing sentences.

## Context discipline

- For Linear tasks, read only the product/project/issue documents and conditional guides required by the scope before source code.
- Reuse context already loaded in the session; do not reread an unchanged file.
- Batch independent searches and reads. Locate relevant symbols before opening implementation files.
- Avoid broad lockfile, build-output, generated-code, and directory reads.
- Run the smallest validation covering the change. Do not duplicate equivalent checks.
- Review a scoped diff before finishing. Inspect `pnpm-lock.yaml` only for relevant dependency entries.
- Keep the end summary short: changed behavior, validation, manual checks, and unresolved risk.
