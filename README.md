# SpaceSilo

[![CI](https://github.com/esavaner/SpaceSilo/actions/workflows/ci.yml/badge.svg)](https://github.com/esavaner/SpaceSilo/actions/workflows/ci.yml)

SpaceSilo is a self-hosted storage system with:

- `apps/core`: NestJS backend API
- `apps/native`: Expo app used for web, mobile, and TV clients
- `apps/shared`: shared Prisma client, DTOs, and cross-app constants
- `apps/docs`: future public documentation site (parked, not part of the workspace yet)

The production shape is:

- one application container serving the exported native web app and `/api`
- an external PostgreSQL database supplied by the user through `DATABASE_URL`

## Prerequisites

- Node.js 26
- pnpm 12.29.0 (`npm install --global pnpm@12.29.0`; Node.js 26 does not bundle Corepack)
- FFmpeg, ffprobe and ExifTool on `PATH` for local media processing
- Docker and Docker Compose for the provided dev/prod container flows
- PostgreSQL for production

On Windows PowerShell in this repo, prefer `pnpm.cmd` over `pnpm`.

## Install Dependencies

Run from the repository root:

```powershell
pnpm.cmd install
```

### Clean install

Stop the dev servers first. Run `pnpm.cmd clean` to remove workspace dependencies, builds and local caches, including Expo and Android build artifacts. Use `pnpm.cmd clean:all` to also delete `pnpm-lock.yaml`. Then run `pnpm.cmd install`.

To clear Metro's shared cache, start the web app with `pnpm.cmd --filter @repo/native dev --clear`.

## Development

Development uses the local Docker database from [compose.dev.yml](compose.dev.yml) and runs the apps directly from source.

Both apps import TypeScript directly from `@repo/shared`. Save a shared file to refresh the affected Expo modules or restart core in watch mode. No separate shared build or watcher is needed.

A fresh install generates the Prisma client locally. Run `pnpm.cmd --filter @repo/shared db:generate` after pulling or editing schema changes, or if the generated client is missing. An up-to-date install can skip the generation step.

### 1. Start the development database

```powershell
pnpm.cmd db:up
```

PostgreSQL listens on `localhost:5432` and is accessible only from the development machine.

### 2. Set development environment variables

In PowerShell:

```powershell
$env:DATABASE_URL='postgresql://postgres:pass123@localhost:5432/db?schema=public'
$env:FILES_PATH='C:\path\to\spacesilo\files'
$env:STORAGE_PATH='C:\path\to\spacesilo\storage'
$env:APPDATA_PATH='C:\path\to\spacesilo\appdata'
$env:JWT_SECRET='local-dev-jwt-secret-change-me-32-chars-min'
$env:CORS_ORIGINS='http://localhost:8081'
```

These paths are used by the backend for uploaded files, derived storage, previews, and thumbnails. `JWT_SECRET` signs access/refresh tokens and must be at least 32 characters.

### 3. Initialize the database

`pnpm.cmd reset` drops and recreates the schema at `DATABASE_URL` and seeds the development user. **Use it only with a disposable development database.**

```powershell
pnpm.cmd reset
```

### 4. Start the backend

```powershell
pnpm.cmd --filter @repo/core dev
```

The backend listens on `http://localhost:3100` and the API is available under `http://localhost:3100/api`.

#### Optional fresh-install check

To test owner setup with the bundled web app, stop your local dev server and point `DATABASE_URL` at a disposable database. The following commands reset its schema without seeding a user.

```powershell
pnpm.cmd --filter @repo/native export:web
$env:WEB_DIST_PATH='C:\path\to\SpaceSilo\apps\native\dist'
pnpm.cmd --filter @repo/shared db:reset:dev
pnpm.cmd --filter @repo/core dev
```

Open `http://localhost:3100`. The first visit redirects to owner setup.

### 5. Start the native app in web mode

In a second terminal:

```powershell
pnpm.cmd --filter @repo/native dev
```

Expo Web usually serves on `http://localhost:8081`.

For full photo-library access on Android, [build and install the local Expo development client](apps/native/README.md#native-photo-library-testing).

Enter the server's base URL without `/api`. Bare hosts such as `192.168.1.100` default to HTTP. Specify `https://` explicitly when using TLS.

### 6. Stop the development database

```powershell
pnpm.cmd db:down
```

## Production

Production uses [compose.yml](compose.yml), which starts:

- `app`: one NestJS container serving both the web export and `/api`

Production does not start PostgreSQL for you. You must provide a working `DATABASE_URL` to an external or separately managed PostgreSQL instance.

Run one application instance per database and storage set. Upload locks, scan progress and background work are coordinated in that process.

### 1. Create a production env file

Create `.env` in the repo root based on [.env.example](.env.example):

```env
DATABASE_URL=postgresql://postgres:pass123@db.example.com:5432/spacesilo?schema=public
FILES_PATH=/absolute/path/to/files
STORAGE_PATH=/absolute/path/to/storage
APPDATA_PATH=/absolute/path/to/appdata
JWT_SECRET=<random string, at least 32 characters>
WEB_PORT=80
```

`DATABASE_URL`, `FILES_PATH`, `STORAGE_PATH`, `APPDATA_PATH`, and `JWT_SECRET` are required. Generate `JWT_SECRET` with something like `openssl rand -base64 48`; the backend refuses to start if it is missing or shorter than 32 characters. Changing it invalidates all existing sessions.

Keep a new installation private until the first visitor has completed owner setup. The tokenless first-visitor flow is intentionally protected by same-origin browser checks, not by a secret installer token.

### 2. Prepare persistent data folders

The production compose file uses the three path variables from `.env` as host bind-mount sources.

- `FILES_PATH`: host folder mounted into the container at `/data/files`
- `STORAGE_PATH`: Gallery originals, sidecars and incoming backups mounted at `/data/storage`
- `APPDATA_PATH`: previews, thumbnails and staging mounted at `/data/appdata`

Core owns device-media staging under `APPDATA_PATH/device-media-uploads`. It removes expired unfinished uploads and orphaned staging directories at startup and hourly. Committed media and backup receipts are not removed by this cleanup.

Replacing a phone backup requires hard links within the Gallery storage directory. Core keeps the previous files beside the originals under `.spacesilo-replace-<session>-old-*` until the replacement commits. On startup and hourly, it restores interrupted replacements or finishes committed cleanup. If the logs report an unresolved replacement, keep the hidden files and staging directory intact. Check free space and any conflicting file at the original path before retrying recovery by restarting core.

The backend reads the in-container `/data/...` paths, not the original host path strings directly. On Windows, set these to absolute Windows paths like `C:\data\spacesilo\files`; on Linux, use absolute POSIX paths like `/srv/spacesilo/files`.

#### Files isolation

Use the Linux container with a case-sensitive local filesystem, mounted procfs and support for `renameat2(RENAME_NOREPLACE)`. Direct Windows development requires local NTFS. Core uses Koffi's prebuilt binaries for native file operations. Other hosts should run core in the Linux container.

Keep `FILES_PATH` and its ancestors under administrator control. Give only core access to the private `_uploads` staging area and `_trash`. Use a separate directory for each group on the same filesystem. Do not mount other trees under these directories, move live objects between groups outside core, change reparse data in place or give untrusted users host access. Stop core before reorganizing the storage layout. Network shares and filesystems that emulate handles or link counts are unsupported.

Files holds each directory during traversal. Linux uses no-follow descriptors and rejects changes of mount ID, including bind mounts. Windows denies delete sharing and rejects reparse points, including junctions. Files skips symbolic links, multiply linked files and special entries in listings, search and same-group folder copies. Direct access and ZIP selections containing those entries fail. Purging a folder can unlink a link without visiting its target. Concurrent edits can cause a request to fail or a listing to change. A download reads the opened file and does not snapshot its contents.

#### Transfers between servers

Keep the signed-in client open. It relays one 2 MiB chunk at a time between the two connections. Each server must be reachable from the client. No backup pair or network route between the servers is needed. A browser must be allowed to contact both APIs. Use HTTPS on untrusted networks.

The client keeps the queue, file manifests and retry information in memory for this session. Open **Files → Options → Upload queue** to check progress, cancel work or retry after reconnecting. Closing the app, reloading the page or clearing results loses that retry information. Check both locations and the source Trash before starting a new transfer.

If a name is taken, choose **Keep both** to number the incoming item, **Skip** to leave that item in place, or **Cancel remaining** to stop the rest of the batch. These choices also apply to local items in a mixed selection. The destination checks the name again when publishing. Existing files and folders are never replaced.

Core stages each incoming item under `FILES_PATH/_uploads/transfer-<id>`. It checks the destination's per-file limit and verifies the entire staged tree against a SHA-256 manifest before publishing it with an exclusive rename. A move requires a receipt signed by the destination key the client provided at the start. The source checks the original content and file identities again before moving it to Trash. A cleanup retry verifies the published copy again. A failed cleanup can leave both copies in place.

Core removes private transfer data after 24 hours of inactivity, checking at startup and hourly. The move authorization lasts 24 hours from the source snapshot. Expiration leaves published files and originals in place.

### 3. Build and start the production stack

```powershell
docker compose up --build -d
```

The stack will:

- build the backend and Expo web export into one image from [apps/core/Dockerfile](apps/core/Dockerfile)
- expose the web UI on `http://<server-ip>:<WEB_PORT>`
- serve API requests on the same origin at `/api`

The backend applies the Prisma migration before starting the compiled API. If it fails, the API does not start. The production image never runs the development seed.

Before MVP, database changes may require recreating existing databases. Persistent upgrade compatibility is not guaranteed.

Env files are excluded from Docker build contexts. Supply runtime secrets through the compose environment, not the image. Image builds need no `DATABASE_URL`: Prisma client generation does not connect to a database, and the backend container reads `DATABASE_URL` from the compose environment at startup.

### 4. Connect clients

- Browser users open `http://<server-ip>` or `http://<server-ip>:<WEB_PORT>`
- Mobile users enter that same base URL in the app

The native client stores the server root and automatically sends API requests to `/api`.

An external reverse proxy may forward the entire hostname at `/` to the mapped `WEB_PORT`, optionally terminating TLS. Preserve the original `Host` header. Do not add a separate `/api` proxy rule or bake a public URL into the web image.

### 5. Stop the production stack

```powershell
docker compose down
```

## Validation Commands

Run these checks from the repository root. The core test command compiles core and its shared imports, then uses Docker for disposable databases. The production Docker build also exports the Expo website.

```powershell
pnpm.cmd check
pnpm.cmd --filter @repo/core test
pnpm.cmd --filter @repo/native test
```

Run `pnpm.cmd benchmark:device-media` for the [opt-in local device backup benchmark](apps/core/benchmark/README.md). It reads a separate fixture directory and runs with disposable storage and PostgreSQL.
