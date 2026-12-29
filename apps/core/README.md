# Core API

After [local setup](../../README.md#development), run `pnpm.cmd --filter @repo/core dev` from the root. Use `debug` for the Node inspector. [Rolldown](rolldown.config.js) bundles shared TypeScript directly. Keep JSX and platform dependencies out of `common` and `server`.

## Tests

`pnpm.cmd --filter @repo/core test` builds Core and runs [the suite](test) with [disposable PostgreSQL and storage](test/core-fixture.ts). [Two-server tests](test/backups.integration.test.ts) need OpenSSL on `PATH` or from Git for Windows.

Import providers via [`#build/*`](package.json) so tests and Nest use the same compiled classes. [Check migrations and first-owner setup](../../README.md#validation) with `test/setup.integration.test.ts`.

Group tests by feature. Use `<feature>.integration.test.ts` for scenarios that need a running Core instance and `<feature>.test.ts` for checks that can run without one. A file can share a disposable server. Each test should create the data it needs, restore shared state it changes and pass on its own. Keep dependent steps of a single workflow together.

Run one case by name or shuffle the tests to check for shared state. Reuse the seed to reproduce the same order.

```powershell
pnpm.cmd --filter @repo/core test test/setup.integration.test.ts -t "rate limits setup writes"
pnpm.cmd --filter @repo/core test --sequence.shuffle.tests --sequence.seed=42
```

## Test first-owner setup

For a manual check, use a fresh migrated **unseeded** database, separate data directories and a free port 3100. Serve the exported site from Core.

```powershell
pnpm.cmd --filter @repo/native export:web
$env:WEB_DIST_PATH = (Resolve-Path 'apps/native/dist').Path
pnpm.cmd --filter @repo/core dev
```

[Core](http://localhost:3100) should redirect to `/setup` until the owner exists. Run `Remove-Item Env:WEB_DIST_PATH` before restarting Core with Expo Web.

## Upload recovery

- **HTTP 413** — Allow [20 MiB phone uploads](../shared/src/constants/device-media.ts) and 4 MiB fallback chunks plus multipart overhead at the proxy. Core enforces the file limit.
- **Interrupted replacement** — Keep `.stowfinch-replace-<session>-*` and `APPDATA_PATH/device-media-uploads`. Check free space, path conflicts and hard-link support in `STORAGE_PATH`. [Recovery](src/services/device-media-replacement.ts) runs at startup and hourly.
- **Failed cross-server move** — Stay connected to both servers. Retry in **Files → Add → Upload queue** before reloading. Check both copies and source Trash. [Staging](src/common/transfer-staging.ts) expires after 24 hours idle. [Source cleanup](src/services/file-transfer.service.ts) requires an unchanged source and a signed receipt within 24 hours of the snapshot.

## Gallery Trash expiry

**Expiry can delete the last server copy and its companions.** Only the owner can enable it in **Connections → server → Settings**. The limit (off by default, 1–3,650 days) covers all shelves and existing Trash. Restoring cancels expiry.

The [worker](src/services/gallery-purge.service.ts) runs at startup and hourly, counting 24-hour days since the latest move to Trash. Changed or missing files and pending phone cleanup can delay deletion. Preserve `.stowfinch-purge-*` files for rollback. If names collide, keep both copies and resolve the conflict before retrying.

## Server backups

Snapshots cover selected Files, Gallery originals and sidecars, and active notes across shelves. For accounts, permissions, albums or upload receipts use [full instance recovery](../../docs/instance-recovery.md).

1. Use trusted HTTPS. The source must reach the [receiver](src/common/backup-peer.ts) without redirects. For a private CA, mount its PEM read-only and set `NODE_EXTRA_CA_CERTS` on the source.
2. Forward `X-Backup-*` headers, allow 5 MiB requests to `/api/backups/peer` and keep clocks within five minutes.
3. Sign in as owner or admin on both servers. Pair in **Backups** and select **Run now**. [Schedules](src/services/backup-runner.service.ts) use the source time zone and run with the client closed.

### Manage snapshots

**Never edit snapshots in place.** Dated directories under `STORAGE_PATH/_backups/<incoming record ID>` share hard links. Shorter [retention](src/common/backup-snapshot-store.ts) can permanently remove copies after the next successful run. Automatic cleanup keeps the newest healthy copy and flagged damaged copies.

Destination owners and admins can use **Backups** to manage copies. Check the route, ID and dates first.

- **Delete snapshot** removes one dated copy, even the newest or last. Other copies and source files stay intact.
- **Unlink** keeps copies but ends restore through that pair. Pairing again creates a new directory.
- **Clear retained backup** permanently removes the unlinked record, all copies and unfinished transfers, even with the source offline.
- **Retry cleanup** resumes [interrupted deletion](src/services/backup-storage.service.ts) after you fix mount or permission issues. Use **Snapshots** for one copy or the retained card for the entire backup. Pending deletions stay unavailable for backup and restore.

### Restore

[Restore](src/common/backup-restore.ts) verifies contents, skips existing files and missing shelves, and adds missing notes. **Replace** overwrites matching notes, including trashed ones.

An uncertain source date allows browsing only. A damaged manifest or invalid ID blocks both browsing and restore. For manual recovery, copy files elsewhere and verify SHA-256 against `manifest.ndjson`.

### Storage usage

**Connections → server → Overview** refreshes Gallery and Notes for readable shelves. Note sizes include title and body bytes, with Trash separate.

**Scan storage** measures Files and deleted files. Owners and admins also see [local backups](src/services/backup-storage.service.ts), including metadata and damaged or unlinked copies. Hard links count once. Temporary transfers, remote copies and filesystem overhead are excluded. **Rescan storage** refreshes both cached totals.

### Test with two local servers

Use the same Core build and `CORS_ORIGINS`, but separate migrated databases, `JWT_SECRET` values and data directories.

| Variable         | First server       | Second server |
| ---------------- | ------------------ | ------------- |
| `DEV_HTTP_PORT`  | Leave unset (3100) | 3101          |
| `DEV_HTTPS_PORT` | 3443               | 3444          |

Point both `DEV_HTTPS_DIR` values at one private directory with a self-signed `cert.pem` valid for `127.0.0.1` and its `key.pem`. Core trusts this certificate locally. The extra listeners bind to loopback in development only.

Trust the certificate in your browser. Check `/api/health` on `https://127.0.0.1:3443` and `https://127.0.0.1:3444`, then add both origins in Expo Web and pair.
