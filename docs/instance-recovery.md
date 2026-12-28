# Recover a Stowfinch server

**A full restore rolls everyone back to the capture time.** For a missing file, folder or note, try Trash or a [server snapshot](../apps/core/README.md#restore) first. A mirror follows source changes.

These Bash commands assume [production Compose](../README.md#production) on Linux with a dedicated PostgreSQL database. Test your own archive on an isolated host.

## What belongs together

Capture one consistent set while writes are stopped.

- **Entire database** including migration history, permissions, albums, upload receipts, sessions and backup pairs.
- **All three [data roots](../SECURITY.md#storage)** including Trash, hidden recovery files, received snapshots and `APPDATA_PATH/device-media-uploads`. Preserve hard links and staged bytes for interrupted uploads and replacements.
- **Exact app image and configuration** including Compose overrides, `.env`, numeric ownership, proxy settings, custom certificates and secret references. Losing `JWT_SECRET` invalidates sessions and guest URLs and makes backup keys unreadable.

Keep two encrypted copies off the server, outside the data roots. Store the key separately. Keep secrets out of commands, logs, Git and support requests.

## Capture a consistent set

1. Open a clean shell in the production Compose directory. Confirm `compose.yml` and `.env` match the running app. Choose a new backup path below. Record checksums of representative originals and companions.
2. Configure [PostgreSQL service](https://www.postgresql.org/docs/16/libpq-pgservice.html) `stowfinch_source` for Core's host, port, database and role. Use a private [password file](https://www.postgresql.org/docs/16/libpq-pgpass.html) and matching major-version clients. Record the version, settings, grants, roles and tablespaces. [pg_dump](https://www.postgresql.org/docs/16/backup-dump.html) omits cluster roles and tablespaces.
3. Block traffic and external writers. Let uploads, moves, restores and scheduled jobs finish. Keep PostgreSQL running. The commands stop Core for both the dump and the read-only mount archive.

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

**Discard partial sets.** If capture stops with Core offline, check the original instance and run `docker compose start app` there when safe. Resume traffic only on the original. Save any extra configuration alongside the archive, include it in `SHA256SUMS` and protect the checksum file.

## Restore on a clean host

Keep the archive immutable. Use a private host with the same CPU architecture and an unused `stowfinch:recovery` tag. **Block clients and outbound backup traffic before starting Core.** Scheduled jobs and Gallery Trash expiry can run at startup. For cutover, isolate the original server too.

In a new shell, adjust the paths and verify the trusted archive before loading it.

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

1. On the same PostgreSQL major version, create an empty database from `template0` owned by a dedicated app role. Configure `stowfinch_target` for that database as its owner. Verify the host and database independently. Restore custom roles and grants separately as needed.
2. Create three empty, separate [local directories](../SECURITY.md#storage) owned by the numeric account in `account`. In the **working copy** of `.env`, set the new `DATABASE_URL`, host paths and `WEB_BIND=127.0.0.1`. Restore the original `JWT_SECRET`, UID/GID and extra configuration. Check for shell overrides.
3. Restore the [database in one transaction](https://www.postgresql.org/docs/16/app-pgrestore.html) and all mounts before starting Core. On any error or mismatch, stop and retry on new empty targets. Never merge partial restores or run a development seed.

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
- Download Files and Gallery originals and companions. Compare SHA-256 with the checksums taken before capture. Regenerate missing previews in **Gallery maintenance**. Avoid **Rebuild Gallery** during recovery because it removes albums and can reorganize originals.
- Run `docker compose restart app` and repeat sign-in and content checks. Review jobs, Trash retention, accounts, sessions and public links. Rollback can restore revoked access.
- Keep drills isolated. For cutover, keep the old server offline and reconnect the proxy and peers only after validation. Retain the recovery set until the next backup passes a restore test.
