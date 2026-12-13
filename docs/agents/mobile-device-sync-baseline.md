# SPA-130 · Mobile Device Sync baseline

Use the SPA-130 revision recorded in Linear and the same setup on each comparison build. The revision before instrumentation is `b1a38c2d7a091ee6f28b87ce729528a67a9f9055`.

## Prepare each platform

Build a native **release** with `EXPO_PUBLIC_DEVICE_MEDIA_BASELINE=1` in the JS bundling environment. In PowerShell set `$env:EXPO_PUBLIC_DEVICE_MEDIA_BASELINE='1'`, or on macOS use `export EXPO_PUBLIC_DEVICE_MEDIA_BASELINE=1`. Omit the variable and rebuild for the normal app. Use a disposable device library and a private test server with one client. Grant full photo access, sign in and finish prompts before timing. Use the same Wi-Fi, charging state and server storage throughout.

Use the same set of 100 distinct, non-sensitive JPEGs, each 2–3 MiB, with unique names, recognizable numbered images and distinct capture dates. Keep them local, with no companions or other assets. Retain the fixture privately for replay. Record only count and total bytes.

- **Android** — Copy originals to DCIM/Camera and wait for media indexing. Check that the system Camera album contains the 100 images.
- **iOS** — Import originals into Photos without conversion. Keep originals downloaded, with no screenshots, Live Photos or cloud-only items. Confirm 100 images before the run.

For each platform run three independent cold/warm pairs per scenario. Restore disposable test snapshots for each cold start. Keep unrelated originals and accounts untouched. Record model, OS and build version, release configuration, server version, network, orientation and cache state. Report sample count and min–max separately per platform. Record missing observations as unmeasured.

## Gallery with backup off

1. Seed the personal Gallery with exact copies of the fixture and let indexing finish. Start with empty device hash and status caches, no pending uploads and automatic backup off. Enable device photos in the main Gallery and use one selected account. Keep the viewport, zoom, sort and orientation fixed.
2. Start a request window as below. Time from tapping Gallery until the first green cloud and until all expected visible device photos have green clouds. Include partial rows. Identify the expected photos by their numbers after verified pairs merge. Ignore server-only tiles and initial phone or pending icons. Use a local stopwatch or count frames observing only the test fixture. Keep only timings. If membership shifts ambiguously, repeat the sample. End the window after requests settle. Confirm a fresh check reached core.
3. Leave and reopen Gallery without clearing caches. Time to cached green badges on that screen. Record checks again. In a separate window fling down and reverse, recording visible stalls and approximate durations. Confirm zero upload calls across all three windows. Do no manual transfers.

## Foreground automatic backup

1. Use a separate empty destination and clean app state. Keep Gallery closed. Configure Camera Roll only, no mappings and a six-hour interval. To get a scheduled run, first enable with an empty test library and let the initial run settle. Load the fixture before the next deadline, prevent background execution between runs and keep the app foregrounded on Sync across the deadline. Confirm the previous run inspected zero items. If using the immediate run on enable with the fixture already present, report it separately.
2. Start a request window before the run. Confirm 100 successful uploads, no collisions, no failures and intact originals. Read **Sync → Last result** before the next run. The opt-in summary lasts in memory only. Timing starts when the foreground provider accepts the run after policy checks and ends when the runner returns, including ledger pruning. Scheduler delay and UI paint are outside this interval. First progress is the first positive native multipart callback, a proxy for first byte. A dash means no positive callback was observed. Exact wire timing remains unmeasured.
3. End the window. Immediately repeat unchanged with **Sync now** in a fresh window. Keep the same account, files, local state and server. Record inspected page items (before deduplication), successfully hashed component bytes (including transfer, excluding cache hits), first progress, completion, status requests and upload calls. Discard interrupted or resumed trials and record why. Compare cold and warm counts. A fresh single-chunk upload normally makes one start, one chunk and one finalize request per photo.

## Count core requests locally

Use the existing HTTP middleware on the isolated Compose host. Confirm logging works with a known check before relying on zero counts. Run the first command immediately before each window and the remaining commands after it. Use a fresh window each time. Do not copy raw logs, which can include paths and session identifiers.

```powershell
$since = [DateTimeOffset]::UtcNow.ToString('o')

& {
  $counts = @{check=0; start=0; chunk=0; finalize=0; cancel=0; errors=0; chunkMs=0; finalizeMs=0}
  docker compose logs --no-color --since $since app | ForEach-Object {
    if ($_ -match '\b(POST|DELETE) /api/gallery/device-media/(check|upload\S*) (\d{3}) (\d+)ms') {
      $route = $Matches[2]
      $ms = [int]$Matches[4]
      if ($Matches[3] -notlike '2??') { $counts.errors++ }
      if ($route -eq 'check') { $counts.check++ }
      elseif ($Matches[1] -eq 'DELETE') { $counts.cancel++ }
      elseif ($route -eq 'upload') { $counts.start++ }
      elseif ($route -like '*/chunks/*') { $counts.chunk++; $counts.chunkMs += $ms }
      elseif ($route -like '*/finalize') { $counts.finalize++; $counts.finalizeMs += $ms }
    }
  }
  if ($LASTEXITCODE -ne 0) { throw 'Log read failed' }
  $counts
}
```

Upload requests are the sum of start, chunk, finalize and cancel. Check counts include only HTTP status checks. Chunk and finalize milliseconds are separate sums of server request durations. Concurrent requests overlap. Neither sum represents elapsed backup time or pure network time. Investigate errors or missing logs before interpreting counts.

## Workstation replay

From the repository root with dependencies installed and shared built, run `pnpm.cmd --filter @repo/native test test/device-media-store.test.mjs -t "replays 100"`. This exercises the runner, hashing, SQLite, transfer and cache using 100 three-byte buffers, a mocked library page and mocked API calls. It runs with the flag absent and enabled. Use it for counts only. It cannot measure phone performance, UI, network or server timings.
