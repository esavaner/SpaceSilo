# Stowfinch

Self-hosted files, photos and notes in private and shared shelves for phones, web and TV.

[Develop](#development) · [Test](#validation) · [Deploy](#production) · [Recover](docs/instance-recovery.md) · [Release](#ci-and-releases) · [Agent guide](AGENTS.md)

- [Core API](apps/core/README.md) · [Controllers](apps/core/src/controllers) · [Services](apps/core/src/services) · [Server backups](apps/core/README.md#server-backups)
- [Expo app](apps/native/README.md) · [Routes](apps/native/src/app) · [API client](apps/native/src/api) · [TV](docs/agents/tv-refinement.md) · [Brand](docs/branding/stowfinch.md)
- [Shared](apps/shared/package.json) · [Contracts](apps/shared/src/common.ts) · [DTOs](apps/shared/src/dto) · [Schema](apps/shared/src/prisma/schema.prisma) · [UI controls](docs/agents/shared-components.md)

## Prerequisites

With Node.js 26, run from the repo root. Installation generates Prisma. Use `pnpm` outside PowerShell.

```powershell
npm install --global pnpm@12.29.0
pnpm.cmd install --frozen-lockfile
```

## Development

Keep dev private. Use [supported storage](SECURITY.md#storage) and FFmpeg, ffprobe and ExifTool on `PATH`. If PostgreSQL is already running locally, skip `pnpm.cmd db:up` and use your local database URL in place of the example. Native Core can [back up to an NTFS USB drive on Windows](docs/removable-drive.md#windows-development) without Docker.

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

In the same shell, initialize a **fresh dev database** once. For [first-owner setup](apps/core/README.md#test-first-owner-setup), stop after migration.

```powershell
pnpm.cmd --filter @repo/shared exec prisma migrate deploy
pnpm.cmd --filter @repo/shared db:seed:dev
pnpm.cmd dev
```

In [Expo Web](http://localhost:8081) connect to `http://localhost:3100` and use [dev login](apps/shared/src/prisma/seed.ts) `t@t.com` / `123456`. If Expo changes port, update `CORS_ORIGINS` and restart Core.

- Stop with Ctrl+C and `pnpm.cmd db:down`. Restart with the same variables, `pnpm.cmd db:up` and `pnpm.cmd dev`. Keep `JWT_SECRET` for sessions and backup pairs.
- **`pnpm.cmd reset` drops and reseeds the schema at `DATABASE_URL` without confirmation.** Use only on disposable databases.

## Validation

Checks run without dev servers. Use `@repo/core`, `@repo/native` or `@repo/shared`. Omit the test path for a full Core or native suite.

| Task                                              | Command                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| Lint and type-check                               | `pnpm.cmd --filter @repo/native check`                             |
| [Focused test](docs/agents/testing.md)            | `pnpm.cmd --filter @repo/native test test/unit/viewer.test.ts`     |
| Regenerate Prisma                                 | `pnpm.cmd --filter @repo/shared db:generate`                       |
| Check migration against schema                    | `pnpm.cmd --filter @repo/core test test/integration/setup.test.ts` |
| All packages                                      | `pnpm.cmd check` then `pnpm.cmd test`                              |
| [Browser E2E](docs/agents/testing.md#browser-e2e) | `pnpm.cmd test:e2e`                                                |
| Release tags and Compose                          | `node --test scripts/release.test.mjs`                             |

Core integration, E2E and [benchmarks](apps/core/benchmark/README.md) require Docker. Two-server tests also need OpenSSL.

## Production

Run one app per database and storage set. Jobs coordinate in memory.

Use `compose.yml` and `env.example` from one [Linux AMD64 release](https://github.com/esavaner/SpaceSilo/releases) in an empty directory, or [compose.yml](compose.yml) and [.env.example](.env.example) from source. In a clean shell, copy the example to a private `.env`.

- **`DATABASE_URL`** — Dedicated role and database on private PostgreSQL reachable from Docker.
- **`JWT_SECRET`** — Generate with `openssl rand -base64 48`. Leave `CORS_ORIGINS` empty.
- **[Storage](SECURITY.md#storage)** — Create three writable directories with absolute paths. Set `STOWFINCH_UID` and `STOWFINCH_GID` if ownership differs from `1000:1000`.

For [removable drive backups and recovery](docs/removable-drive.md), set `DRIVE_PARENT` to a dedicated shared Linux mount. Leave it empty to disable drive access in Compose.

| Install | Start                                                                |
| ------- | -------------------------------------------------------------------- |
| Release | `docker compose pull app` then `docker compose up --no-build --wait` |
| Source  | `docker compose up --build --wait`                                   |

Core migrates on startup. Check `docker compose logs app` on failure.

### First sign-in

**The first person to finish setup claims the server.** Open <http://127.0.0.1:8310> locally or via `ssh -L 8310:127.0.0.1:8310 user@server`. Create the owner before exposing the [HTTPS domain](SECURITY.md#https-proxy). Connect clients without `/api`.

### Server backups

Before upgrades, check migration notes and [back up the whole instance](docs/instance-recovery.md). [Entire library snapshots](apps/core/README.md#server-backups) capture accounts, permissions and albums after approval on both servers. [Fresh-server import](apps/core/README.md#transfer-a-library-to-a-fresh-server) rebuilds Gallery and verifies album membership before opening the library. Use selective restore for individual items.

## CI and releases

[CI](.github/workflows/ci.yml) and [Production image](.github/workflows/image.yml) run independently on PRs and `master` pushes. Run CI manually for a dependency audit or Production image on `master` for a scan without publishing.

### Production image smoke test

The [smoke test](scripts/smoke-image.mjs) uses disposable containers and volumes and ignores `.env`.

```powershell
docker build -f apps/core/Dockerfile -t stowfinch:smoke .
node scripts/smoke-image.mjs stowfinch:smoke
```

### Publishing a release

**Verify CI passed on the exact commit before tagging.** Only the image workflow runs on `v*` tags. Push a permanent tag like `v0.1.0` or `v0.1.0-rc.1` to publish `ghcr.io/<owner>/stowfinch:<tag>` (`+` becomes `_`), digest-pinned Compose, `env.example` and the software inventory. [Check package access](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) on first release.
