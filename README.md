# SpaceSilo

SpaceSilo is a self-hosted cloud for files, photos and notes. The [NestJS API](apps/core/README.md) and [Expo app](apps/native/README.md) for phones, web and Android TV import [shared TypeScript](apps/shared/package.json) directly.

## Prerequisites

- Node.js 26 and pnpm 12.29.0 (`npm install --global pnpm@12.29.0`)
- Docker with Compose for PostgreSQL and integration tests
- FFmpeg, ffprobe and ExifTool on `PATH` for local media processing
- [Supported local storage](#files-isolation) when running the API outside Docker

Run from the root in PowerShell. On macOS and Linux use `pnpm` and your shell's environment syntax. See [contribution rules](AGENTS.md) and [security checks](SECURITY.md).

## Development

Install dependencies, start [PostgreSQL 16](compose.dev.yml) and configure the current shell.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:up

$data = Join-Path $HOME 'SpaceSilo-dev'
$env:DATABASE_URL = 'postgresql://postgres:pass123@127.0.0.1:5432/db?schema=public'
$env:FILES_PATH = Join-Path $data 'files'
$env:STORAGE_PATH = Join-Path $data 'storage'
$env:APPDATA_PATH = Join-Path $data 'appdata'
$env:JWT_SECRET = node -p "require('node:crypto').randomBytes(48).toString('base64')"
$env:CORS_ORIGINS = 'http://localhost:8081'
```

**Fresh database only** — `db:up` waits for PostgreSQL. Migrate and seed once. Skip the seed to [test first-owner setup](apps/core/README.md#test-first-owner-setup).

```powershell
pnpm.cmd --filter @repo/shared exec prisma migrate deploy
pnpm.cmd --filter @repo/shared db:seed:dev
```

Run **`pnpm.cmd dev`** in the same shell to start Core and Expo Web. Open [localhost:8081](http://localhost:8081), enter `http://localhost:3100` without `/api` and sign in as the [seeded owner](apps/shared/src/prisma/seed.ts) with `t@t.com` and `123456`. Keep this instance private.

- `pnpm.cmd db:down` keeps the data. To restart, restore the variables, run `pnpm.cmd db:up` then `pnpm.cmd dev`. Reuse `JWT_SECRET` to [preserve sessions and backup pairs](SECURITY.md#if-a-credential-is-exposed).
- If Expo's origin changes, update `CORS_ORIGINS` and restart the API. See [phone and TV builds](apps/native/README.md).
- Installation generates Prisma. After schema edits run `pnpm.cmd --filter @repo/shared db:generate`. **`pnpm.cmd reset` drops and reseeds the schema at `DATABASE_URL` without confirmation.** Use only on a disposable database.

## Validation

| Task                                                      | Command                                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------------ |
| Lint and type-check one package                           | `pnpm.cmd --filter @repo/native check` (or `@repo/core`, `@repo/shared`) |
| Lint and type-check all packages                          | `pnpm.cmd check`                                                         |
| Run all tests, including the migration check              | `pnpm.cmd test`                                                          |
| [Core tests](apps/core/README.md) with Docker and OpenSSL | `pnpm.cmd --filter @repo/core test`                                      |
| Client tests                                              | `pnpm.cmd --filter @repo/native test`                                    |
| [Device backup benchmark](apps/core/benchmark/README.md)  | `pnpm.cmd benchmark:device-media`                                        |

## Production

Use one dedicated domain, for example **https://silo.example.com**. The [Docker image](apps/core/Dockerfile) serves the exported Expo website at `/` and Core at `/api` on port 3100. Enter the same domain in phone and TV clients. They default to HTTPS and add `/api` themselves. The bundled website uses the browser's origin.

1. From a checkout in a clean shell, copy [.env.example](.env.example) to a private `.env`. Set `DATABASE_URL` for a dedicated database and role on an existing private PostgreSQL server reachable from Docker. Generate a unique `JWT_SECRET` with `openssl rand -base64 48`. Leave `CORS_ORIGINS` empty.
2. Create separate persistent directories and set their absolute host paths. Grant read/write access to the [Compose](compose.yml) account (`SPACESILO_UID` and `SPACESILO_GID`, both default to 1000).

   | Variable       | Container path  | Contents                         |
   | -------------- | --------------- | -------------------------------- |
   | `FILES_PATH`   | `/data/files`   | Group files, uploads and Trash   |
   | `STORAGE_PATH` | `/data/storage` | Originals, sidecars and backups  |
   | `APPDATA_PATH` | `/data/appdata` | Previews, thumbnails and staging |

3. Run `docker compose up --build -d`. Core applies migrations and checks storage before listening. Use one app container per database and storage set because Core coordinates jobs in memory.
4. **Create the owner before exposing the server.** The first person to complete setup becomes the owner. Open `http://127.0.0.1:8310` on the Docker host. For a headless server such as Unraid, you can run `ssh -L 8310:127.0.0.1:8310 user@server` from your computer and open that URL locally while the tunnel is active.
5. Configure [one HTTPS proxy host](#nginx-proxy-manager-on-unraid), check [access settings](SECURITY.md#before-deployment) and sign in at the public domain.

### Nginx Proxy Manager on Unraid

- **Same Docker host** — Attach the proxy to the SpaceSilo [Docker network](https://nginxproxymanager.com/advanced-config/#best-practice-use-a-docker-network) as an additional network. For example, with the default Compose project name, run `docker network connect spacesilo_default <proxy-container>`. Persist that attachment in the proxy configuration across container recreation. In **Proxy Hosts** use scheme `http`, forward hostname `spacesilo` and forward port `3100`. Keep the host binding at its default `127.0.0.1:8310`. Loopback inside another container points to that container.
- **Proxy outside Docker** — A proxy on the same host can use `http://127.0.0.1:8310`. For a separate trusted host, set `WEB_BIND` to the server's private IP, restrict `WEB_PORT` to the proxy at the firewall and use a private, protected network. Never forward the HTTP port from the internet.
- **Public side** — Use a valid certificate and Force SSL. Forward the whole domain with the original `Host`, without path rewrites or proxy caching. Preserve `Authorization`, `Range`, query strings and backup headers. Keep query strings out of logs. The default [Nginx Proxy Manager log format](https://github.com/NginxProxyManager/nginx-proxy-manager/blob/develop/docker/rootfs/etc/nginx/conf.d/include/log-proxy.conf) includes them.
- **Client IPs** — Set `TRUSTED_PROXY_IP` to the fixed IP of the proxy on that network and recreate the app with `docker compose up -d`. The proxy must supply the actual client as the last `X-Forwarded-For` entry and set `X-Forwarded-Proto` itself. If the IP isn't stable and exclusive to the proxy, leave it empty. Clients will share the proxy's rate limits.

Use the proxy host's **Advanced** settings to [stream large uploads](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_request_buffering) and disable request logging for this host. Allow multipart overhead above Core's file limit. This example covers the default 10 GiB limit.

```nginx
access_log off;
client_max_body_size 11g;
proxy_request_buffering off;
proxy_read_timeout 600s;
```

Verify `https://silo.example.com/api/server/state` returns JSON, the domain root opens SpaceSilo, and a phone can sign in and upload through that same domain. Check proxy logs for sensitive URLs before sharing the service.

### Files isolation

Use local NTFS for native Windows development or case-sensitive Linux storage with procfs and `renameat2(RENAME_NOREPLACE)`. Network shares are unsupported. A Linux container still needs compatible mounts. For example, Windows-backed Docker Desktop bind mounts can fail these checks. On Unraid use dedicated local storage and check `docker compose logs app` if a mount is rejected.

Keep `FILES_PATH` and its ancestors under administrator control. Reserve `_uploads` and `_trash` for Core. Keep groups separate on one filesystem without [nested mounts, reparse points, links or special files](apps/core/src/common/file-scope.ts). Stop Core before reorganizing storage. See [upload recovery](apps/core/README.md#upload-recovery).

### Server backups

[Server snapshots](apps/core/README.md#server-backups) cover selected group files, Gallery originals and sidecars, and active notes. **For full recovery**, stop writes and back up PostgreSQL, all three directories and configuration together. Accounts, permissions and albums live in the database.
