# Stowfinch agent guide

Use the prompt copy unless this file changed. Resolve and report scope conflicts in priority order — user, issue, project spec, this guide.

- Consult the [repo map](README.md) as needed. Skip `apps/docs` unless requested. Avoid broad reads of generated files, build output and lockfiles. Reserve size and token estimates for explicit context audits.
- For Linear, follow the [workflow](docs/agents/linear-workflow.md) before coding. Only the user marks issues **Done**.

## Implementation

Target fresh installs until MVP. Work from shared contracts and schema to Core, then native.

- **Shared** — `@repo/shared/common` for portable types and values, `@repo/shared/server` for Prisma and DTOs. Import controller DTOs as runtime values for NestJS validation.
- **Prisma** — Update [schema](apps/shared/src/prisma/schema.prisma) and [initial migration](apps/shared/src/prisma/migrations/20260127001311_init/migration.sql) together. [Regenerate Prisma and test the migration](README.md#validation). Reset persistent databases only on explicit request.
- **UI** — Build native-first with `@repo/shared/native`. Read the [component guide](docs/agents/shared-components.md) before changing shared controls. Document platform exceptions. Theme dimensions include units. Use theme placeholders in styled templates and `useThemeColors()` for raw colors.
- **Text** — Production strings go only in [en.json](apps/native/src/i18n/locales/en.json). Follow [count, error and toast conventions](apps/native/README.md#localization-and-errors). Return [stable API keys](apps/shared/src/constants/api.ts) with public parameters.

## Validation

- Follow the [testing guide](docs/agents/testing.md) to choose the suite and extend existing coverage. Add regression tests that fail before the fix. Use [disposable PostgreSQL](apps/core/test/fixtures/core.ts) for Core integration tests.
- Run [focused checks and tests](README.md#validation) from the root with `pnpm.cmd` in PowerShell. Include affected consumers of shared changes.
- Reserve `export:web` for dependency, package export, Metro, Babel or bundling changes. The user tests UI. Start dev servers, Expo, Playwright or browsers only on request or for necessary web-only reproduction. Never kill the backend on port 3100.
- Report changes, validation, manual checks and risks. Omit empty sections.
