# @repo/core

See [setup and deployment](../../README.md). Run commands from the repository root.

- `pnpm.cmd --filter @repo/core dev` builds once and starts Rolldown and Node watchers. Use `debug` for the Node inspector. Stop both with Ctrl+C in the parent terminal.
- `pnpm.cmd --filter @repo/core test` rebuilds core, including shared imports. Append a path such as `test/setup.integration.test.ts` to run one suite. The [fixture](test/core-fixture.ts) loads compiled modules with Nest decorator metadata and uses Docker, real migrations and temporary storage.
- [Rolldown](rolldown.config.js) compiles shared source with core. Keep JSX and platform-specific dependencies out of `@repo/shared/common` and `@repo/shared/server`.

## Test first-owner setup

Use the [development environment](../../README.md#development) with a **fresh, empty database and separate data directories**. Skip the seed. Stop your own dev server first.

```powershell
pnpm.cmd --filter @repo/shared exec prisma migrate deploy
pnpm.cmd --filter @repo/native export:web
$env:WEB_DIST_PATH = (Resolve-Path 'apps/native/dist').Path
pnpm.cmd --filter @repo/core dev
```

Open [the bundled site](http://localhost:3100). Expect a redirect to `/setup` until the owner is created. Clear `WEB_DIST_PATH` when returning to Expo Web.

## Upload recovery

- Allow request bodies up to 20 MiB at the reverse proxy for direct phone photo uploads. After an HTTP 413 response the phone retries in 4 MiB chunks, which also need room for multipart headers. The server still enforces the configured limit on the complete upload.
- Core checks for expired uploads and interrupted phone media replacements at startup and hourly. Replacements need hard links within `STORAGE_PATH`. If recovery fails, preserve the `.spacesilo-replace-<session>-*` files and `APPDATA_PATH/device-media-uploads`. Check free space and conflicting paths before retrying.
- Cross-server transfers stage under `FILES_PATH/_uploads/transfer-<id>`. Core verifies the full manifest before publishing without overwrite. Moves require a signed receipt and an unchanged source before Trash. Cleanup retries verify the published copy again. Staging expires after 24 hours idle. Move authorization lasts 24 hours from the source snapshot.

## Server backups

See [setup and restore](../../README.md#server-backups). The admin client relays the public halves of two per-pair X25519 keys. Each server encrypts its private key with AES-GCM using a wrapping key derived from its own validated `JWT_SECRET`. Both sides derive an HMAC key for this pair. Signed requests bind the settings, operation, payload digest, timestamp and nonce. The receiver records single-use nonces in PostgreSQL. Signed receipts bind the response to the request. The source checks the HTTPS certificate and refuses redirects.

The scheduler checks for work every 30 seconds. A request can take up to two minutes and a run up to 24 hours. An abandoned run is marked interrupted on startup. Retry manually or let the next scheduled run resume partial files. Failures appear on the source under Backups and in admin activity.

The receiver stages under `STORAGE_PATH/_backups/<incoming record ID>`. Only dated directories are published snapshots. A successful commit removes temporary parts and prunes expired snapshots. Treat `.pending` and `.parts` as private, incomplete data. Never modify linked files in place. To recover data after losing the source, copy ordinary files out of a dated directory to separate storage and verify their SHA-256 values against `manifest.ndjson`. A new pair cannot access an old pair's directory.
