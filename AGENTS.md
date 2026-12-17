# SpaceSilo agent guide

Reuse this guide from the prompt unless the file may have changed.

## Scope

- Follow the user, then the Linear issue, project spec and this guide. If completed work differs from the spec, identify which is outdated, fix it within scope and report it.
- For Linear work, read the [Product Overview](https://linear.app/space-silo/document/spacesilo-product-overview-bbd2dec77664) once per session and follow the [issue workflow](docs/agents/linear-workflow.md). Once blockers are **Done**, move ready issues to **In Progress** before coding and **In Review** after validation. Only the user marks issues **Done**.
- See the [README](README.md) for setup and deployment and the [core](apps/core/README.md) or [native](apps/native/README.md) guide for package work. Skip `apps/docs` unless requested.
- Avoid broad reads of generated files, build output and lockfiles. Record sizes and token estimates only for explicit context audits.

## Implementation

- Skip backward compatibility and upgrade paths until MVP. Work from shared contracts and schema to core, then native.
- Use `@repo/shared/common` for portable types and values, `@repo/shared/server` for Prisma and DTO classes. Import controller DTOs as runtime values for NestJS validation.
- Fold [schema](apps/shared/src/prisma/schema.prisma) changes into the [initial migration](apps/shared/src/prisma/migrations/20260127001311_init/migration.sql). Regenerate Prisma and validate on disposable databases. Reset persistent databases only on explicit request.
- Build native-first UI for devices and web with `@repo/shared/native` and `@repo/shared/native/toast`. Read the [component guide](docs/agents/shared-components.md) before editing `apps/shared/src/components`. Keep components platform-neutral unless an exception is documented.
- Theme dimensions include units. Use theme placeholders in styled templates and `useThemeColors()` for raw colors.
- Localize production text in [en.json](apps/native/src/i18n/locales/en.json) only. Compose counts as `${count} ${t('files')}`. Reserve interpolation for sentences with named parameters. Return [stable API keys](apps/shared/src/constants/api.ts) and public parameters.

## Validation

- Run the smallest relevant checks and tests from the root. Prefer package-local `check` and use `pnpm.cmd` in PowerShell. Check affected consumers of shared source.
- Cover backend behavior with the [disposable PostgreSQL fixture](apps/core/test/core-fixture.ts). For regressions, add or enable a test that demonstrates the failure.
- Run `export:web` only for dependency, package export, Metro, Babel or bundling changes. The user tests UI manually. Start dev servers, Expo, Playwright or browsers only on request or for a necessary web-only reproduction. Never kill an existing backend on port 3100.
- Summarize changed behavior, validation, manual checks and unresolved risks. Omit empty sections.
