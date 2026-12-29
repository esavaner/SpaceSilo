# Stowfinch

Self-hosted files, photos and notes for phones, web and Android TV. Use personal shelves for private content and shared shelves for collaboration.

[Run locally](#development) · [Run checks](#validation) · [Deploy](#production) · [Recover a server](docs/instance-recovery.md) · [Release](#ci-and-releases) · [Agent guide](AGENTS.md)

- **[Core](apps/core/README.md)** · [Controllers](apps/core/src/controllers) · [Services](apps/core/src/services) · [Server backups](apps/core/README.md#server-backups)
- **[Expo](apps/native/README.md)** · [Routes](apps/native/src/app) · [API client](apps/native/src/api) · [Brand assets](docs/branding/stowfinch.md)
- **[Shared](apps/shared/package.json)** · [Contracts](apps/shared/src/common.ts) · [DTOs](apps/shared/src/dto) · [Prisma schema](apps/shared/src/prisma/schema.prisma) · [UI controls](docs/agents/shared-components.md)

## Prerequisites

Use Node.js 26 and pnpm 12.29.0 (`npm install --global pnpm@12.29.0`). From the root, run `pnpm.cmd install --frozen-lockfile` to install dependencies and generate Prisma. Examples use PowerShell. In other shells use `pnpm`.

## Validation

Checks and tests need no running development server. [Core integration tests](apps/core/README.md#tests) and [browser E2E](docs/agents/testing.md#browser-e2e) use disposable PostgreSQL in Docker. Two-server backup tests also need OpenSSL.

| Task                                                     | Run from the root                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| Lint and type-check one package                          | `pnpm.cmd --filter @repo/native check`                             |
| Test one file                                            | `pnpm.cmd --filter @repo/native test test/unit/viewer.test.ts`     |
| Regenerate Prisma after schema edits                     | `pnpm.cmd --filter @repo/shared db:generate`                       |
| Check migration against schema                           | `pnpm.cmd --filter @repo/core test test/integration/setup.test.ts` |
| Check and test all packages                              | `pnpm.cmd check` then `pnpm.cmd test`                              |
| Run [browser E2E](docs/agents/testing.md#browser-e2e)    | `pnpm.cmd test:e2e`                                                |
| Test release tags and Compose                            | `node --test scripts/release.test.mjs`                             |
| [Benchmark Core routes](apps/core/benchmark/README.md)   | `pnpm.cmd benchmark:core`                                          |
| [Benchmark device backup](apps/core/benchmark/README.md) | `pnpm.cmd benchmark:device-media`                                  |

Use `@repo/core`, `@repo/native` or `@repo/shared` for `check`. Omit the test path for a full Core or native suite.

## Development

After [installation](#prerequisites), Core needs Docker Compose for [PostgreSQL](compose.dev.yml), [supported storage](SECURITY.md#storage) and FFmpeg, ffprobe and ExifTool on `PATH`. Keep this instance private.

```powershell
pnpm.cmd db:up
$data = Join-Path $HOME 'Stowfinch-dev'
$env:DATABASE_URL = 'postgresql://postgres:pass123@127.0.0.1:5432/db?schema=public'
$env:FILES_PATH = Join-Path $data 'files'
$env:STORAGE_PATH = Join-Path $data 'storage'
$env:APPDATA_PATH = Join-Path $data 'appdata'
$env:JWT_SECRET = node -p "require('node:crypto').randomBytes(48).toString('base64')"
$env:CORS_ORIGINS = 'http://localhost:8081'
```

In the same shell, migrate and seed a **fresh development database** once. For [first-owner setup](apps/core/README.md#test-first-owner-setup), stop after migration.

```powershell
pnpm.cmd --filter @repo/shared exec prisma migrate deploy
pnpm.cmd --filter @repo/shared db:seed:dev
pnpm.cmd dev
```

Open [Expo Web](http://localhost:8081), enter `http://localhost:3100` without `/api` and sign in with [dev credentials](apps/shared/src/prisma/seed.ts) `t@t.com` and `123456`. If Expo changes port, update `CORS_ORIGINS` and restart Core.

- **Stop** with Ctrl+C and `pnpm.cmd db:down` to keep data.
- **Restart** with the same variables, including the original `JWT_SECRET` for sessions and backup pairs. Run `pnpm.cmd db:up` then `pnpm.cmd dev`.
- **`pnpm.cmd reset` drops and reseeds the schema at `DATABASE_URL` without confirmation.** Use only on disposable databases.

## Production

Use a dedicated domain for the site (`/`) and API (`/api`). Run one app container per database and storage set because jobs coordinate in memory.

Download `compose.yml` and `env.example` from the same [Linux AMD64 release](https://github.com/esavaner/SpaceSilo/releases) into an empty directory. For source builds use [compose.yml](compose.yml) and [.env.example](.env.example) in the checkout.

In a clean shell, copy the example to a private `.env`.

- Set `DATABASE_URL` to a dedicated database and role on private PostgreSQL reachable from Docker.
- Generate `JWT_SECRET` with `openssl rand -base64 48`. Leave `CORS_ORIGINS` empty.
- Create [three persistent directories](SECURITY.md#storage) with absolute paths and read/write access for the app. Set `STOWFINCH_UID` and `STOWFINCH_GID` if ownership differs from `1000:1000`.

| Installation | Start                                                                |
| ------------ | -------------------------------------------------------------------- |
| Release      | `docker compose pull app` then `docker compose up --no-build --wait` |
| Source       | `docker compose up --build --wait`                                   |

Core migrates on startup. If [health checks](apps/core/src/controllers/health.controller.ts) fail, run `docker compose logs app`.

### First sign-in

**The first person to finish setup claims the server.** Before exposing it, open <http://127.0.0.1:8310> on the host or through `ssh -L 8310:127.0.0.1:8310 user@server`. Create the owner, then [configure HTTPS and verify uploads](SECURITY.md#https-proxy). Enter the public domain without `/api` on phones and TVs.

### Server backups

Before upgrading, check release notes for migrations and [back up the whole instance](docs/instance-recovery.md). [Server snapshots](apps/core/README.md#server-backups) omit accounts, permissions and albums.

## CI and releases

Pull requests and pushes to `master` run [CI](.github/workflows/ci.yml) and [Production image](.github/workflows/image.yml) independently. Run CI manually for a dependency audit or Production image on `master` to scan and save the tested image and software inventory without publishing.

### Production image smoke test

The [smoke test](scripts/smoke-image.mjs) checks setup, media, database outages, restore, upload resumption and storage permissions. It ignores `.env` and cleans up its own containers and volumes.

```powershell
docker build -f apps/core/Dockerfile -t stowfinch:smoke .
node scripts/smoke-image.mjs stowfinch:smoke
```

### Publishing a release

**Verify CI passed on the exact commit before pushing a tag.** Only the image workflow runs on `v*` tags.

Push a new permanent tag such as `v0.1.0` or `v0.1.0-rc.1`. The workflow tests, scans and publishes `ghcr.io/<owner>/stowfinch:<tag>` and attaches digest-pinned Compose, `env.example` and the software inventory to the release. Docker tags replace `+` with `_`. [Check package access](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) on the first release.
