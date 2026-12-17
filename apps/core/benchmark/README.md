# Device backup benchmark

Follow the [prerequisites](../../../README.md#prerequisites) and install dependencies. From the repository root run `pnpm.cmd benchmark:device-media`. Allow disk space for originals, staging, derivatives and disposable PostgreSQL.

The benchmark builds core and sends read-only local originals to a loopback test server under generated names. Use distinct files outside the repository. It skips links and subdirectories and uses modification time as capture time, newest first.

| PowerShell variable                 | Default                         | Options                                                         |
| ----------------------------------- | ------------------------------- | --------------------------------------------------------------- |
| `$env:DEVICE_MEDIA_BENCHMARK_DIR`   | `$HOME\Documents\sample_photos` | Absolute fixture directory                                      |
| `$env:DEVICE_MEDIA_BENCHMARK_MODE`  | `photos`                        | `photos` (JPEG), `videos` (MP4), `all` (JPEG and MP4) or `heic` |
| `$env:DEVICE_MEDIA_BENCHMARK_LIMIT` | All matches                     | Positive integer after filtering and sorting                    |

## Interpret results

- **Cold** starts with an empty SQLite ledger and destination. Compare `elapsedMs`, first status and chunk dispatch, first commit response, bytes and requests. Operation times in `summedMs` overlap.
- `counts.chunk` includes both whole photo requests and multipart chunks. Eligible photos up to 20 MiB stream directly from a file. Larger photos, videos and partially received files use chunks of up to 4 MiB.
- **Recovery** runs only if a Prisma P2034 conflict escapes core as HTTP 500. The harness allows up to three retries without resending bytes. Investigate any such conflict.
- **Processing** reports finalize and commit-to-ready p50/p95, backlog and additional drain time. CPU and peak memory cover Node only.
- **Unchanged** must inspect the same items with zero hashing, status requests and transfers.
- **Complete** combines cold and recovery times. The harness independently verifies hashes, sizes, receipts and the server manifest outside those timings.

The [Node adapter](node-device.mjs) simulates Android library access and uses JavaScript hashing. Core, SQLite, PostgreSQL and storage are real. Measure native hashing, UI and network performance separately on a phone. Compare repeated runs with the same machine, fixture and mode. Share only aggregate results.
