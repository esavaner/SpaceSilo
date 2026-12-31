# Stowfinch security

[Create the owner privately](README.md#first-sign-in) with a unique password. Keep PostgreSQL, storage and the app's HTTP port private.

## Storage

Use separate absolute paths for data and the read-only web export. Check for overlap on the host. Docker mounts can hide it. Restrict writes to the [Compose account](compose.yml).

| Variable       | Container path  | Contents                         |
| -------------- | --------------- | -------------------------------- |
| `FILES_PATH`   | `/data/files`   | Shelf files, uploads and Trash   |
| `STORAGE_PATH` | `/data/storage` | Originals, sidecars and backups  |
| `APPDATA_PATH` | `/data/appdata` | Previews, thumbnails and staging |

- Use local NTFS for native Windows development or case-sensitive Linux storage with procfs and `renameat2(RENAME_NOREPLACE)`. Network shares are unsupported. Windows-backed Docker mounts can fail [startup checks](apps/core/src/common/file-scope.ts).
- Keep `FILES_PATH` and ancestors under admin control. Reserve `_uploads` and `_trash`. Keep shelves separate on one filesystem without nested mounts, reparse points, links or special files. Stop Core before reorganizing.
- Only owners and admins can reuse directories or [back up](apps/core/README.md#server-backups) every shelf. Check Files and Gallery before reusing a shelf ID.
- Receivers can read files and notes. Pair only with trusted servers and keep a separate [recovery copy](docs/instance-recovery.md).

## Public links

Anyone with the link and optional password can download originals with embedded metadata.

- **Gallery** shares supported main photos and videos. XMP sidecars stay private even if the original disappears. **Files** shares every regular file in a shared folder.
- **Folders and albums** include future additions. Select individual items to pin versions. Refresh and reselect changed items. API requests without a version pin the current item at link creation.
- **Revocation** stops new requests. Existing streams and downloads continue. Removing creator edit access suspends sharing. Restoring access can reactivate unexpired links.

## HTTPS proxy

Dedicate one HTTPS origin with a valid certificate to Stowfinch (`/` and `/api`). Scripts there can read refresh tokens in `localStorage`. For separate trusted clients, set exact comma-separated `CORS_ORIGINS` without paths, trailing slashes or wildcards.

| Proxy location        | Upstream                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------ |
| Same Docker network   | `http://stowfinch:3100`                                                                    |
| Docker host           | `http://127.0.0.1:8310`                                                                    |
| Separate trusted host | Set `WEB_BIND` to the private IP. Restrict `WEB_PORT` to the proxy on a protected network. |

- Forward `Host`, `Authorization`, `Range`, `X-Backup-*` and query strings unchanged. Disable caching and path rewrites. **Exclude query strings from logs** because viewer URLs carry temporary credentials.
- Set `TRUSTED_PROXY_IP` only for a fixed IP exclusive to the proxy. Set `X-Forwarded-Proto` and put the client IP last in `X-Forwarded-For`. Leave `TRUSTED_PROXY_IP` empty on shared gateways. Clients then share rate limits.
- Apply `.env` changes with `docker compose up -d`. Check the home page, JSON at `/api/server/state`, phone sign-in, an upload and logs for sensitive URLs.

### Nginx Proxy Manager on Unraid

[Attach the proxy](https://nginxproxymanager.com/advanced-config/#best-practice-use-a-docker-network) with `docker network connect stowfinch_default <proxy-container>` for project `stowfinch`. Persist the connection. Forward to `http://stowfinch:3100` with **Force SSL**. In **Advanced** allow multipart overhead above the default 10 GiB limit.

```nginx
access_log off;
client_max_body_size 11g;
proxy_request_buffering off;
proxy_read_timeout 600s;
```

## Reviewing changes

- Keep credentials and signing files out of Git and reports. Isolate unfamiliar code. Test cleanup has Docker socket access.
- Review install scripts, lockfiles, [pnpm settings](pnpm-workspace.yaml) and [CI permissions](.github/workflows/ci.yml). Run `pnpm.cmd audit:deps` for advisories and signatures.
- Check [image findings](.github/workflows/image.yml), including unfixed issues. After `docker compose build --no-cache`, test migrations and media processing.
- Verify Android wrapper changes against [Gradle checksums](https://gradle.org/release-checksums/) and review verification metadata. After pod changes run `pnpm --filter @repo/native ios:lock` on macOS and review `apps/native/Podfile.lock`.

## If a credential is exposed

Revoke affected sessions or guest links. Password changes end other sessions. Rotate exposed database credentials separately.

For a leaked `JWT_SECRET`, replace it and restart Core. Sessions and guest URLs become invalid and backup keys unreadable. Unlink on both servers and pair again. Old snapshots stay on the receiver.
