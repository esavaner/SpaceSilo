# SpaceSilo security

## Before deployment

- Follow [production setup](README.md#production). Create the owner privately. Terminate HTTPS at a trusted proxy, preserve `Host`, proxy the whole site at `/` and keep the HTTP listener private. Use explicit `https://` client URLs.
- Keep the web origin exclusive to SpaceSilo. Scripts on that origin can read refresh tokens in `localStorage`. Leave `CORS_ORIGINS` empty for the bundled site or list trusted origins separated by commas.
- Keep secrets, signing files and credentials out of Git and issue reports. Exclude query strings from proxy logs because viewer URLs carry temporary credentials.
- Preserve [Compose](compose.yml) restrictions and [file isolation](README.md#files-isolation). Only the app account should write to the three data directories.
- Admins can [back up](apps/core/README.md#server-backups) data across all groups. Pair only with receivers you trust with unencrypted files and notes. Restrict `STORAGE_PATH/_backups` to Core and keep an independent recovery copy.

## Reviewing changes

- Review install scripts, lockfile changes and CI permissions before running unfamiliar code. Use a disposable environment without personal data or credentials. The test cleanup container has Docker socket access.
- Review [pnpm settings](pnpm-workspace.yaml) for new build permissions, publisher changes and overrides. We use pnpm's default one-day release delay. A stale dependency tree triggers a warning. Run `pnpm.cmd install --frozen-lockfile` to sync it.
- [CI](.github/workflows/ci.yml) verifies registry signatures, installs from the lockfile and runs checks and tests. Pull requests also block new high or critical dependency findings. The full audit runs weekly and on manual CI runs. Run `pnpm.cmd audit:deps` locally to check advisories and signatures.
- The [image scan](.github/workflows/image.yml) reports high and critical findings. Secrets and fixable vulnerabilities block the build. Review unfixed issues too. Use `docker compose build --no-cache` to refresh Debian packages and the [restricted FFmpeg build](apps/core/Dockerfile). Test migrations and media processing.
- Check Android wrapper changes against [Gradle checksums](https://gradle.org/release-checksums/) and review dependency verification metadata. For iOS CI, run `pnpm --filter @repo/native ios:lock` on macOS and review the resulting `apps/native/Podfile.lock` before committing it.

## If a credential is exposed

Revoke affected sessions or guest links. A password change ends other sessions. Rotate exposed database credentials separately.

If `JWT_SECRET` leaks, replace it and restart Core. This invalidates sessions and guest URLs and makes backup keys unreadable. Unlink affected pairs on both servers and create new ones. Old snapshots stay on the receiver.
