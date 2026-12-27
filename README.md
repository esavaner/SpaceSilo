# Stowfinch

Self-hosted files, photos and notes for phones, web and Android TV. Each account has a personal shelf. Create shared shelves to give others access.

[Run locally](#development) · [Run checks](#validation) · [Deploy](#production) · [Contribute](AGENTS.md)

| Working on  | Start here                                                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API         | [Core guide](apps/core/README.md) · [NestJS controllers](apps/core/src/controllers) · [Services](apps/core/src/services)                                                    |
| App         | [Expo guide](apps/native/README.md) · [Routes](apps/native/src/app) · [API client](apps/native/src/api)                                                                     |
| Shared code | [Exports](apps/shared/package.json) · [DTOs](apps/shared/src/dto) · [Prisma schema](apps/shared/src/prisma/schema.prisma) · [UI controls](docs/agents/shared-components.md) |

## Development

### Prerequisites

- Node.js 26 and pnpm 12.29.0 (`npm install --global pnpm@12.29.0`)
- Docker with Compose for PostgreSQL and integration tests
- Local Core needs [supported storage](SECURITY.md#storage) and FFmpeg, ffprobe and ExifTool on `PATH`

Run from the repository root in PowerShell. Other shells use `pnpm` and their own environment syntax.

### First run

Run `pnpm.cmd install --frozen-lockfile`. For [checks and tests](#validation), you can stop here. Core tests start their own database.

To run the app, start [PostgreSQL](compose.dev.yml) and configure the same shell. Keep the instance private. Reuse the generated `JWT_SECRET` across restarts to preserve sessions and backup pairs.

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

Restore the shell variables, then run `pnpm.cmd db:up` and `pnpm.cmd dev`. Stop with Ctrl+C and `pnpm.cmd db:down` to keep the data.

**`pnpm.cmd reset` drops and reseeds the schema at `DATABASE_URL` without confirmation.** Use only on a disposable database.

## Validation

Core and Expo import shared TypeScript directly. Installation generates Prisma. After schema edits run `pnpm.cmd --filter @repo/shared db:generate`.

| Task                                                     | Command                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| Lint and type-check one package                          | `pnpm.cmd --filter @repo/native check` (also `@repo/core`, `@repo/shared`) |
| Run one test suite                                       | `pnpm.cmd --filter @repo/native test test/viewer.test.ts`                  |
| [Check the migration](apps/core/README.md#tests)         | `pnpm.cmd --filter @repo/core test test/setup.integration.test.ts`         |
| Check all packages and run all tests                     | `pnpm.cmd check` then `pnpm.cmd test` (Docker and OpenSSL)                 |
| [Benchmark device backup](apps/core/benchmark/README.md) | `pnpm.cmd benchmark:device-media`                                          |

Omit the test path to run all tests in that package.

### Production image smoke test

Run the [same test as CI](.github/workflows/image.yml) from the repository root with Node.js and Docker Compose.

```powershell
docker build -f apps/core/Dockerfile -t stowfinch:smoke .
node scripts/smoke-image.mjs stowfinch:smoke
```

The [smoke test](scripts/smoke-image.mjs) uses a unique Compose project, disposable PostgreSQL, temporary Linux volumes and a random loopback port. It ignores your `.env`. It checks migrations, the Expo export, owner setup, sign-in, uploads, thumbnail generation and media tools.

The test then restores a database dump and all three data directories into fresh volumes. It checks access, albums, notes, phone backup receipts and original checksums, resumes an interrupted upload and repeats the checks after restart. It also checks startup with the wrong mount owner. Cleanup removes the project and volumes even after a failed check.

Pull requests and pushes to `master` build and test the image. Scheduled and manual runs also scan it. A manual run archives and attests the same tested image for release.

## Production

[Compose](compose.yml) serves the website at `/` and the API at `/api` on one dedicated domain. Run one app container per database and storage set. Jobs coordinate in memory.

1. In a clean shell, copy [.env.example](.env.example) to a private `.env`. Set `DATABASE_URL` for a dedicated database and role on a private PostgreSQL server reachable from Docker. Generate `JWT_SECRET` with `openssl rand -base64 48`. Leave `CORS_ORIGINS` empty.
2. Create [three persistent directories](SECURITY.md#storage) and set their absolute host paths in `.env`. Give the app account read/write access to all three. The image defaults to UID and GID 1000. To use another non-root owner, set `STOWFINCH_UID` and `STOWFINCH_GID` to its numeric IDs.
3. Run `docker compose up --build -d`. Core migrates the database and checks storage on startup. Check `docker compose logs app` for failures.
4. **Create the owner before exposing the server.** The first person to finish setup claims it. Open <http://127.0.0.1:8310> on the host. For a remote server, run `ssh -L 8310:127.0.0.1:8310 user@server` locally and open the same URL through the tunnel.
5. [Configure HTTPS and verify uploads](SECURITY.md#https-proxy). Enter the public domain without `/api` on phones and TVs. The bundled website uses its own origin.

### Server backups

For **[full instance recovery](docs/instance-recovery.md)**, stop writes and capture PostgreSQL, all three directories, the app image and private configuration together. [Server snapshots](apps/core/README.md#server-backups) cover selected files, Gallery originals, sidecars and active notes. Accounts, permissions and albums live in PostgreSQL.
