# SpaceSilo agent guide

If this guide is already in the prompt, reread it only if the file may have changed.

## Workflow

Until MVP, skip backward compatibility and upgrade paths.

Follow the user's instructions, then the Linear issue, its project specification and this guide. Code describes current behavior. If completed behavior differs from its specification, report the discrepancy, identify which side is outdated and correct it within the task's scope.

For Linear work, read the [Product Overview](https://linear.app/space-silo/document/spacesilo-product-overview-bbd2dec77664) once per session and follow [the Linear workflow](docs/agents/linear-workflow.md). Start only when all blockers are Done. Move ready issues to **In Progress** before implementation and completed work to **In Review**. Only the user moves issues to **Done**.

Use [README.md](README.md) for setup, runtime and deployment. Consult package READMEs for package-specific tasks. Avoid broad reads of generated files, build output and lockfiles. Record resource sizes and estimated token counts only for explicit context audits.

## Repository boundaries

`apps/docs` is parked. Exclude it from implementation and validation unless requested.

### Shared entry points

- `@repo/shared/common` — environment-safe types and values.
- `@repo/shared/server` — backend-only DTOs and Prisma.
- `@repo/shared/native` — native-first components.
- `@repo/shared/native/toast` — platform-specific toast.

### Backend changes

For full-stack stories, implement shared contracts and schema first, then core, then native. Import NestJS controller DTO classes as runtime values. Type-only imports break decorator metadata and validation.

The canonical schema is `apps/shared/src/prisma/schema.prisma`. Until MVP, fold schema changes into the single migration at `apps/shared/src/prisma/migrations/20260127001311_init`. Validate against disposable databases. Reset persistent development databases only when explicitly requested.

## Validation

- Run commands from the repository root. Use `pnpm.cmd` in PowerShell.
- Run the smallest set of checks covering the change. Prefer package-local `check` and relevant tests. Consumers import `@repo/shared` directly from source.
- Add focused integration coverage for backend behavior changes using the [disposable PostgreSQL fixture](apps/core/test/core-fixture.ts). For regressions, add or enable a test demonstrating the failure.
- Run `export:web` only for dependency, package-export, Metro, Babel or bundling changes.
- The user tests UI manually. Start dev servers, Expo, Playwright or browsers only when requested or needed for a web-only reproduction. Never kill an existing backend on port 3100.

## UI and localization

Build native-first React Native components that work on web. Read [the shared component guide](docs/agents/shared-components.md) before changing `apps/shared/src/components`. Keep each component in one platform-neutral file unless an exception is documented.

Spacing, radius, border, font-size and line-height tokens include CSS units. Theme placeholders resolve in styled templates. Use `useThemeColors()` for raw icon, placeholder and inline colors.

Localize all user-facing strings. Add keys only to `apps/native/src/i18n/locales/en.json`. Compose simple counts as `${count} ${t('files')}`. Reserve i18next interpolation for full sentences with meaningful parameter names. Backend responses use stable message keys and parameters.

## Final response

Briefly summarize changed behavior, validation, manual checks and unresolved risks. Omit empty sections.
