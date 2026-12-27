# Recover a Stowfinch server

Use this procedure to move a whole server or recover from a lost host. It assumes the [production Compose setup](../README.md#production), one dedicated PostgreSQL database and a Linux host. The commands use Bash. Practice with an isolated copy before depending on a backup.

For one missing file, folder or note, start with Trash or a [server snapshot](../apps/core/README.md#server-backups). A mirror follows changes at the source. A retained snapshot can recover earlier versions of selected files, Gallery originals, sidecars and active notes. Neither contains the complete database, access rules or runtime secrets. Restoring a whole instance rolls **everyone** back to the capture time.

## What belongs together

| Keep in one recovery set                                | Why                                                                                                                                                 |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entire PostgreSQL database, including migration history | Accounts, shelf permissions, notes, albums, media records, upload receipts, sessions, shares, backup pairs and schedules                            |
| `FILES_PATH`                                            | All shelf files, `_trash` and `_uploads`                                                                                                            |
| `STORAGE_PATH`                                          | Gallery originals and companions, hidden recovery files and received `_backups` snapshots. Preserve hard links within the archive.                  |
| `APPDATA_PATH`                                          | Capture the whole directory. In particular, `device-media-uploads` holds staged bytes needed by upload sessions and interrupted replacements.       |
| App image, Compose files and private configuration      | Exact app version, original `JWT_SECRET`, database connection, mount paths and numeric ownership, proxy settings, custom CA files and any overrides |

You can regenerate thumbnails and previews from intact originals in **Gallery maintenance**. Keep the staging files even if you normally exclude caches. **Rebuild Gallery** removes albums and can reorganize originals. Avoid it during recovery.

Protect the set like the live server. Use private encrypted storage outside the host and all three data roots. Keep a second copy and a separately recoverable encryption key. Losing or changing `JWT_SECRET` invalidates sessions and guest URLs and makes backup pair keys unreadable. Keep secrets out of command lines, logs, Git and support requests.

## Capture a consistent set

1. Choose a new, empty backup directory. Use a clean shell in the production Compose directory. Confirm the effective configuration matches the running container. The example assumes a single `compose.yml` and `.env`. Save any additional configuration, certificates or secret references in the same protected set.
2. Set up `stowfinch_source` in the [PostgreSQL connection service file](https://www.postgresql.org/docs/16/libpq-pgservice.html) with the host, port, database name and role used by Core. Use a private [password file](https://www.postgresql.org/docs/16/libpq-pgpass.html) and client tools matching the server's major version. Record the version and database settings. A [database dump](https://www.postgresql.org/docs/16/backup-dump.html) omits cluster roles and tablespaces. Record any custom database grants separately.
3. Pause incoming traffic and external writers. Let uploads, moves, restores and scheduled jobs finish. Stop the app before the dump and leave it stopped until the data archive completes. Keep PostgreSQL running. A database dump alone cannot coordinate writes to mounted files.

Replace the example destination. Record checksums of representative originals for later verification. The container ID selects the exact image and mounts in use. The helper has read-only access to the stopped container's mounts.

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

If capture fails after stopping the app, check the original instance and use `docker compose start app` there when safe. Treat the partial set as unusable. Resume traffic only on the original. Include any extra configuration files in the checksum list and protect the list with the backup. A successful archive listing still needs a restore test.

## Restore on a clean host

1. Keep the backup immutable. Work on a private host with the same CPU architecture. Block client traffic and outbound access to backup peers before starting Core. Due backup jobs and Gallery Trash expiry can run at startup. Keep the old instance isolated for an actual cutover.
2. Verify the trusted set before loading anything. In a new shell, choose the backup path and a new deployment directory. Use a clean Docker host where the local recovery tag is unused.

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

3. Create a fresh database from `template0` on the same PostgreSQL major version. Give a dedicated app role ownership. Configure a separate client service `stowfinch_target` for **that empty database** as its owner. Confirm the target host and database independently. The check below catches an existing Stowfinch schema. Restore any custom roles or grants separately if needed.
4. Create three empty, separate [local directories](../SECURITY.md#storage) owned by the numeric account recorded in `account`. In the **working copy** of `.env`, point `DATABASE_URL` at the new database and set all three host paths. Restore the original signing secret, UID/GID and any extra configuration. Keep `WEB_BIND=127.0.0.1` during validation. Check for shell variables that override `.env`.
5. Restore the database and all mounts **before** starting Core. The [single-transaction restore](https://www.postgresql.org/docs/16/app-pgrestore.html) runs as the target owner. The archive helper runs as the Compose app account. Stop on any error or mismatch and retry on new empty targets. Never merge partial restores or run a development seed.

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

- Sign in as the existing owner. If setup opens, stop the app and check the database target and dump. Do not claim a new owner.
- Confirm a read-only member can read a shared note and cannot create one. Check private shelves, album membership, phone backup status and received snapshot dates.
- Download representative Files and Gallery originals and compare their SHA-256 checksums with values recorded before capture. Check companions as well. A thumbnail alone cannot prove the original survived.
- Run `docker compose restart app`. Repeat sign-in and content checks. Review scheduled jobs, Trash retention, accounts, sessions and public links. A rollback can restore access revoked after the backup.
- For a drill, leave the copy isolated. For a cutover, keep the old server offline and restore the proxy and peer connections only after validation. Keep the recovery set until a subsequent backup has been tested.

The [production image smoke test](../README.md#production-image-smoke-test) exercises a disposable restore and restart, including a phone upload interrupted during capture. It uses synthetic data and a temporary signing key. Test your own archive, configuration and host separately.
