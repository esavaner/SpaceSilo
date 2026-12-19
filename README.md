# SpaceSilo

[![CI](https://github.com/esavaner/SpaceSilo/actions/workflows/ci.yml/badge.svg)](https://github.com/esavaner/SpaceSilo/actions/workflows/ci.yml)

SpaceSilo is a self-hosted personal cloud for files, photos and notes across servers you control.
The [NestJS API](apps/core/README.md) and [Expo app](apps/native/README.md) for phones, web and Android TV import [shared TypeScript](apps/shared/package.json) directly.

## Prerequisites

- Node.js 26 and pnpm 12.29.0 (`npm install --global pnpm@12.29.0`)
- Docker with Compose for PostgreSQL, integration tests and deployment
- FFmpeg, ffprobe and ExifTool on `PATH` for local media processing

Run commands from the repository root. Examples use PowerShell. On macOS and Linux use `pnpm` and your shell's environment syntax. Check [filesystem requirements](#files-isolation) before running core directly. See the [security guide](SECURITY.md) before running outside contributions, changing dependencies or deploying.

## Development

Install dependencies and start [PostgreSQL 16](compose.dev.yml) on `127.0.0.1:5432`. Keep the seeded instance private.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:up
```

Set these variables in the terminal that runs Prisma and core. Generating a new secret signs clients out.

```powershell
$data = Join-Path $HOME 'SpaceSilo-dev'
$env:DATABASE_URL = 'postgresql://postgres:pass123@127.0.0.1:5432/db?schema=public'
$env:FILES_PATH = Join-Path $data 'files'
$env:STORAGE_PATH = Join-Path $data 'storage'
$env:APPDATA_PATH = Join-Path $data 'appdata'
$env:JWT_SECRET = node -p "require('node:crypto').randomBytes(48).toString('base64')"
$env:CORS_ORIGINS = 'http://localhost:8081'
```

When PostgreSQL is ready, run these commands only for a **new development database**.

```powershell
pnpm.cmd --filter @repo/shared exec prisma migrate deploy
pnpm.cmd --filter @repo/shared db:seed:dev
```

Start core with `pnpm.cmd --filter @repo/core dev`. In a second terminal run `pnpm.cmd --filter @repo/native dev`.

Open [Expo Web](http://localhost:8081) and enter `http://localhost:3100` without `/api`. Sign in as the [seeded owner](apps/shared/src/prisma/seed.ts) with `t@t.com` and `123456`. If Expo uses another origin, update `CORS_ORIGINS` and restart core. For [phone builds](apps/native/README.md#native-photo-library-testing), use the computer's LAN address.

- Stop PostgreSQL with `pnpm.cmd db:down`. The volume persists. Skip initialization on subsequent starts.
- Installation generates Prisma. After a schema change run `pnpm.cmd --filter @repo/shared db:generate`. Before MVP, database changes may require recreation.
- **`pnpm.cmd reset` asks before dropping the schema at `DATABASE_URL` and reseeding it.** Use only on a disposable database. The seed command refuses configured instances or databases with users or groups.

## Validation

```powershell
pnpm.cmd check
pnpm.cmd audit:deps
pnpm.cmd --filter @repo/core test
pnpm.cmd --filter @repo/native test
```

Each package also has a `check` script for lint and types. Core tests build the API and use disposable PostgreSQL and temporary storage. The two-server backup test generates a temporary certificate with OpenSSL on `PATH` or from Git for Windows. See the [phone backup benchmark](apps/core/benchmark/README.md) for local performance checks.

## Production

Run one [application container](apps/core/Dockerfile) per database and storage set because core coordinates work in memory. [Compose](compose.yml) starts the container, which applies migrations without seeding, then serves the web app and `/api` together.

1. In a shell without development overrides, copy [.env.example](.env.example) to `.env`. Set `DATABASE_URL` to an external PostgreSQL instance reachable from the container.
2. Generate a unique `JWT_SECRET` of at least 32 characters with `openssl rand -base64 48`. Keep it safe. Changing it invalidates existing sessions and previously copied guest URLs and requires re-pairing backup servers.
3. Create separate persistent directories and set their absolute host paths in `.env`. Give the app account read and write access to all three. Compose defaults to UID and GID 1000. Set `SPACESILO_UID` and `SPACESILO_GID` to match the host account on Linux or a NAS. Keep it unprivileged. Compose fails if any bind source is missing.

   | Variable       | Container path  | Contents                                         |
   | -------------- | --------------- | ------------------------------------------------ |
   | `FILES_PATH`   | `/data/files`   | Group files, private uploads and Trash           |
   | `STORAGE_PATH` | `/data/storage` | Gallery originals, sidecars and incoming backups |
   | `APPDATA_PATH` | `/data/appdata` | Previews, thumbnails and staging                 |

4. Run `docker compose up --build -d`. **Keep the server private until you create the first owner** at `http://<host>:<WEB_PORT>` (default port 80). The first visitor can claim the server.
5. Connect clients to the same base URL. For TLS, proxy the whole site at `/` and preserve `Host`. Specify `https://` explicitly. For cross-origin web clients, list allowed origins in `CORS_ORIGINS`, separated by commas.

`docker compose down` allows 60 seconds for shutdown hooks. A crash or forced stop can interrupt work. See [upload recovery](apps/core/README.md#upload-recovery).

### Files isolation

Use a case-sensitive local Linux filesystem with procfs and `renameat2(RENAME_NOREPLACE)`, or local NTFS for direct Windows development. On other hosts run core in the Linux container. Network shares are unsupported.

Keep `FILES_PATH` and its ancestors under administrator control. Give only core access to `_uploads` and `_trash`. Keep group directories separate on one filesystem, without nested mounts. Stop core before reorganizing storage. Never move live entries between groups or change reparse data outside core.

Core rejects nested mounts, reparse points, symbolic links, multiply linked files and special entries. Listings, search and same-group folder copies skip them. Direct access, ZIP selections and cross-group transfers reject affected entries or trees.

### Transfers between servers

The signed-in client must reach both servers and stay open. Retry through **Files → Add (+) → Upload queue** before reloading. A failed move can leave both copies. Check the destination, source and source Trash before starting over.

### Server backups

1. Use trusted HTTPS URLs for both servers. The source container must reach the destination at the same URL the admin uses. The supplied Compose file serves HTTP behind your TLS proxy. Preserve the `X-Backup-*` headers, allow at least 5 MiB per request to `/api/backups/peer`, and keep both clocks synchronized within five minutes. For a private CA, mount its PEM certificate read-only and set `NODE_EXTRA_CA_CERTS` to its path inside the source container. Never disable certificate validation.
2. Give only core access to the receiver's `STORAGE_PATH/_backups`. Use a filesystem that supports hard links. The receiver writes ordinary files, including unencrypted originals and JSON notes. Protect this storage as carefully as the source. Never edit a snapshot in place because several snapshots can share the same file.
3. Sign in as an **admin** on both servers. In **Backups**, create a pair, choose the content from all groups and set the cron schedule in the source server's time zone. If setup or an edit is interrupted, reconnect and retry pairing or review the pending change.
4. Choose **Run now** to test the pair. Once accepted, jobs run directly between servers over HTTPS. You can close the app. No SSH account, rsync installation or extra transfer port is needed. Pausing stops scheduled runs and still allows manual runs.

The receiver publishes a dated snapshot after verification. Subsequent runs reuse unchanged files through hard links and resume partial transfers of unchanged revisions. A modified file is sent in full. An item deleted on the source disappears from the next snapshot. **The newest snapshot is always kept.** By default, older snapshots are reduced to the newest in each of 7 daily, 4 weekly and 12 monthly UTC periods. Weeks start on Monday. A period set to zero contributes no older snapshots. Reducing retention can permanently remove older copies on the next successful run.

Open **Snapshots** on a linked pair to restore a file, folder or entire snapshot to the source. Restore skips existing files and missing groups. Notes merge by default. Explicit replacement overwrites matching notes, including those in Trash. An interruption can leave already verified items in place. Retry to fill in missing files. Unlinking keeps the receiver's completed snapshots available for browsing and disables automatic restore through that pair. Each new pair uses a separate directory.

For complete instance recovery, separately back up PostgreSQL, the data mounts and runtime configuration consistently while writes are stopped. Server snapshots cover selected group files, Gallery originals and sidecars, and active notes. They do not reconstruct accounts, permissions, albums or other database state.
