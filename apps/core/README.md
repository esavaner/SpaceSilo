# Core API

After [local setup](../../README.md#development), run `pnpm.cmd --filter @repo/core dev` from the root to start Core alone. Use `debug` for the Node inspector.

[Rolldown](rolldown.config.js) compiles shared imports with Core. Keep JSX and platform dependencies out of `common` and `server`.

## Tests

Run `pnpm.cmd --filter @repo/core test` for all [Core tests](test). Append `test/setup.integration.test.ts` to check first-run setup and compare the migrated database with the Prisma schema.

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

1. Use trusted HTTPS on both servers. The source must reach the [receiver](src/common/backup-peer.ts) without redirects. For a private CA, mount its PEM read-only and set `NODE_EXTRA_CA_CERTS` in the source container.
2. Forward `X-Backup-*` headers, allow 5 MiB requests to `/api/backups/peer` and keep server clocks within five minutes.
3. Sign in as an owner or admin on each server, pair in **Backups** and select **Run now**. [Schedules](src/services/backup-runner.service.ts) use the source time zone and run with the client closed.

**Never edit snapshots in place.** They share hard links. Only dated directories in `STORAGE_PATH/_backups/<incoming record ID>` are complete. Shortening [retention](src/common/backup-snapshot-store.ts) can permanently delete snapshots on the next successful run.

On the destination, owners and admins can delete a dated copy in **Backups → Snapshots**. Check the route and date before confirming. Even the newest or last copy can be deleted. The next run reuses the newest remaining healthy copy or transfers fresh data. The source and other snapshots keep their files.

**Unlink** keeps the snapshots. **Clear retained backup** permanently removes the unlinked destination record, all its copies and unfinished transfers, even when the source is offline. Confirm the backup ID and dates. A new pair between the same servers has a separate directory.

If [deletion](src/services/backup-storage.service.ts) stops, verify the destination storage mount and permissions. Choose **Retry cleanup** in **Snapshots** for one copy or on the retained card for the entire backup. The destination records the selection before removing files and excludes it from restores and new backups until cleanup finishes.

In **Connections → server → Overview → Storage usage**, choose **Scan storage** to measure Files and deleted files. For owners and admins, the same scan includes [local backups](src/services/backup-storage.service.ts). **Backups** counts metadata, damaged snapshots and copies kept after unlinking. Each hard-linked file counts once. Temporary transfers, copies on other servers and filesystem allocation overhead are excluded.

Opening or refreshing Overview loads Gallery and Notes totals for readable shelves and shows any cached Files and Backups measurements. The Notes total includes the bytes in titles and bodies. Trashed notes appear separately. Database overhead is excluded. Snapshot changes mark the last backup measurement as out of date. Choose **Rescan storage** to update Files and Backups.

**Snapshots** flags damaged copies. If only the totals are wrong, Core recalculates them from the manifest. A missing or uncertain source date allows browsing only. A damaged manifest or invalid identifier prevents browsing and restore. Core preserves flagged copies outside automatic retention and uses the newest healthy snapshot for incremental backups. If none qualifies, it requests fresh data.

New snapshots include the snapshot ID and manifest SHA-256 in `stats.json`. Core checks manifest structure and totals for older snapshots too. These checks cover metadata. Restore verifies the selected file contents before publishing them.

### Test with two local servers

Run two Core processes with different migrated databases, `JWT_SECRET` values and sets of three storage directories. Use the same `CORS_ORIGINS` for Expo Web. Keep the primary HTTP port at 3100 and set `DEV_HTTP_PORT=3101` on the second process. After a rebuild, restart any process running without watch mode so both servers use the same API.

Set `DEV_HTTPS_PORT=3443` on the first process and `DEV_HTTPS_PORT=3444` on the second. Point both `DEV_HTTPS_DIR` values at a private directory containing `cert.pem` and `key.pem` for a self-signed development certificate valid for `127.0.0.1`. Each process trusts this certificate locally. The extra listeners bind to loopback and production ignores these settings.

In Expo Web, add `https://127.0.0.1:3443` and `https://127.0.0.1:3444` as connections. The browser also needs to trust the development certificate. Check `/api/health` on each HTTPS address before pairing.

### Restore

- [Restore](src/common/backup-restore.ts) skips existing files and missing shelves. Notes merge by default. **Replace** overwrites matching notes, including trashed ones. Unlinking keeps snapshots but disables restore through that pair.
- For manual recovery, copy files elsewhere and verify SHA-256 against `manifest.ndjson`.
- For accounts, permissions, albums or phone backup receipts, follow [full instance recovery](../../docs/instance-recovery.md).
