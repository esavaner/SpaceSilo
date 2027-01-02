# Recover a Stowfinch server

**A full restore rolls everyone back to capture time.** Try Trash or a [server snapshot](../apps/core/README.md#restore) for individual items. Mirrors follow source changes.

Lost the original database or secrets? With a complete **Entire library** date on a [backup server](../apps/core/README.md#transfer-a-library-to-a-fresh-server) or [removable drive](removable-drive.md), use **Library recovery** in the app on a fresh installation. It keeps the replacement owner and settings.

These Bash commands assume Linux [production Compose](../README.md#production) and dedicated PostgreSQL. Test restores on an isolated host.

## What belongs together

Capture one consistent set with writes stopped.

- **Entire database** including migrations, permissions, albums, upload receipts, sessions and backup pairs.
- **All [three data roots](../SECURITY.md#storage)** including Trash, hidden recovery files, received snapshots and `APPDATA_PATH/device-media-uploads`. Preserve hard links and staged bytes for interrupted work.
- **Exact image and config** including Compose overrides, `.env`, numeric ownership, proxy settings, certificates and secret references. Losing `JWT_SECRET` invalidates sessions and guest URLs and makes backup keys unreadable.

Keep two encrypted copies off-server, outside the data roots. Store the key separately. Keep secrets out of commands, logs, Git and reports.

## Capture a consistent set

1. In a clean shell in the production directory, confirm `compose.yml` and `.env` match the running app. Choose a new backup path and record checksums of representative originals and companions.
2. Configure [PostgreSQL service](https://www.postgresql.org/docs/16/libpq-pgservice.html) `stowfinch_source` for Core's host, port, database and role. Use a private [password file](https://www.postgresql.org/docs/16/libpq-pgpass.html) and matching major-version clients. Record version, settings, grants, roles and tablespaces. [pg_dump](https://www.postgresql.org/docs/16/backup-dump.html) omits cluster roles and tablespaces.
3. Block traffic and external writers. Let jobs, uploads, moves and restores finish. Keep PostgreSQL running. The script stops Core during capture.

```bash
set -eu
umask 077
out=/mnt/private-backups/stowfinch-2026-12-27
test "$(psql -XAt -d 'service=stowfinch_source' -c "SELECT to_regclass('_prisma_migrations') IS NOT NULL")" = t
mkdir "$out"
cid=$(docker compose ps -q app)
image=$(docker inspect -f '{{.Image}}' "$cid")
account=$(docker inspect -f '{{.Config.User}}' "$cid")
printf '%s\n' "$image" > "$out/image.id"
printf '%s\n' "$account" > "$out/account"
cp compose.yml .env "$out/"
docker image save -o "$out/image.tar" "$image"

docker compose stop app
test "$(docker inspect -f '{{.State.Status}}' "$cid")" = exited
pg_dump -Fc -f "$out/database.dump" 'service=stowfinch_source'
docker run --rm --network none --read-only --user "$account" \
  --volumes-from "$cid:ro" --entrypoint tar "$image" \
  -C /data --format=posix -cf - files storage appdata > "$out/data.tar"
docker compose start app

cd "$out"
pg_restore --list database.dump > /dev/null
tar -tf data.tar > /dev/null
sha256sum database.dump data.tar image.tar image.id account compose.yml .env > SHA256SUMS
```

**Discard partial sets.** If Core stays offline, check the original instance and run `docker compose start app` there when safe. Resume traffic only on the original. Archive extra config alongside the files, include it in `SHA256SUMS` and protect that file.

## Restore on a clean host

Keep the archive immutable. Use a private host with matching CPU architecture and an unused `stowfinch:recovery` tag. **Block clients and outbound backup traffic before starting Core.** Jobs and Gallery Trash expiry can run at startup. Isolate the original too for cutover.

Start a new shell and adjust paths. Verify the trusted archive before loading.

```bash
set -eu
umask 077
src=/mnt/private-backups/stowfinch-2026-12-27
(cd "$src" && sha256sum --check SHA256SUMS)
docker image load -i "$src/image.tar"
docker image tag "$(cat "$src/image.id")" stowfinch:recovery
mkdir /srv/stowfinch-restored
cd /srv/stowfinch-restored
cp "$src/compose.yml" "$src/.env" .
cat > compose.override.yml <<'YAML'
services:
  app:
    image: stowfinch:recovery
    pull_policy: never
YAML
```

1. On the same PostgreSQL major version, create an empty database from `template0` with a dedicated owner. Configure `stowfinch_target` as that owner. Independently verify host and database. Restore custom roles and grants separately as needed.
2. Create three empty [local directories](../SECURITY.md#storage) owned by the numeric account in `account`. Edit the **working copy** of `.env` with the new `DATABASE_URL`, host paths and `WEB_BIND=127.0.0.1`. Clear `DRIVE_PARENT` until the [dedicated mount](removable-drive.md) is ready on the new host. Restore the original `JWT_SECRET`, UID/GID and extra config. Check for shell overrides.
3. Restore the [database in one transaction](https://www.postgresql.org/docs/16/app-pgrestore.html) and all mounts before starting Core. **On errors or mismatches, retry on fresh empty targets.** Never merge partial restores or seed the database.

```bash
test "$(docker compose config --images)" = stowfinch:recovery
test "$(psql -XAt -d 'service=stowfinch_target' -c "SELECT to_regclass('_prisma_migrations') IS NULL")" = t
pg_restore --single-transaction --no-owner --no-acl \
  --dbname='service=stowfinch_target' "$src/database.dump"
docker compose run --rm --no-deps -T --entrypoint tar app \
  -C /data --keep-old-files --no-same-owner -xf - < "$src/data.tar"
docker compose run --rm --no-deps -T --entrypoint tar app \
  -C /data -df - < "$src/data.tar"
docker compose up --no-build -d app
test "$(docker inspect -f '{{.Image}}' "$(docker compose ps -q app)")" = "$(cat "$src/image.id")"
docker compose logs --tail 30 app
```

## Verify before reconnecting

- Sign in as the existing owner. **If setup opens, stop Core and check the database target and dump.** Never claim a new owner.
- Confirm a read-only member can read a shared note but cannot create one. Check private shelves, albums, phone backup status and received snapshot dates.
- Compare downloaded Files and Gallery originals and companions with pre-capture SHA-256 checksums. Regenerate missing previews in **Gallery maintenance**. Avoid **Rebuild Gallery** because it removes albums and can reorganize originals.
- Run `docker compose restart app` and recheck sign-in and content. Review jobs, Trash retention, accounts, sessions and public links. Rollback can restore revoked access.
- Keep drills isolated. For cutover, keep the old server offline and reconnect proxy and peers only after validation. Retain the recovery set until the next backup passes a restore test.
