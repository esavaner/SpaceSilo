# Device backup benchmark

Install the [prerequisites](../../../README.md#prerequisites) and dependencies. Put distinct samples outside the repo. Allow space for copies, previews and disposable PostgreSQL.

```powershell
$env:DEVICE_MEDIA_BENCHMARK_DIR = Join-Path $HOME 'Documents/sample_photos'
$env:DEVICE_MEDIA_BENCHMARK_MODE = 'photos'
pnpm.cmd benchmark:device-media
```

The example shows the defaults. Choose `photos` (JPEG), `videos` (MP4), `all` (both) or `heic`. The [adapter](node-device.mjs) skips subdirectories and links. Set `DEVICE_MEDIA_BENCHMARK_LIMIT` to a positive integer for the newest files by modification time.

Compare runs on the same machine and samples. Share aggregates only. The adapter simulates Android with JavaScript hashing and loopback uploads. Measure native hashing, UI and network performance on a phone.

- **Complete** combines cold and recovery time, excluding [integrity checks](device-media.mjs). Compare `totalMs` and `MiBperSecond`.
- **Cold** starts empty. Operations in `summedMs` overlap. `counts.chunk` includes whole photos.
- **Recovery** retries P2034 conflicts up to three times without resending bytes. Investigate any retry.
- **Processing** reports finalize and commit-to-ready p50/p95, backlog and drain time. CPU and memory cover Node only.
- **Unchanged** must inspect every item with zero hashing, status requests or transfers.
