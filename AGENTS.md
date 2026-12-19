# SpaceSilo agent guide

Reuse the prompt copy unless this file may have changed.

## Scope

- Follow the user, then the Linear issue, project spec and this guide. Resolve discrepancies in scope and report what was outdated.
- For Linear work, follow the [issue workflow](docs/agents/linear-workflow.md). Once blockers are **Done**, move work to **In Progress** before coding and **In Review** after validation. Only the user marks issues **Done**.
- See [setup and deployment](README.md), [Core](apps/core/README.md) and [Expo](apps/native/README.md). Skip `apps/docs` unless requested.
- Avoid broad reads of generated files, build output and lockfiles. Record sizes and token estimates only for explicit context audits.

## Implementation

- Skip backward compatibility and upgrade paths until MVP. Work from shared contracts and schema to Core, then native.
- Use `@repo/shared/common` for portable types and values and `@repo/shared/server` for Prisma and DTO classes. Import controller DTOs as runtime values for NestJS validation.
- Fold [schema](apps/shared/src/prisma/schema.prisma) changes into the [initial migration](apps/shared/src/prisma/migrations/20260127001311_init/migration.sql). Regenerate Prisma and [validate](.github/workflows/ci.yml) on disposable databases. Reset persistent databases only on explicit request.
- Build native-first UI with `@repo/shared/native` and `@repo/shared/native/toast`. Read the [component guide](docs/agents/shared-components.md) before editing `apps/shared/src/components`. Document platform exceptions.
- Theme dimensions include units. Use theme placeholders in styled templates and `useThemeColors()` for raw colors.
- Localize production text only in [en.json](apps/native/src/i18n/locales/en.json). Compose counts as `${count} ${t('files')}`. Reserve interpolation for sentences with named parameters. Return [stable API keys](apps/shared/src/constants/api.ts) and public parameters.

## Validation

- Run focused checks and tests from the root with `pnpm.cmd` in PowerShell. Prefer package-local `check`. Check affected consumers of shared changes.
- Use the [disposable PostgreSQL fixture](apps/core/test/core-fixture.ts) for backend tests. Cover regressions with a test that fails on the original code.
- Reserve `export:web` for dependency, package export, Metro, Babel or bundling changes. The user tests UI manually. Start dev servers, Expo, Playwright or browsers only on request or for a necessary web-only reproduction. Never kill an existing backend on port 3100.
- Report behavior changes, validation, manual checks and unresolved risks. Omit empty sections.
