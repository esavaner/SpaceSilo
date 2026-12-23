# SpaceSilo agent guide

Use the prompt copy unless this file changed. Follow the user, then the issue, project spec and this guide. Resolve and report discrepancies in scope.

- [Find code and commands](README.md) as needed. Skip `apps/docs` unless requested. Avoid broad reads of generated files, build output and lockfiles. Reserve size and token estimates for explicit context audits.
- For Linear work, follow the [issue workflow](docs/agents/linear-workflow.md) before coding. Only the user marks issues **Done**.
- Until MVP, target fresh installs. Work from shared contracts and schema to Core, then native.

## Implementation

- Use `@repo/shared/common` for portable types and values, `@repo/shared/server` for Prisma and DTO classes. Import controller DTOs as runtime values for NestJS validation.
- Edit the [schema](apps/shared/src/prisma/schema.prisma) and [initial migration](apps/shared/src/prisma/migrations/20260127001311_init/migration.sql) together. [Regenerate Prisma and test the migration](README.md#validation). Reset persistent databases only on explicit request.
- Build native-first with `@repo/shared/native`. Read the [component guide](docs/agents/shared-components.md) before editing shared controls. Document platform exceptions. Theme dimensions include units. Use theme placeholders in styled templates and `useThemeColors()` for raw colors.
- Localize production text only in [en.json](apps/native/src/i18n/locales/en.json). Follow [count, error and toast conventions](apps/native/README.md#localization-and-errors). Return [stable API keys](apps/shared/src/constants/api.ts) with public parameters.

## Validation

- Run [focused checks and tests](README.md#validation) from the root with `pnpm.cmd` in PowerShell. Check affected consumers of shared changes. Use [disposable PostgreSQL](apps/core/test/core-fixture.ts) for Core tests. Cover regressions with a test that fails on the original code.
- Reserve `export:web` for dependency, package export, Metro, Babel or bundling changes. The user tests UI manually. Start dev servers, Expo, Playwright or browsers only on request or for a necessary web-only reproduction. Never kill the backend on port 3100.
- Report behavior changes, validation, manual checks and risks. Omit empty sections.
