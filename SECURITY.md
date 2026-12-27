# Stowfinch security

Follow [production setup](README.md#production) and create the owner privately with a unique password. Keep PostgreSQL, storage and the app's HTTP port off the public internet.

## Storage

Set absolute host paths in `.env`. Use separate directories for the three data roots and the public web export. Core rejects overlapping paths it can see. Check the host paths too, since separate Docker mounts can hide nesting. Only the [Compose](compose.yml) account (`STOWFINCH_UID` and `STOWFINCH_GID`, both default to 1000) should write to these directories.

| Variable       | Container path  | Contents                         |
| -------------- | --------------- | -------------------------------- |
| `FILES_PATH`   | `/data/files`   | Shelf files, uploads and Trash   |
| `STORAGE_PATH` | `/data/storage` | Originals, sidecars and backups  |
| `APPDATA_PATH` | `/data/appdata` | Previews, thumbnails and staging |

Use local NTFS for native Windows development or case-sensitive Linux storage with procfs and `renameat2(RENAME_NOREPLACE)`. Network shares are unsupported. Windows-backed Docker mounts can fail [Core's startup checks](apps/core/src/common/file-scope.ts).

Keep `FILES_PATH` and its ancestors under administrator control. Reserve `_uploads` and `_trash` for Core. Keep shelves separate on one filesystem without nested mounts, reparse points, links or special files. Stop Core before reorganizing storage.

Server owners and admins can [back up](apps/core/README.md#server-backups) all shelves. Receivers can read the files and notes. Pair only with trusted servers and keep a separate [instance recovery copy](docs/instance-recovery.md).

Only the server owner or an admin can create a shelf using an existing Files or Gallery directory. Check both directories before reusing a shelf ID.

## Public links

Anyone with the link and its optional password can download originals, including embedded metadata. Gallery links share only supported main photos and videos. XMP metadata files stay private even if the original disappears. A shared Files folder includes regular files of any type in its subtree.

Shared folders and albums include future additions. To share only the selected versions, select individual files or photos. If an item changes while the share dialog is open, refresh the list and select it again. The app sends the listed version to Core for this check. API callers that omit the version select the current item at link creation.

Revoke the link to stop new requests. Removing the creator's edit access suspends sharing, and restoring access can reactivate an unexpired link. Revocation cannot recall files already downloaded or stop a stream already in progress.

## HTTPS proxy

Serve the whole domain over HTTPS with a valid certificate. Keep the web export read-only and the origin exclusive to Stowfinch. Scripts on it can read refresh tokens in `localStorage`. For a separate trusted web client, set `CORS_ORIGINS` to comma-separated exact origins without paths, trailing slashes or wildcards.

| Proxy location              | Upstream                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| Same Docker network         | `http://stowfinch:3100`                                                                             |
| Directly on the Docker host | `http://127.0.0.1:8310`                                                                             |
| Separate trusted host       | Set `WEB_BIND` to the server's private IP. Restrict `WEB_PORT` to the proxy on a protected network. |

- Preserve `Host`, `Authorization`, `Range`, `X-Backup-*` and query strings. Disable path rewrites and caching. Exclude query strings from logs because viewer URLs carry temporary credentials.
- Set `TRUSTED_PROXY_IP` only for a fixed IP exclusive to the proxy. The proxy must set `X-Forwarded-Proto` and supply the client IP last in `X-Forwarded-For`. For shared gateways leave it empty. Clients then share rate limits.
- After changing `.env`, run `docker compose up -d`. Verify the home page, JSON at `/api/server/state`, phone sign-in and an upload. Check logs for sensitive URLs.

### Nginx Proxy Manager on Unraid

On the same host, [attach the proxy](https://nginxproxymanager.com/advanced-config/#best-practice-use-a-docker-network) to the app network. For a Compose project named `stowfinch`, run `docker network connect stowfinch_default <proxy-container>` and persist the attachment in the proxy configuration. In **Proxy Hosts**, forward to `http`, host `stowfinch`, port `3100`. Enable **Force SSL**.

In **Advanced**, disable request logging and stream uploads. Allow multipart overhead above Core's file limit (10 GiB by default).

```nginx
access_log off;
client_max_body_size 11g;
proxy_request_buffering off;
proxy_read_timeout 600s;
```

## Reviewing changes

- Keep credentials and signing files out of Git and reports. Review install scripts, lockfile changes, [pnpm permissions and overrides](pnpm-workspace.yaml) and [CI permissions](.github/workflows/ci.yml). Run unfamiliar code in isolation. Test cleanup has Docker socket access.
- Run `pnpm.cmd audit:deps` for advisories and registry signatures. Review [image findings](.github/workflows/image.yml), including unfixed issues. Rebuild with `docker compose build --no-cache` to refresh system packages, then test migrations and media processing.
- Check Android wrapper changes against [Gradle checksums](https://gradle.org/release-checksums/) and review dependency verification metadata. For iOS dependency changes, run `pnpm --filter @repo/native ios:lock` on macOS and review `apps/native/Podfile.lock`.

## If a credential is exposed

Revoke affected sessions or guest links. Changing a password ends other sessions. Rotate exposed database credentials separately.

If `JWT_SECRET` leaks, replace it and restart Core. Sessions and guest URLs become invalid and backup keys become unreadable. Unlink affected pairs on both servers and pair again. Old snapshots stay on the receiver.
