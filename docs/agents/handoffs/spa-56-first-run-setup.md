# Handoff: SPA-56 — First-run setup and login for the bundled single-URL web app

Status: implementation completed and validation passed on 2026-12-01; the Linear issue is In Review pending the user's manual checks. Linear issue: `SPA-56` (project "Auth & Users", branch `rurakf/spa-56-first-run-setup-and-login-for-the-bundled`). The Linear issue holds the acceptance criteria; this file holds the implementation details and decisions made while planning.

## Goal

Someone installs SpaceSilo with Docker, sets runtime variables in Compose or its `.env` file, and gets one URL that serves both the web app and the API. The bundled web app belongs to this one core only. The first visit shows an owner-setup screen (no server URL field); after setup the user is signed in automatically. Later visits show a login screen for that core when no connection is signed in (web only). Mobile/TV keep working without any server connection.

## Agreed decisions

- **One container.** NestJS core serves the Expo web export and `/api` on the same port. Remove the `web` service, `apps/native/Dockerfile` and `apps/native/Caddyfile`. A user-run proxy (Nginx Proxy Manager, Traefik, Caddy, …) forwards the whole hostname at `/` to that one port, preserves the original `Host` header, and can terminate TLS. No `/api` routing in the proxy and no public URL baked into the build.
- **No setup token.** The user explicitly chose first-visitor setup. Docs must say: keep the instance private until setup is finished.
- **"Only the bundled web app can set up" is best effort.** Our external clients never offer setup, and cross-site browser requests are rejected (Origin check). A hand-crafted request cannot be distinguished from our web app; don't claim otherwise.
- **No `GET /api/setup/status` endpoint.** The user does not want the web app to call a status endpoint on every load. Core injects the state into the HTML it serves instead (see below).
- **Multi-server behavior stays.** The home core is an extra notion for the bundled web app; existing connections, reconnect and session rotation (SPA-47, SPA-51) are untouched.

## Design

### Setup state in core

- Fold the setup state into the single pre-MVP migration, `20260127001311_init`. Do not add incremental migrations until the project reaches a working version/MVP.
- Use one durable singleton row, for example `InstanceSettings.id = 1`, with a persisted `unconfigured` or `configured` state plus `setupCompletedAt` when configured.
- The initial migration creates the singleton as `unconfigured`. Pre-MVP databases are reset when schema changes land; upgrade classification begins with future incremental migrations after MVP.
- Core loads that singleton once at startup into memory and updates it after a successful setup. A missing singleton is a startup/data error, not a reason to fall back to public setup. Page loads never hit the database.
- Deleting or demoting the owner must not reopen setup. The persisted instance state is the source of truth after startup; owner deletion and demotion remain forbidden by the role rules, so a configured installation is assumed to retain its owner.
- Update the development seed so `pnpm.cmd reset` still produces a usable configured development installation: make the seeded account the owner and set the singleton to `configured`. The seed remains development-only and must never run in the production image.

### Serving the web app from core

- Copy the Expo web export (`apps/native/dist`; `app.json` has `web.output: "static"`) into the core image and serve it outside `/api`.
- Unknown `/api/*` → JSON API 404, never HTML. Static serving is limited to the export directory (no source, env files, `FILES_PATH`/`STORAGE_PATH`/`APPDATA_PATH`).
- Deep links: use the real files produced by `expo export --platform web`; serve an exact route file for known routes and use an SPA/not-found fallback only for app routes. Verify the exported file layout instead of assuming route-to-file naming. Unknown `/api/*` paths must be excluded from every fallback.
- **Page redirects (HTML requests only, not `/api` or assets):**
  - `unconfigured` → any page redirects to `/setup`.
  - `configured` → `/setup` redirects to `/`.
- **HTML marker:** when serving HTML, insert before `</head>` something like `<meta name="spacesilo-home" content="unconfigured|configured">`. This tells the web app (a) it is the bundled app whose home core is its own origin, and (b) the setup state, with no extra request.
- Headers: HTML `Cache-Control: no-cache`; hashed assets (`/_expo/static/...`) get long-lived immutable caching.
- Keep `"output": "static"` unless HTML injection proves awkward; the alternative is `"single"`.

### Backend API

- `POST /api/setup` (`@Auth(AuthType.None)`, throttled):
  - Rejected unless state is `unconfigured`; configured instances return `setup.alreadyConfigured`.
  - Rejects cross-site browser requests. If `Origin` is present, compare its host to the request `Host` header. The proxy contract must preserve the original `Host` header; do not blindly trust spoofable `X-Forwarded-Host` headers. Do not rely on CORS, User-Agent or a frontend flag.
  - Use a dedicated `SetupRequest` DTO with the owner email, password and optional name. Do not ask for a server URL or `groupId`; setup derives a safe personal-group ID itself.
  - Hashes the password, creates the owner (`role: owner`), creates the personal group owned by that user, creates a normal session, and changes the singleton state to `configured` atomically. The owner relation is how the current personal-group model grants ownership; do not add a redundant `GroupMember` row.
  - Concurrency-safe: claim the singleton state with a conditional update inside the database transaction so two submissions cannot both succeed. If the affected-row count is not exactly one, abort with the appropriate stable setup key.
  - The current `UsersService.create`, `GroupsService.create`, and private `AuthService` session helper are not transaction-aware. Reuse their validation/password/token helpers by making the required pieces transaction-aware, or write one setup transaction with equivalent behavior; do not call the existing service methods as independent non-transactional writes.
  - Current group creation also creates its files directory on disk. Prepare the personal-group directory before the setup transaction commits and clean it up if the transaction fails, so a failure cannot leave a completed setup with no usable personal group.
  - Returns the existing auth-response shape (same as `login`/`register`), no password hashes.
- Pre-setup gates: `POST /api/auth/register` and `POST /api/auth/login` return `setup.required` while state is `unconfigured`. Post-setup registration behavior is unchanged.
- Import DTO classes as runtime values in controllers (not `import { type … }`), otherwise SWC skips validation.
- Error responses use the existing message-key convention (`apps/core/src/common/api-message.ts`).

### Native / web client

- Read the `spacesilo-home` meta tag on web at startup. When it is absent (Expo dev, native), behave as today's multi-server client.
- Home core base URL = `window.location.origin` (API at same-origin `/api`).
- Routing when bundled:
  - `unconfigured` → `/setup` screen: owner account fields only, no server URL. On success, adopt the returned auth response as a home-core connection via `ServerProvider` (new "add connection from auth response" path, no second login) and navigate into the app. Must not create duplicate home-core entries.
  - `configured` + restoration complete + no signed-in enabled connections and no temporary connection failure → new `/login` screen for the home core (email + password, no URL). Also after logout or rejected refresh when nothing else is signed in.
  - `configured` + a signed-in enabled connection → app as usual.
  - Storage restore failures and network errors during reconnect → retry/error state, never setup or a redirect loop. A rejected refresh means signed out and may route to login; an unreachable core means retry/error, not a credential form or setup.
  - `POST /api/setup` returning `setup.alreadyConfigured` (stale tab, race) → go to `/login`.
- Home-core login/setup must add or update the current-origin connection, never append another copy. This narrowly scoped current-origin match does not replace SPA-53's general canonical-URL dedupe work.
- External clients (mobile/TV/other web) never show setup. On `setup.required` from login, show the localized instruction to open that server's web URL and finish setup there.
- Mobile/TV startup must not require a connection.
- All new strings go through i18n, English keys only in `apps/native/src/i18n/locales/en.json`.

### Docker / Compose

- `apps/core/Dockerfile`: install, build shared + core, and run native `export:web`; package the core build and web export into one runtime. A multi-stage build is preferred if it reduces image contents, but is not a product requirement. Keep `prisma migrate deploy` before start, failing loudly on error; never run the seed.
- `compose.yml`: single `app` service, `ports: "${WEB_PORT:-80}:3100"`. Keep the existing `WEB_PORT` name for compatibility. Keep the current required env vars and bind mounts. `CORS_ORIGINS` stays optional and is needed only for separately hosted browser clients such as Expo dev.
- Remove `apps/native/Dockerfile` and `apps/native/Caddyfile`.
- Add an optional internal export path such as `WEB_DIST_PATH`. The image sets it to its bundled export; when unset, core serves the API only so `pnpm --filter @repo/core dev` keeps working. It does not need a new user-supplied value in `.env.example`, but document how to set it for the local hosted-web check and update `env.validation.ts` plus the affected deployment docs.
- Document local testing of the fresh setup flow: build the web export, run core with `WEB_DIST_PATH` set, and use `pnpm.cmd --filter @repo/shared db:reset:dev` without running the seed.
- Update the production architecture docs after the implementation (`README.md`, the affected section of `AGENTS.md`, and the Linear Product Overview diagram) from core+Caddy to the one-container core-served web app. Until the code lands, those documents should continue to describe current done behavior.

## Tests and validation

- Backend integration tests (`apps/core/test`, `pnpm.cmd --filter @repo/core test`, Docker required): fresh setup succeeds and the returned session works; the second setup is rejected; two concurrent setups create exactly one owner/session/personal group; a forced transaction/filesystem failure leaves no partial setup; register/login return `setup.required` before setup; cross-site `Origin` is rejected; same-origin setup works behind the documented Host-preserving proxy shape; setup is throttled; `/api/unknown` returns JSON 404, not HTML; HTML redirects and meta marker are correct per state; static serving cannot escape the export directory. Existing integration suites that test post-setup behavior must explicitly configure their fixture through setup before registering users; keep the fresh-setup cases isolated so ordinary fixtures cannot hide the setup gate. In `security.integration.test.ts`, avoid extra login calls before the 10-attempt ThrottlerGuard test.
- Client tests: marker/home-origin detection, setup auth-response adoption without a second login, home-connection update without duplicates, login gating after restoration/logout/rejected refresh, and no gating when the marker is absent. Extend the existing `connection.integration.test.mjs` provider tests where appropriate.
- Run lint, `--filter` typechecks for shared/core/native, `pnpm.cmd build:core`, and one `docker compose up --build -d` smoke check (fresh DB → `/` redirects to `/setup`).
- Manual checklist for the user: fresh setup on web, auto sign-in, logout → login screen, reload with saved session, deep link reload, behind a proxy at one hostname, mobile app with no server, mobile app pointed at an unconfigured server.

## Code pointers

`compose.yml`, `apps/core/Dockerfile`, `apps/native/Dockerfile`, `apps/native/Caddyfile`, `apps/native/app.json`, `apps/native/src/app/+html.tsx`, `apps/core/src/main.ts`, `apps/core/src/common/configure-app.ts`, `apps/core/src/common/env.validation.ts`, `apps/core/src/controllers/auth.controller.ts`, `apps/core/src/services/auth.service.ts`, `apps/core/src/services/users.service.ts`, `apps/shared/src/dto/auth.dto.ts`, `apps/shared/src/index.tsx`, `apps/shared/src/prisma/schema.prisma`, `apps/shared/src/prisma/seed.ts`, `apps/shared/src/prisma/migrations/20260127001311_init`, `apps/native/src/app/_layout.tsx`, `apps/native/src/providers/ServerProvider.tsx`, `apps/native/src/api/_client.ts`, `apps/native/src/api/core.client.ts`, `apps/core/test/connection.integration.test.mjs`.

## Out of scope

Setup token, server discovery, disabling multi-server use, offline gallery/files, admin/profile UI, changing post-setup registration policy, broad token-storage/canonical-URL cleanup (SPA-53), subpath hosting, TLS automation, PostgreSQL provisioning, image publishing and health checks (SPA-67).
