# SpaceSilo

SpaceSilo is a self-hosted cloud for files, photos and notes. The [NestJS API](apps/core/README.md) and [Expo app](apps/native/README.md) for phones, web and Android TV import [shared TypeScript](apps/shared/package.json) directly.

## Prerequisites

- Node.js 26 and pnpm 12.29.0 (`npm install --global pnpm@12.29.0`)
- Docker with Compose for PostgreSQL and integration tests
- FFmpeg, ffprobe and ExifTool on `PATH` for local media processing
- [Supported local storage](#files-isolation) when running the API outside Docker

Run from the root in PowerShell. On macOS and Linux use `pnpm` and your shell's environment syntax. See [contribution rules](AGENTS.md) and [security checks](SECURITY.md).

## Development

Install dependencies, start [PostgreSQL 16](compose.dev.yml) and configure the current shell.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:up

$data = Join-Path $HOME 'SpaceSilo-dev'
$env:DATABASE_URL = 'postgresql://postgres:pass123@127.0.0.1:5432/db?schema=public'
$env:FILES_PATH = Join-Path $data 'files'
$env:STORAGE_PATH = Join-Path $data 'storage'
$env:APPDATA_PATH = Join-Path $data 'appdata'
$env:JWT_SECRET = node -p "require('node:crypto').randomBytes(48).toString('base64')"
$env:CORS_ORIGINS = 'http://localhost:8081'
```

**Fresh database only** — `db:up` waits for PostgreSQL. Migrate and seed once. Skip the seed to [test first-owner setup](apps/core/README.md#test-first-owner-setup).

```powershell
pnpm.cmd --filter @repo/shared exec prisma migrate deploy
pnpm.cmd --filter @repo/shared db:seed:dev
```

Run **`pnpm.cmd dev`** in the same shell to start Core and Expo Web. Open [localhost:8081](http://localhost:8081), enter `http://localhost:3100` without `/api` and sign in as the [seeded owner](apps/shared/src/prisma/seed.ts) with `t@t.com` and `123456`. Keep this instance private.

- `pnpm.cmd db:down` keeps the data. To restart, restore the variables, run `pnpm.cmd db:up` then `pnpm.cmd dev`. Reuse `JWT_SECRET` to [preserve sessions and backup pairs](SECURITY.md#if-a-credential-is-exposed).
- If Expo's origin changes, update `CORS_ORIGINS` and restart the API. See [phone and TV builds](apps/native/README.md).
- Installation generates Prisma. After schema edits run `pnpm.cmd --filter @repo/shared db:generate`. **`pnpm.cmd reset` drops and reseeds the schema at `DATABASE_URL` without confirmation.** Use only on a disposable database.

## Validation

| Task                                                      | Command                                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------------ |
| Lint and type-check one package                           | `pnpm.cmd --filter @repo/native check` (or `@repo/core`, `@repo/shared`) |
| Lint and type-check all packages                          | `pnpm.cmd check`                                                         |
| Run all tests, including the migration check              | `pnpm.cmd test`                                                          |
| [Core tests](apps/core/README.md) with Docker and OpenSSL | `pnpm.cmd --filter @repo/core test`                                      |
| Client tests                                              | `pnpm.cmd --filter @repo/native test`                                    |
| [Device backup benchmark](apps/core/benchmark/README.md)  | `pnpm.cmd benchmark:device-media`                                        |

## Production

1. In a clean shell, copy [.env.example](.env.example) to `.env`. Point `DATABASE_URL` at external PostgreSQL reachable from Docker. Generate a unique `JWT_SECRET` (32+ characters) with `openssl rand -base64 48`.
2. Create separate persistent directories and set their absolute host paths. Grant read/write access to the [Compose](compose.yml) account (`SPACESILO_UID` and `SPACESILO_GID`, both default to 1000).

   | Variable       | Container path  | Contents                         |
   | -------------- | --------------- | -------------------------------- |
   | `FILES_PATH`   | `/data/files`   | Group files, uploads and Trash   |
   | `STORAGE_PATH` | `/data/storage` | Originals, sidecars and backups  |
   | `APPDATA_PATH` | `/data/appdata` | Previews, thumbnails and staging |

3. Run `docker compose up --build -d` to apply migrations and serve the site and `/api`. Use one container per database and storage set because Core coordinates jobs in memory.
4. **Keep the server private until you create the owner** at `http://<host>:<WEB_PORT>` (default port 80). The first visitor can claim it. Check [proxy and access settings](SECURITY.md#before-deployment) before exposing it.

### Files isolation

Use local NTFS for Windows development or case-sensitive Linux storage with procfs and `renameat2(RENAME_NOREPLACE)`. On other hosts use the Linux container. Network shares are unsupported.

Keep `FILES_PATH` and its ancestors under administrator control. Reserve `_uploads` and `_trash` for Core. Keep groups separate on one filesystem without [nested mounts, reparse points, links or special files](apps/core/src/common/file-scope.ts). Stop Core before reorganizing storage. See [upload recovery](apps/core/README.md#upload-recovery).

### Server backups

[Server snapshots](apps/core/README.md#server-backups) cover selected group files, Gallery originals and sidecars, and active notes. **For full recovery**, stop writes and back up PostgreSQL, all three directories and configuration together. Accounts, permissions and albums live in the database.
