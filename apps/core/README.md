# Core API

After [local setup](../../README.md#development), run `pnpm.cmd --filter @repo/core dev` from the root for Core alone. Use `debug` for the Node inspector. [Rolldown](rolldown.config.js) compiles shared imports with Core. Keep JSX and platform dependencies out of `common` and `server`.

## Tests

`pnpm.cmd --filter @repo/core test test/setup.integration.test.ts` checks first-run behavior and compares the migrated database with the Prisma schema. Substitute another [suite](test) or omit the path to run all Core tests.

The [fixture](test/core-fixture.ts) starts disposable PostgreSQL in Docker and uses temporary storage. The [two-server suite](test/backups.integration.test.ts) also needs OpenSSL on `PATH` or from Git for Windows.

## Test first-owner setup

Use a fresh migrated **unseeded** database, separate data directories and a free port 3100. Serve the exported site from Core.

```powershell
pnpm.cmd --filter @repo/native export:web
$env:WEB_DIST_PATH = (Resolve-Path 'apps/native/dist').Path
pnpm.cmd --filter @repo/core dev
```

[Open Core](http://localhost:3100). Expect `/setup` until the owner exists. Run `Remove-Item Env:WEB_DIST_PATH` before restarting Core with Expo Web.

## Upload recovery

- **HTTP 413** — Allow [20 MiB phone uploads](../shared/src/constants/device-media.ts) at the proxy. Fallback chunks need 4 MiB plus multipart headers. Core still enforces the whole-file limit.
- **Interrupted replacement** — Preserve `.stowfinch-replace-<session>-*` and `APPDATA_PATH/device-media-uploads`. Check free space, path conflicts and hard-link support in `STORAGE_PATH`. [Recovery](src/services/device-media-replacement.ts) runs at startup and hourly.
- **Failed cross-server move** — Stay connected to both servers. Retry from **Files → Add → Upload queue** before reloading. Check both copies and source Trash. [Staging](src/common/transfer-staging.ts) expires after 24 hours idle. [Source cleanup](src/services/file-transfer.service.ts) requires an unchanged source and a signed receipt within 24 hours of the snapshot.

## Gallery Trash expiry

Expiry is off by default. Only the owner can enable it in **Connections → server → Settings**. The period (1–3,650 days) covers all shelves and items already in Trash. Restoring cancels expiry. The [worker](src/services/gallery-purge.service.ts) checks at startup and hourly, counting 24-hour days from the latest move to Trash.

**Expiry can delete the last copy** of a server original and its companions. It leaves albums, phone originals, files and notes alone. Changed or missing files and unresolved phone cleanup protections defer deletion.

Leave `.stowfinch-purge-*` files in place. Core restores staged files after rollback and removes them after commit. If a name is occupied, preserve both copies and resolve the collision before retrying.

## Server backups

1. Use trusted HTTPS on both servers. The source must reach the [receiver](src/common/backup-peer.ts) without redirects. Forward `X-Backup-*`, allow 5 MiB requests to `/api/backups/peer` and keep clocks within five minutes. For a private CA, mount its PEM read-only and set `NODE_EXTRA_CA_CERTS` in the source container.
2. As admin on both servers, pair in **Backups** and test with **Run now**. [Schedules](src/services/backup-runner.service.ts) use the source time zone and run with the client closed.
3. Only dated directories in `STORAGE_PATH/_backups/<incoming record ID>` are complete. **Never edit snapshots in place.** They share hard links. Shortening [retention](src/common/backup-snapshot-store.ts) can permanently prune snapshots on the next successful run.

[Restore](src/common/backup-restore.ts) skips existing files and missing shelves. Notes merge by default. **Replace** overwrites matching notes, including trashed ones. Unlinking keeps snapshots but disables restore through that pair. For manual recovery, copy files elsewhere and verify SHA-256 against `manifest.ndjson`. To recover accounts, permissions, albums and phone backup receipts, follow the [full instance recovery guide](../../docs/instance-recovery.md).
