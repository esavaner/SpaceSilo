# Stowfinch

Self-hosted files, photos and notes for phones, web and Android TV. Each account has a personal shelf. Create shared shelves to give others access.

[Run locally](#development) · [Run checks](#validation) · [CI and releases](#ci-and-releases) · [Deploy](#production) · [Contribute](AGENTS.md)

- **[Core API](apps/core/README.md)** · [Controllers](apps/core/src/controllers) · [Services](apps/core/src/services)
- **[Expo app](apps/native/README.md)** · [Routes](apps/native/src/app) · [API client](apps/native/src/api)
- **[Shared code](apps/shared/package.json)** · [DTOs](apps/shared/src/dto) · [Prisma schema](apps/shared/src/prisma/schema.prisma) · [UI controls](docs/agents/shared-components.md)

## Development

### Prerequisites

- Node.js 26 and pnpm 12.29.0 (`npm install --global pnpm@12.29.0`)
- Docker with Compose for PostgreSQL and integration tests
- Local Core needs [supported storage](SECURITY.md#storage) and FFmpeg, ffprobe and ExifTool on `PATH`

Examples use PowerShell from the repository root. In other shells, use `pnpm` and adapt the environment syntax.

### First run

Run `pnpm.cmd install --frozen-lockfile`. You can now [run checks and tests](#validation). Core tests start their own database.

To start the app, configure [PostgreSQL](compose.dev.yml) and Core in the same shell. Keep this instance private.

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

Migrate and seed a **fresh development database** once. To [test owner setup](apps/core/README.md#test-first-owner-setup), stop after the migration.

```powershell
pnpm.cmd --filter @repo/shared exec prisma migrate deploy
pnpm.cmd --filter @repo/shared db:seed:dev
pnpm.cmd dev
```

Open [Expo Web](http://localhost:8081), enter `http://localhost:3100` without `/api` and sign in as the [dev owner](apps/shared/src/prisma/seed.ts) with `t@t.com` and `123456`. If Expo changes port, update `CORS_ORIGINS` and restart Core.

### Next run

Restore the variables, reusing `JWT_SECRET` to preserve sessions and backup pairs. Run `pnpm.cmd db:up` and `pnpm.cmd dev`. Stop with Ctrl+C and `pnpm.cmd db:down` to keep the data.

**`pnpm.cmd reset` drops and reseeds the schema at `DATABASE_URL` without confirmation.** Use only on a disposable database.

## Validation

Core and Expo import shared TypeScript directly. Installation generates Prisma. After schema edits run `pnpm.cmd --filter @repo/shared db:generate`.

| Task                                                     | Command                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| Lint and type-check one package                          | `pnpm.cmd --filter @repo/native check` (also `@repo/core`, `@repo/shared`) |
| Run one test suite                                       | `pnpm.cmd --filter @repo/native test test/viewer.test.ts`                  |
| [Check the migration](apps/core/README.md#tests)         | `pnpm.cmd --filter @repo/core test test/setup.integration.test.ts`         |
| Check release tags and standalone Compose                | `node --test scripts/release.test.mjs`                                     |
| Check all packages and run Core and Expo tests           | `pnpm.cmd check` then `pnpm.cmd test` (Docker and OpenSSL)                 |
| [Benchmark device backup](apps/core/benchmark/README.md) | `pnpm.cmd benchmark:device-media`                                          |

Omit the test path to run all tests in that package.

## CI and releases

GitHub Actions runs two independent workflows on pull requests and pushes to `master`.

- **[CI](.github/workflows/ci.yml)** verifies dependency signatures, installs the locked versions, runs lint and type checks, then tests Core and the Expo app. Pull requests also get a dependency review.
- **[Production image](.github/workflows/image.yml)** checks release tags and Compose generation, builds Core and Expo Web into one Linux AMD64 Docker image, then runs the [smoke test](#production-image-smoke-test).

Run **CI** manually for a full dependency audit. Run **Production image** manually on `master` to scan for vulnerabilities and secrets and save the tested image and its software inventory without publishing.

### Production image smoke test

The [smoke test](scripts/smoke-image.mjs) runs the app on a random local port with its own PostgreSQL database and storage. It ignores your `.env` and removes the test containers and volumes afterward.

| Scenario            | What the test verifies                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------- |
| Fresh install       | Migrations finish, web assets load and media tools work.                                      |
| Owner setup         | The first owner can register, sign in, upload and download a file, and get a photo thumbnail. |
| PostgreSQL outage   | HTTP and Docker health recover without restarting Core.                                       |
| Restore and restart | Permissions, notes, albums, backup receipts and originals survive a full restore.             |
| Interrupted backup  | A phone upload resumes from the bytes saved before the restore.                               |
| Wrong storage owner | Core refuses to start and explains how to fix permissions.                                    |

Run it locally with Node.js and Docker Compose.

```powershell
docker build -f apps/core/Dockerfile -t stowfinch:smoke .
node scripts/smoke-image.mjs stowfinch:smoke
```

### Publishing a release

**Check that CI passed on the exact commit first.** Pushing a `v*` tag triggers only the image workflow. It does not wait for CI.

1. Push a new tag like `v0.1.0` for a release or `v0.1.0-rc.1` for a pre-release. Treat published tags as permanent.
2. GitHub builds, tests and scans the image, then signs a build record for the image archive and software inventory.
3. GitHub publishes the tested image to `ghcr.io/<owner>/stowfinch:<tag>`, pulls it back and verifies its ID. It creates a GitHub release with generated notes, `compose.yml` pinned to the image digest, `env.example` and the software inventory (`stowfinch.cdx.json`).

Docker tags use `_` in place of `+` in version metadata. For the first release, [check package access](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) so users can pull the image.

## Production

Published images target **Linux AMD64** (x86-64). Use a dedicated domain for the website (`/`) and API (`/api`). Run one app container per database and storage set because jobs coordinate in memory.

Download `compose.yml` and `env.example` from the same [GitHub release](https://github.com/esavaner/SpaceSilo/releases) into an empty directory. To build from source, use [compose.yml](compose.yml) and [.env.example](.env.example) in the checkout.

### Configure and start

In a clean shell, copy the example to a private `.env`.

- Set `DATABASE_URL` to a dedicated database and role on a private PostgreSQL server reachable from Docker.
- Generate `JWT_SECRET` with `openssl rand -base64 48`. Leave `CORS_ORIGINS` empty.
- Create [three persistent directories](SECURITY.md#storage) and enter their absolute host paths. Give the app user read/write access. Set `STOWFINCH_UID` and `STOWFINCH_GID` if the non-root owner differs from `1000:1000`.

| Installation    | Start command                                                        |
| --------------- | -------------------------------------------------------------------- |
| Release         | `docker compose pull app` then `docker compose up --no-build --wait` |
| Source checkout | `docker compose up --build --wait`                                   |

Core runs migrations at startup. Docker checks PostgreSQL and storage through [`GET /api/health`](apps/core/src/controllers/health.controller.ts). A healthy server can still be waiting for its first owner. For failures, run `docker compose logs app`.

### First sign-in

**Create the owner before exposing the server.** The first person to finish setup claims it.

1. Open <http://127.0.0.1:8310> on the host. For a remote server, run `ssh -L 8310:127.0.0.1:8310 user@server` locally and open the same URL through the tunnel.
2. Finish setup, then [configure HTTPS and verify uploads](SECURITY.md#https-proxy). Enter the public domain without `/api` on phones and TVs. The bundled website uses its own origin.

### Server backups

Before upgrading, check the release notes for migrations and make a [full recovery copy](docs/instance-recovery.md). Stop writes and capture PostgreSQL, all three directories, the app image and private configuration together.

[Server snapshots](apps/core/README.md#server-backups) cover selected files, Gallery originals, sidecars and active notes. Accounts, permissions and albums live in PostgreSQL.
