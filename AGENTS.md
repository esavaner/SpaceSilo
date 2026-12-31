# Stowfinch agent guide

Use the prompt copy unless changed. Resolve and report conflicts in order — user, issue, project spec, this guide.

- [Repo map](README.md) as needed. Skip `apps/docs` unless requested. Avoid broad reads of generated files, build output and lockfiles. Estimate sizes or tokens only for explicit context audits.
- Follow the [Linear workflow](docs/agents/linear-workflow.md) before coding Linear issues. Only the user marks **Done**.

## Implementation

Target fresh installs until MVP. Work from shared contracts and schema to Core, then native.

- **Shared** — `@repo/shared/common` for portable code, `@repo/shared/server` for Prisma and DTOs. Import controller DTOs as runtime values for NestJS validation.
- **Prisma** — Edit [schema](apps/shared/src/prisma/schema.prisma) and [initial migration](apps/shared/src/prisma/migrations/20260127001311_init/migration.sql) together. [Regenerate and test](README.md#validation). Reset persistent databases only on explicit request.
- **UI** — Build native-first with `@repo/shared/native`. Read the [guide](docs/agents/shared-components.md) before changing shared controls. Document platform exceptions. Use units in theme dimensions, theme placeholders in styled templates and `useThemeColors()` for raw colors.
- **Text** — Production strings only in [en.json](apps/native/src/i18n/locales/en.json). Follow [count, error and toast conventions](apps/native/README.md#localization-and-errors). Return [stable API keys](apps/shared/src/constants/api.ts) with public parameters.

## Validation

- Extend [existing tests](docs/agents/testing.md). Reproduce bugs with a failing test first. Use [disposable PostgreSQL](apps/core/test/fixtures/core.ts) for Core integration.
- Run [focused checks and tests](README.md#validation) from the root with `pnpm.cmd` in PowerShell. Include affected consumers of shared changes.
- Reserve `export:web` for dependency, package export, Metro, Babel or bundling changes. The user tests UI. Start dev servers, Expo, Playwright or browsers only on request or for necessary web-only reproduction. **Never kill the backend on port 3100.**
- Report changes, validation, manual checks and risks. Omit empty sections.
