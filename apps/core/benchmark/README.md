# Device backup benchmark

Install the [prerequisites](../../../README.md#prerequisites) and dependencies. Run `pnpm.cmd benchmark:device-media` from the root with distinct files outside the repo. Allow space for copies, previews and disposable PostgreSQL.

| PowerShell variable                 | Default                         | Options                                                         |
| ----------------------------------- | ------------------------------- | --------------------------------------------------------------- |
| `$env:DEVICE_MEDIA_BENCHMARK_DIR`   | `$HOME\Documents\sample_photos` | Absolute directory, no recursion or links                       |
| `$env:DEVICE_MEDIA_BENCHMARK_MODE`  | `photos`                        | `photos` (JPEG), `videos` (MP4), `all` (JPEG and MP4) or `heic` |
| `$env:DEVICE_MEDIA_BENCHMARK_LIMIT` | All matches                     | Positive integer, newest modification time first                |

The [adapter](node-device.mjs) simulates Android, hashes read-only originals in JavaScript and uploads to Core over loopback. Measure native hashing, UI and network performance on a phone.

## Interpret results

Compare runs on the same machine with the same files and mode. Share only aggregate results.

- **Cold** starts empty. Compare `elapsedMs`, bytes and requests. Operations in `summedMs` overlap. `counts.chunk` includes whole photos.
- **Recovery** retries Prisma P2034 conflicts that reach the client up to three times without resending bytes. Investigate any retry.
- **Processing** reports finalize and commit-to-ready p50/p95, backlog and drain time. CPU and memory cover Node only.
- **Unchanged** must inspect every item with zero hashing, status requests or transfers.
- **Complete** combines cold and recovery time. [Integrity checks](device-media.mjs) run outside that timing.
