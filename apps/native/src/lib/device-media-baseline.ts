import type { DeviceMediaItemHashResult } from './device-media-library';

// One foreground run. Keep only numbers in memory, separate from the persisted queue and profile.
export function startDeviceMediaBaseline() {
  if (process.env.EXPO_PUBLIC_DEVICE_MEDIA_BASELINE !== '1') return;

  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let inspected = 0;
  let bytesHashed = 0;
  let firstProgressMs: number | null = null;
  return {
    inspect(count: number) {
      inspected += count;
    },
    hashed({ componentResults }: DeviceMediaItemHashResult) {
      for (const { result } of componentResults) {
        if (result.status === 'hashed') bytesHashed += result.size ?? 0;
      }
    },
    progress(loaded: number) {
      if (loaded > 0 && firstProgressMs === null) firstProgressMs = elapsed();
    },
    finish() {
      return { inspected, bytesHashed, firstProgressMs, elapsedMs: elapsed() };
    },
  };
}

export type DeviceMediaBaseline = NonNullable<ReturnType<typeof startDeviceMediaBaseline>>;
