# Device backup benchmark

After [setup](../../../README.md#prerequisites), put distinct JPEGs in `$HOME/Documents/sample_photos`. Allow space for copies, previews and disposable PostgreSQL in Docker. Run `pnpm.cmd benchmark:device-media` from the root.

Optional [environment variables](node-device.mjs) control the sample.

- `DEVICE_MEDIA_BENCHMARK_DIR` selects a directory. Subdirectories and links are skipped.
- `DEVICE_MEDIA_BENCHMARK_MODE` accepts `photos` (default, JPEG), `videos` (MP4), `all` (both) or `heic`.
- `DEVICE_MEDIA_BENCHMARK_LIMIT` selects the newest files by modification time. Use a positive integer.

Compare [Complete](device-media.mjs) `totalMs` and `MiBperSecond` on the same machine and samples. Timings include recovery and overlap in `summedMs`. Investigate P2034 retries. **Unchanged** must inspect every item without hashing, status requests or transfers.

Share aggregates only. The benchmark uses JavaScript hashing and loopback uploads. Measure native performance on a phone.
