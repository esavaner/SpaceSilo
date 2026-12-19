# Running SpaceSilo securely

## Before deployment

- Keep the server private until you have created the first owner. Anyone who can reach an unconfigured instance can claim it. Use [the production setup](README.md#production) and a fresh database.
- Terminate HTTPS at a trusted proxy. Preserve the original Host and keep the HTTP listener private. Enter the full `https://` address in clients. Bare addresses default to HTTP.
- Leave `CORS_ORIGINS` empty for the bundled site. Add only trusted web origins when connecting across origins. Keep other sites off the same origin. The web app stores refresh tokens in local storage.
- Generate a separate `JWT_SECRET` for each server. Keep database credentials, signing files and environment files outside Git. Exclude query strings from proxy logs because viewer URLs carry temporary credentials.
- Keep the non-root user, read-only filesystem and restricted capabilities in [Compose](compose.yml). Only the application account should write to the three data directories. Follow the [filesystem requirements](README.md#files-isolation).
- Give the admin role only to people trusted with every group's files and notes. [Server backups](README.md#server-backups) require HTTPS with a trusted certificate. Pair only with a receiver whose operators can be trusted with all selected content. The receiver stores ordinary files. Keep an independent recovery copy beyond the automatic retention period.

## Reviewing changes

Review build files, install scripts, lock changes and CI permissions before running an unfamiliar checkout. Use a disposable environment without personal credentials or data. Core integration tests use Docker and the test cleanup container has Docker socket access.

Run `pnpm.cmd audit:deps` and install with `pnpm.cmd install --frozen-lockfile`. Check [pnpm settings](pnpm-workspace.yaml) when updating packages. Review new build permissions, publisher changes, version overrides and temporary release-age exceptions individually. Registry signatures verify package origin and integrity. Review the code that will run during installation as well.

The [container workflow](.github/workflows/image.yml) scans the final image archive. It reports high and critical findings, including packages without a published fix. Secrets and vulnerabilities with an available fix fail the job. Review the remaining findings when updating the pinned images, especially [FFmpeg](https://security-tracker.debian.org/tracker/source-package/ffmpeg). Test migrations and media processing against the new runtime.

The [Dockerfile](apps/core/Dockerfile) builds FFmpeg and ffprobe from Debian's [authenticated source indexes](https://manpages.debian.org/trixie/apt/apt-secure.8.en.html). The local `spacesilo-ffmpeg` package records the FFmpeg source version. It reads local MOV, MP4, Matroska and WebM files and writes JPEG frames. Networking, playback and device capture are disabled. Rebuild with `docker compose build --no-cache` to refresh Debian packages and source patches even when the pinned base images are unchanged.

For Android, verify wrapper changes against [Gradle release checksums](https://gradle.org/release-checksums/) and review changes to dependency verification metadata. For iOS, generate and review `apps/native/Podfile.lock` with `pnpm --filter @repo/native ios:lock` on macOS before building in CI.

## If a credential is exposed

Revoke the affected session or guest link. Changing your password signs out other sessions. If the server signing secret is exposed, replace it and restart Core. This invalidates sessions and previously issued guest URLs. It also makes that server's encrypted backup keys unreadable. Unlink affected pairs on both servers and create fresh ones. The old snapshots stay on the receiver. Rotate any exposed database credentials separately. Keep real tokens, private files and personal data out of issue reports.
