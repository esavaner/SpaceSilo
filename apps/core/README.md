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

For an offline copy, see [removable drive backup and recovery](../../docs/removable-drive.md). The server owner can back up to a dedicated host mount without pairing and recover from that drive alone. Windows Core uses `DRIVE_PATH` for an external NTFS volume. Linux Compose uses `DRIVE_PARENT` for an ext4, XFS or ntfs3 mount.

Category backups copy selected Files, Gallery originals and sidecars, and active JSON notes. They stay **partial** even with all three categories selected. Existing pairs keep this scope until changed.

Choose **Entire library** on a trusted pair and approve the same settings on both servers. **Destination operators can read account emails, profiles, roles, permissions and content.** Each complete date includes all active shelves, including new and empty ones, empty directories, authors, edited Gallery dates, companions and album hierarchies. Deleted authors retain only IDs where referenced. Trash, unfinished uploads, credentials, sessions, invitations, public links, device history, received backups and server configuration are excluded.

Keep external writers idle during capture. Core exports a consistent database view to private staging, closes the transaction and walks the selected roots once. It checks recorded file identities and database contents again before publication. If the library changes, retry in a quiet window. The receiver checks the references in `recovery.ndjson` against the verified manifest before publishing a complete date. Keep [instance recovery backups](../../docs/instance-recovery.md) for rollback.

1. Connect the source to a trusted [HTTPS receiver](src/common/backup-peer.ts) without redirects. For a private CA, mount its PEM read-only and set `NODE_EXTRA_CA_CERTS` on the source.
2. Forward `X-Backup-*`, allow 5 MiB requests to `/api/backups/peer` and keep clocks within five minutes.
3. As owner or admin on both servers, pair in **Backups** and select **Run now**. [Schedules](src/services/backup-runner.service.ts) use source time and run with clients closed.

On the destination, owners and admins can set **Backups → Space reserve** for all incoming pairs (default 1 GiB). The receiver checks filesystem availability before transfer and before each chunk or metadata request, allowing 4 MiB per concurrent request above the reserve. Other applications can still use the disk. If space is low or unavailable, check storage and permissions, free space and select **Run now** on the source. Unfinished transfers can resume. A space warning never triggers pruning.

**Source allowance** is a destination-only limit in MiB. Review usable space and commitments when pairing or changing the limit. Leave it blank for access to unreserved space only. Zero blocks new writes. A positive limit sets aside the unused portion for this source. Core refuses promises that would overlap the filesystem reserve or other sources' commitments. External applications can still consume free space.

Stored copies, resumable files and in-flight writes count across all incoming records with the same source key. Unlinking releases the unused guarantee. Re-pairing suggests the previous limit and still counts the old data. Allow room for the previous copy and changed files at the same time. Core checks missing bytes by manifest page, so the reported shortfall is a lower bound. Increase the allowance or free space, then select **Run now**.

Core charges file data once per inode in 4 KiB units, plus 4 KiB per directory or file entry, including hard links. Manifests, recovery data and snapshot summaries count too. These portable charges can differ from both actual disk allocation and the file sizes in **Overview**. Core tracks writes and unlinks during normal work. On restart it checks only an interrupted write or page. If totals are uncertain after interrupted removal, use **Rescan this backup** on the affected destination record before retrying. This explicit scan includes temporary data.

Both servers warn in **Activity** an hour after the first scheduled time without a successful backup. The schedule uses the source time zone, starting from the latest success or schedule activation, whichever is later. Failed attempts don't reset the deadline. Paused, pending and unlinked pairs are excluded. The scheduler refreshes warnings and destination free space every 30 seconds and clears recovered warnings. Opening **Backups** uses the cached reading.

A cleanup warning in **Backups** or **Activity** means the snapshot was saved. You can browse it immediately. Check destination storage and permissions. The receiver retries cleanup automatically, even with schedules paused. If a receipt is lost, the source checks that run with the receiver before starting another transfer.

### Long transfers and missed schedules

The source shows bytes checked against the current capture, including reused files and rechecked prefixes. A run can continue for days. **Waiting** covers a queue, upload pacing, a restore or a pending publication receipt. Peer requests have a two-minute deadline. Core stops a transfer after ten minutes without progress, excluding time spent waiting for local resources. A stalled or interrupted run leaves the last published date intact.

Active plans retry interruptions, network failures, stalls and changed captures after one minute, doubling the delay up to one hour. **Run now** can retry sooner. Paused schedules still allow manual runs and receipt checks. A retry captures the current library and asks the receiver which bytes match by path, revision and size. Both sides check resumed content. A changed revision or an expired part starts from zero. The receiver keeps unfinished work for at least **seven days of inactivity** per pair, allowing an extra 30 minutes for activity recorded during long transfers.

**First missed backup** uses the source capture time of the latest published date. Several missed schedules produce one current capture. If another schedule passes during the transfer, the next scheduler poll starts one catch-up. Only successful publications create dates.

Set `BACKUP_UPLOAD_KIB_PER_SECOND` on the source to limit aggregate file and recovery metadata uploads across server plans. Use an integer in KiB/s or `0` for unlimited (default). Restart Core to apply it. Request headers, control messages, restores and removable drives are outside this limit. Each server runs up to two local source operations and two receiver operations at a time. Network waits release local capacity. A restore can use a published snapshot between requests on the same pair. If it changes the captured library, Core checks for conflicts before publication.

At startup and hourly, the receiver checks up to 16 linked pairs in rotation. It finishes interrupted snapshot (`.removing`) and staging (`.expiring`) deletions and reclaims expired `.pending` and `.parts` directories, removing up to 512 entries per pair. Busy pairs, unavailable storage and failed deletions are retried on later passes. This check skips dated snapshots and unlinked backups.

### Manage snapshots

**Never edit snapshots in place.** Dated copies under `STORAGE_PATH/_backups/<incoming record ID>` share hard links. [Automatic cleanup](src/common/backup-snapshot-store.ts) runs after successful publication and on retries of that cleanup. It checks current protections each time. Complete and partial histories each keep their latest healthy date and their own UTC daily, weekly and monthly copies. Cleanup skips damaged dates. Low space stops transfers without expiring snapshots.

On the destination, owners and admins can set **Backups → Minimum hold** per incoming plan. Choose 0 (off, the default) through 365 days. Each day is 24 hours from publication on the destination. The hold covers existing and future dates, survives restart and unlinking, and needs no source connection or change to paired calendar settings. Review affected publication dates and confirm before shortening a hold. Changing it leaves other protections intact and does not start cleanup.

**Backups** shows source capture and destination publication times. After first approving Entire library, check **Activity** for missing or stale complete coverage separately from missed runs. A partial success leaves the last complete capture unchanged. Browsing dates refreshes known coverage after damage or deletion.

On the receiver, owners and admins can pin a date in **Backups → Snapshots**. Pins survive restarts and unlinking, and don't count toward calendar limits. Unpin a date before deleting it or clearing its backup. Unpinning restores normal retention and leaves recovery holds in place.

Verify the route, ID and dates before confirming an action. A hold, pin, freeze or recovery reservation blocks deletion of the protected dates and clearing the whole backup. Removing the last healthy complete recovery point requires an extra confirmation even if partial copies remain.

| Action                | Effect                                                                          |
| --------------------- | ------------------------------------------------------------------------------- |
| Delete snapshot       | Removes one copy, even the last. Leaves the source intact.                      |
| Unlink                | Keeps copies but ends paired restore. A new pair gets a new directory.          |
| Clear retained backup | Deletes the unlinked record, all copies and unfinished transfers, even offline. |
| Retry cleanup         | Resumes deletion of one snapshot or the entire retained backup.                 |

[Pending deletions](src/services/backup-storage.service.ts) block backup and restore. Fix mount or permission issues before retrying.

### Isolate a suspect backup server

Sign in to the surviving server as an owner or admin. In **Backups**, check the direction on each card. These controls work with only the surviving server connected. Pausing the schedule still allows manual runs.

1. For **survivor → suspect**, choose **Stop sending**. This cancels transfers and removes the local plan, including scheduled runs and retries. It cannot recall data already sent.
2. For **suspect → survivor**, choose **Freeze history**. This unlinks the incoming plan, revokes its keys and protects published dates across restarts. It also works on retained history. You can still browse, add pins and extend holds. Shorter holds, unpinning, deletion, clearing and automatic expiry are blocked.
3. Use [Library recovery](#transfer-a-library-to-a-fresh-server) to approve read access for a fresh replacement and one trusted complete date. Keep the freeze in place. **A valid checksum verifies the recorded bytes. It cannot tell you when the compromise began.**
4. Verify the recovered files and private access. Create and test a new pair for each direction you need. **Lift freeze** only when history management is safe again. It preserves holds and pins and never reactivates old access.

### Restore

[Restore](src/common/backup-restore.ts) verifies contents, skips existing files and missing shelves, and adds missing notes. **Replace overwrites matching notes, including trashed ones.**

Uncertain source dates allow browsing only. Damaged manifests or invalid IDs block both operations. For manual recovery, copy elsewhere and check SHA-256 against `manifest.ndjson`.

### Transfer a library to a fresh server

After losing the source, choose **one complete snapshot** captured with **Entire library**. Recovery supports format 1. The backup server needs the dated tree with `stats.json`, `manifest.ndjson` and `recovery.ndjson` intact. Older formats, partial dates (even all three categories) and damaged copies cannot rebuild a library. Dates cannot be combined.

Use [selective restore](#restore) for individual items on the original server. To roll back PostgreSQL, storage, secrets and configuration together, follow [full-instance recovery](../../docs/instance-recovery.md).

1. Complete normal setup with fresh PostgreSQL, new secrets and empty roots. Leave only the setup owner and empty Personal shelf. Keep external writers off the replacement. It must trust the backup server’s HTTPS certificate. Forward `X-Backup-*` on `/api/recovery/peer`.
2. Sign in as the replacement owner. In **Connections**, add the surviving backup server as an owner or admin. For web, allow the app origin in the backup server's `CORS_ORIGINS`. In **Backups → Library recovery**, select the replacement, backup and one complete date. Retained unlinked copies work without the original host, login or pairing keys. Review users, shelves, capture and publication times, counts and free space. Choose **Approve on both servers and transfer**.
3. Close the app or reopen the same screen for progress. Once claimed, the date cannot be pruned, deleted or cleared with its pair. The replacement blocks writes and stages independent files under `_recovery-<job ID>` on each target volume. Keep these directories and both databases intact.
4. At **Awaiting import**, review the owner mapping, shared access, former admins and email conflicts. **Confirm and import library** keeps the setup owner, Personal shelf, credentials and settings. It recreates users, shelves, permissions and active notes, then leaves Files and Gallery originals under their mapped shelf roots.
5. Gallery indexes verified files in place. Check the counts for duplicates, unsupported files and unmatched companions. Originals remain on disk. Thumbnails and enabled previews run in the background under the replacement's settings. Retry failed previews and thumbnails separately.
6. Gallery restores nested and empty albums, then checks each member against its verified original on the mapped shelf. A missing, ambiguous or unsupported reference stops publication. The library stays private until all checks pass.
7. **Library available** means you can use the replacement even while previews finish. If releasing the snapshot fails, bring the backup server online and retry. The library remains available.

**Retry or cancel.** Active work resumes after a restart. For a reported failure, correct the connection or storage problem and choose **Retry** on the same job. If the 24-hour read approval expires, reconnect both accounts and choose **Approve again and resume**. Expiry leaves the date protected. **Cancel recovery** is available only before publication. It removes job-owned data and releases the hold after the backup server acknowledges cancellation. Retry interrupted cleanup with both servers online. For a damaged copy, cancel and choose a healthy date.

**After recovery**

- In **Users**, set new passwords and grant server admin rights individually. Disabled accounts stay disabled. Conflicting addresses get separate disabled profiles with temporary addresses. Removed authors remain deleted.
- Trash, unfinished uploads, sessions, invitations, public links and received backups are excluded. Recreate needed links, backup pairs and schedules. Verify a new backup before retiring the surviving copy.
- Device history is excluded. On each phone, review and save **Sync** settings before enabling automatic uploads. Previously deleted photos on the phone could return.

### Storage usage

**Connections → server → Overview** refreshes Gallery and Notes on readable shelves. **Scan storage** measures Files and Trash. Owners and admins also see local backups including damaged and unlinked copies. Hard links count once. Transfers, remote copies and filesystem overhead are excluded. **Rescan storage** refreshes cached totals.

### Test with two local servers

Share the build and `CORS_ORIGINS`. Use separate migrated databases, `JWT_SECRET` values and data roots.

| Server | `DEV_HTTP_PORT` | `DEV_HTTPS_PORT` |
| ------ | --------------- | ---------------- |
| First  | 3100            | 3443             |
| Second | 3101            | 3444             |

Point both `DEV_HTTPS_DIR` values at one private directory with a self-signed `cert.pem` valid for `127.0.0.1` and its `key.pem`. Core trusts it locally. Trust it in the browser, check `/api/health` at `https://127.0.0.1:3443` and `https://127.0.0.1:3444`, then pair in Expo Web.
