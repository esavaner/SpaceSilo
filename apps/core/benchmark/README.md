# Core benchmarks

Start Docker and run one command at a time from the repo root. Both use a local Core instance, temporary storage and disposable PostgreSQL.

- `pnpm.cmd benchmark:core` measures uploads, downloads, ZIPs and gallery queries. Append `-t Files`, `-t Photos` or `-t Gallery` to run one workload.
- `pnpm.cmd benchmark:device-media` runs a device backup, repeats it unchanged and verifies the files. Add `drainMs` to `totalMs` to include thumbnail and preview generation.

Photos and device backup use distinct JPEGs from `$HOME/Documents/sample_photos` by default. Files and Gallery generate their own data.

## Optional settings

- `DEVICE_MEDIA_BENCHMARK_DIR` selects a different sample folder.
- `DEVICE_MEDIA_BENCHMARK_LIMIT` limits the sample to the newest files.
- `DEVICE_MEDIA_BENCHMARK_MODE` selects `photos`, `videos`, `all` (JPEG and MP4) or `heic` for device backup.
- `GALLERY_UPLOAD_WORKERS` controls concurrent photo uploads (default 2).
