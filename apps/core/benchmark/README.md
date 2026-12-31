# Core benchmarks

Run one at a time from the root with Docker running. Both use disposable PostgreSQL and temporary storage.

- `pnpm.cmd benchmark:core` measures uploads, downloads, ZIPs and Gallery queries. Filter with `-t Files`, `-t Photos` or `-t Gallery`.
- `pnpm.cmd benchmark:device-media` backs up, repeats unchanged and verifies files. `totalMs + drainMs` includes preview and thumbnail generation.

Files and Gallery generate data. Photos and device backup default to distinct JPEGs in `$HOME/Documents/sample_photos`.

## Optional settings

- `DEVICE_MEDIA_BENCHMARK_DIR` — Sample directory
- `DEVICE_MEDIA_BENCHMARK_LIMIT` — Newest N files
- `DEVICE_MEDIA_BENCHMARK_MODE` — Device backup format, `photos`, `videos`, `all` (JPEG and MP4) or `heic`
- `GALLERY_UPLOAD_WORKERS` — Parallel photo uploads (default 2)
