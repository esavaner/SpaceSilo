# Core API

After [local setup](../../README.md#development), run `pnpm.cmd --filter @repo/core dev` from the root. Use `debug` for the Node inspector. [Rolldown](rolldown.config.js) bundles shared TypeScript directly. Keep JSX and platform dependencies out of `common` and `server`.

## Tests

`pnpm.cmd --filter @repo/core test` builds Core and runs [standalone and integration tests](../../docs/agents/testing.md#run-and-isolate-tests). [Setup tests](test/integration/setup.test.ts) cover migrations and owner creation.

## Test first-owner setup

Use a fresh migrated **unseeded** database, separate data directories and a free port 3100.

```powershell
pnpm.cmd --filter @repo/native export:web
$env:WEB_DIST_PATH = (Resolve-Path 'apps/native/dist').Path
pnpm.cmd --filter @repo/core dev
```

[Core](http://localhost:3100) should redirect to `/setup` until an owner exists. Run `Remove-Item Env:WEB_DIST_PATH` before restarting with Expo Web.

## Upload recovery

- **HTTP 413** — Allow [20 MiB phone uploads and 4 MiB fallback chunks](../shared/src/constants/device-media.ts) plus multipart overhead at the proxy.
- **Interrupted replacement** — Preserve `.stowfinch-replace-<session>-*` and `APPDATA_PATH/device-media-uploads`. Check space, naming conflicts and hard links in `STORAGE_PATH`. [Recovery](src/services/device-media-replacement.ts) runs at startup and hourly.
- **Failed cross-server move** — Keep both connections. Retry in **Files → Add → Upload queue** before reloading. Check both copies and source Trash. [Staging](src/common/transfer-staging.ts) expires after 24 hours idle. [Source cleanup](src/services/file-transfer.service.ts) requires an unchanged source and signed receipt within 24 hours of the snapshot.

## Gallery Trash expiry

**Expiry can delete the last copy and companions.** Only the owner can set 1–3,650 days in **Connections → server → Settings**. Off by default, it covers all shelves and existing Trash. Restoring cancels expiry.

The [worker](src/services/gallery-purge.service.ts) counts 24-hour days since the latest move to Trash and runs at startup and hourly. Changed or missing files and pending phone cleanup can delay deletion. Preserve `.stowfinch-purge-*` for rollback. Keep both copies on name conflicts.

## Server backups

Snapshots cover selected Files, Gallery originals and sidecars, and active notes. Use [instance recovery](../../docs/instance-recovery.md) for accounts, permissions, albums and upload receipts.

1. Connect the source to a trusted [HTTPS receiver](src/common/backup-peer.ts) without redirects. For a private CA, mount its PEM read-only and set `NODE_EXTRA_CA_CERTS` on the source.
2. Forward `X-Backup-*`, allow 5 MiB requests to `/api/backups/peer` and keep clocks within five minutes.
3. As owner or admin on both servers, pair in **Backups** and select **Run now**. [Schedules](src/services/backup-runner.service.ts) use source time and run with clients closed.

On the destination, owners and admins can set **Backups → Space reserve** for all incoming pairs (default 1 GiB). The receiver checks filesystem availability before transfer and before each chunk or metadata request, allowing 4 MiB per concurrent request above the reserve. Other applications can still use the disk. If space is low or unavailable, check storage and permissions, free space and select **Run now** on the source. Unfinished transfers can resume. A space warning never triggers pruning.

Both servers warn in **Activity** an hour after the first scheduled time without a successful backup. The schedule uses the source time zone, starting from the latest success or schedule activation, whichever is later. Failed attempts don't reset the deadline. Paused, pending and unlinked pairs are excluded. The scheduler refreshes warnings and destination free space every 30 seconds and clears recovered warnings. Opening **Backups** uses the cached reading.

A cleanup warning in **Backups** or **Activity** means the snapshot was saved. You can browse it immediately. Check destination storage and permissions. The receiver retries cleanup automatically, even with schedules paused. If a receipt is lost, the source checks that run with the receiver before starting another transfer.

After an interruption, retry **Run now**. The receiver can resume the same file path, revision and size across restarts. It keeps unfinished work for at least **seven days of inactivity** per pair, allowing an extra 30 minutes for activity recorded during long transfers. A changed revision starts from zero.

At startup and hourly, the receiver checks up to 16 linked pairs in rotation. It finishes interrupted `.removing` deletions and reclaims expired `.pending` and `.parts` directories, removing up to 512 entries per pair. Busy pairs, unavailable storage and failed deletions are retried on later passes. This check skips dated snapshots and unlinked backups.

### Manage snapshots

**Never edit snapshots in place.** Dated copies under `STORAGE_PATH/_backups/<incoming record ID>` share hard links. Shorter [retention](src/common/backup-snapshot-store.ts) can delete copies after the next success. Automatic cleanup preserves the newest healthy copy and flagged damaged ones.

On the receiver, owners and admins should verify the route, ID and dates in **Backups**.

| Action                | Effect                                                                          |
| --------------------- | ------------------------------------------------------------------------------- |
| Delete snapshot       | Removes one copy, even the last. Leaves the source intact.                      |
| Unlink                | Keeps copies but ends paired restore. A new pair gets a new directory.          |
| Clear retained backup | Deletes the unlinked record, all copies and unfinished transfers, even offline. |
| Retry cleanup         | Resumes deletion of one snapshot or the entire retained backup.                 |

[Pending deletions](src/services/backup-storage.service.ts) block backup and restore. Fix mount or permission issues before retrying.

### Restore

[Restore](src/common/backup-restore.ts) verifies contents, skips existing files and missing shelves, and adds missing notes. **Replace overwrites matching notes, including trashed ones.**

Uncertain source dates allow browsing only. Damaged manifests or invalid IDs block both operations. For manual recovery, copy elsewhere and check SHA-256 against `manifest.ndjson`.

### Storage usage

**Connections → server → Overview** refreshes Gallery and Notes on readable shelves. **Scan storage** measures Files and Trash. Owners and admins also see local backups including damaged and unlinked copies. Hard links count once. Transfers, remote copies and filesystem overhead are excluded. **Rescan storage** refreshes cached totals.

### Test with two local servers

Share the build and `CORS_ORIGINS`. Use separate migrated databases, `JWT_SECRET` values and data roots.

| Server | `DEV_HTTP_PORT` | `DEV_HTTPS_PORT` |
| ------ | --------------- | ---------------- |
| First  | 3100            | 3443             |
| Second | 3101            | 3444             |

Point both `DEV_HTTPS_DIR` values at one private directory with a self-signed `cert.pem` valid for `127.0.0.1` and its `key.pem`. Core trusts it locally. Trust it in the browser, check `/api/health` at `https://127.0.0.1:3443` and `https://127.0.0.1:3444`, then pair in Expo Web.
