# Core API

Follow [local setup](../../README.md#development). Run commands from the root.

- `pnpm.cmd --filter @repo/core dev` starts [Rolldown](rolldown.config.js) and Node watchers. Use `debug` for the inspector. Shared imports compile with Core. Keep JSX and platform dependencies out of `@repo/shared/common` and `@repo/shared/server`.
- `pnpm.cmd --filter @repo/core test test/setup.integration.test.ts` runs one suite. Omit the path for all tests. The [fixture](test/core-fixture.ts) runs compiled Nest modules against disposable PostgreSQL and temporary storage. The [setup suite](test/setup.integration.test.ts) validates the Prisma schema and compares it with the migrated database. The [two-server test](test/backups.integration.test.ts) needs OpenSSL on `PATH` or from Git for Windows.

## Test first-owner setup

Use a fresh, migrated **unseeded** database, separate data directories and a free port 3100. Serve the bundled site from the API shell.

```powershell
pnpm.cmd --filter @repo/native export:web
$env:WEB_DIST_PATH = (Resolve-Path 'apps/native/dist').Path
pnpm.cmd --filter @repo/core dev
```

[Open Core](http://localhost:3100). Expect `/setup` until the owner exists. Run `Remove-Item Env:WEB_DIST_PATH` before restarting Core with Expo Web.

## Upload recovery

- **HTTP 413** — Allow [20 MiB phone uploads](../shared/src/constants/device-media.ts) at the proxy. The fallback needs 4 MiB plus multipart headers per chunk. The server still enforces the whole-file limit.
- **Interrupted replacement** — [Recovery](src/services/device-media-replacement.ts) runs at startup and hourly. Preserve `.spacesilo-replace-<session>-*` and `APPDATA_PATH/device-media-uploads`. Check free space, conflicting paths and hard-link support in `STORAGE_PATH`.
- **Failed cross-server move** — Keep the client connected to both servers. Retry from **Files → Add → Upload queue** before reloading. Check both copies and source Trash. [Staging](src/common/transfer-staging.ts) expires after 24 hours idle. [Source cleanup](src/services/file-transfer.service.ts) requires an unchanged source and a signed receipt within 24 hours of the snapshot.

## Gallery Trash expiry

Expiry is off by default. Only the server owner can set **Gallery Trash expiry** in **Connections → server → Settings**. One period of 1–3,650 days applies to all personal and shared groups on that server. Signed-in users can see the period in the server overview and the expiry date on each affected Trash item.

The [worker](src/services/gallery-purge.service.ts) checks at startup and hourly. It counts full 24-hour days from the latest move to Trash, including items already there. Restoring cancels expiry. Expiry permanently removes the server original and its companions, potentially the last copy. Albums, phone originals, files and notes are unaffected.

Changed or missing files and unresolved phone cleanup protections defer expiry. Each cleanup operation holds its verified media version in `DeviceMediaCleanupProtection` until explicitly resolved. During a purge, keep hidden `.spacesilo-purge-*` files in place. Core retries interrupted work, restoring staged files after a rollback and removing them after a committed deletion. If a name is occupied, preserve both copies and resolve the collision before retrying.

## Server backups

- **Connection** — Use trusted HTTPS on both servers. The source must reach the [receiver](src/common/backup-peer.ts) without redirects. Forward `X-Backup-*` headers, allow 5 MiB requests to `/api/backups/peer` and keep clocks within five minutes. For a private CA, mount its PEM read-only and set `NODE_EXTRA_CA_CERTS` inside the source container.
- **Pairing** — As admin on both servers, pair them in **Backups** and test with **Run now**. [Scheduled jobs](src/services/backup-runner.service.ts) use the source time zone and continue after the client closes.
- **Storage** — Only dated directories in `STORAGE_PATH/_backups/<incoming record ID>` are complete. **Never edit snapshots in place.** They share hard links. Reducing [retention](src/common/backup-snapshot-store.ts) can permanently prune older snapshots on the next successful run.
- **Restore** — [Restoring a snapshot](src/common/backup-restore.ts) skips existing files and missing groups. Notes merge by default. **Replace** overwrites matching notes, including trashed ones. Unlinking keeps snapshots but disables restore through that pair. For manual recovery, copy files elsewhere and verify SHA-256 against `manifest.ndjson`. See [full recovery](../../README.md#server-backups).
