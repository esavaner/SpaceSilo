# Stowfinch security

[Create the owner privately](README.md#production) with a unique password. Keep PostgreSQL, storage and the app's HTTP port off the public internet.

## Storage

Use separate absolute paths for each data root and the web export. Check for nesting on the host since Docker mounts can hide overlap. Only the [Compose account](compose.yml) should write to the data roots.

| Variable       | Container path  | Contents                         |
| -------------- | --------------- | -------------------------------- |
| `FILES_PATH`   | `/data/files`   | Shelf files, uploads and Trash   |
| `STORAGE_PATH` | `/data/storage` | Originals, sidecars and backups  |
| `APPDATA_PATH` | `/data/appdata` | Previews, thumbnails and staging |

- Use local NTFS for native Windows development or case-sensitive Linux storage with procfs and `renameat2(RENAME_NOREPLACE)`. Network shares are unsupported. Windows-backed Docker mounts can fail [startup checks](apps/core/src/common/file-scope.ts).
- Keep `FILES_PATH` and its ancestors under admin control. Reserve `_uploads` and `_trash` for Core. Keep shelves separate on one filesystem without nested mounts, reparse points, links or special files. Stop Core before reorganizing.
- Only owners and admins can reuse existing directories. Check both Files and Gallery before reusing a shelf ID.
- Owners and admins can [back up](apps/core/README.md#server-backups) all shelves. Receivers can read files and notes. Pair only with trusted servers and keep a separate [recovery copy](docs/instance-recovery.md).

## Public links

Anyone with the link and optional password can download originals with embedded metadata.

- **Gallery** shares supported main photos and videos. XMP sidecars stay private even if the original disappears. **Files** shares every regular file under a shared folder.
- **Folders and albums** include future additions. Select individual files or photos to pin versions. If an item changes, refresh and reselect it. API calls without a version use the current item at link creation.
- **Revoke** to stop new requests. Existing streams and downloads are unaffected. Removing the creator's edit access suspends sharing. Restoring access can reactivate an unexpired link.

## HTTPS proxy

Serve the entire domain over HTTPS with a valid certificate and a read-only web export. Dedicate the origin to Stowfinch because scripts can read refresh tokens in `localStorage`. For separate trusted web clients, list exact comma-separated `CORS_ORIGINS` without paths, trailing slashes or wildcards.

| Proxy location        | Upstream                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| Same Docker network   | `http://stowfinch:3100`                                                                             |
| Docker host           | `http://127.0.0.1:8310`                                                                             |
| Separate trusted host | Set `WEB_BIND` to the server's private IP. Restrict `WEB_PORT` to the proxy on a protected network. |

- Forward `Host`, `Authorization`, `Range`, `X-Backup-*` and query strings unchanged. Disable caching and path rewrites. **Exclude query strings from logs** because viewer URLs carry temporary credentials.
- Set `TRUSTED_PROXY_IP` only for a fixed IP exclusive to the proxy. Set `X-Forwarded-Proto` and put the client IP last in `X-Forwarded-For`. For shared gateways leave `TRUSTED_PROXY_IP` empty. Clients then share rate limits.
- After editing `.env`, run `docker compose up -d`. Check the home page, JSON at `/api/server/state`, phone sign-in, an upload and logs for sensitive URLs.

### Nginx Proxy Manager on Unraid

[Attach the proxy](https://nginxproxymanager.com/advanced-config/#best-practice-use-a-docker-network) to the app network and persist the attachment. For project `stowfinch`, run `docker network connect stowfinch_default <proxy-container>`. In **Proxy Hosts**, forward to `http://stowfinch:3100` and enable **Force SSL**.

In **Advanced**, allow multipart overhead above Core's default 10 GiB limit and stream uploads.

```nginx
access_log off;
client_max_body_size 11g;
proxy_request_buffering off;
proxy_read_timeout 600s;
```

## Reviewing changes

- Keep credentials and signing files out of Git and reports. Isolate unfamiliar code. Test cleanup has Docker socket access.
- Review install scripts, lockfiles, [pnpm permissions and overrides](pnpm-workspace.yaml) and [CI permissions](.github/workflows/ci.yml). Run `pnpm.cmd audit:deps` for advisories and signatures.
- Review [image findings](.github/workflows/image.yml), including unfixed issues. Refresh system packages with `docker compose build --no-cache`, then test migrations and media processing.
- Check Android wrapper changes against [Gradle checksums](https://gradle.org/release-checksums/) and review verification metadata. After pod changes, run `pnpm --filter @repo/native ios:lock` on macOS and review `apps/native/Podfile.lock`.

## If a credential is exposed

Revoke affected sessions or guest links. A password change ends other sessions. Rotate exposed database credentials separately.

If `JWT_SECRET` leaks, replace it and restart Core. Sessions and guest URLs become invalid and backup keys become unreadable. Unlink on both servers and pair again. Old snapshots stay on the receiver.
