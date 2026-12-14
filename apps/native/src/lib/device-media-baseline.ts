import type { DeviceMediaItemHashResult } from './device-media-library';

type Stage = 'discovery' | 'hash' | 'check' | 'start' | 'chunk' | 'finalize' | 'waiting' | 'osWaiting';

// One foreground run. Only numeric aggregates leave this in-memory probe.
export function startDeviceMediaBaseline() {
  if (process.env.EXPO_PUBLIC_DEVICE_MEDIA_BASELINE !== '1') return;

  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let inspected = 0;
  let bytesHashed = 0;
  let firstDigestMs: number | null = null;
  let hashMs = 0;
  let firstProgressMs: number | null = null;
  const offsets = new Map<string, number>();
  const windows = [0, 5, 30].map((minute) => ({
    minute,
    items: 0,
    videos: 0,
    bytes: 0,
    retries: 0,
    pages: 0,
    reused: 0,
    discovery: 0,
    hash: 0,
    check: 0,
    start: 0,
    chunk: 0,
    finalize: 0,
    waiting: 0,
    osWaiting: 0,
  }));
  const current = () => windows[elapsed() < 300_000 ? 0 : elapsed() < 1_800_000 ? 1 : 2];
  const duration = (stage: Stage, start: number, untilTime = performance.now()) => {
    const end = untilTime - started;
    for (const [index, window] of windows.entries()) {
      const until = windows[index + 1]?.minute * 60_000 || end;
      window[stage] += Math.max(0, Math.min(end, until) - Math.max(start - started, window.minute * 60_000));
    }
  };
  let pausedAt: number | undefined;
  let reason: 'osWaiting' | 'waiting' = 'waiting';
  return {
    time(stage: Stage) {
      const start = performance.now();
      return () => duration(stage, start, pausedAt);
    },
    pause(next: 'osWaiting' | 'waiting' = 'waiting', delayedMs = 0) {
      // The expiration event can sit in the native queue until the next wake.
      const at = Math.max(started, performance.now() - delayedMs);
      if (pausedAt !== undefined) duration(reason, pausedAt, at);
      pausedAt = at;
      reason = next;
    },
    resume() {
      if (pausedAt === undefined) return;
      duration(reason, pausedAt);
      current().retries++;
      pausedAt = undefined;
    },
    observeOffset(componentId: string, offset: number, size: number) {
      // The first start may already be partial. Later starts can confirm a lost chunk reply.
      const previous = offsets.get(componentId);
      if (previous !== undefined && offset <= previous) return;
      if (previous !== undefined) current().bytes += offset - previous;
      if (offset === size) offsets.delete(componentId);
      else offsets.set(componentId, offset);
    },
    committed(video: boolean) {
      current().items++;
      if (video) current().videos++;
    },
    windows() {
      return windows
        .filter(({ minute }) => minute * 60_000 <= elapsed())
        .map((window) => ({
          ...window,
          discovery: Math.round(window.discovery),
          hash: Math.round(window.hash),
          check: Math.round(window.check),
          start: Math.round(window.start),
          chunk: Math.round(window.chunk),
          finalize: Math.round(window.finalize),
          waiting: Math.round(window.waiting),
          osWaiting: Math.round(window.osWaiting),
        }));
    },
    inspect(count: number) {
      inspected += count;
    },
    page() {
      current().pages++;
    },
    reused(count: number) {
      current().reused += count;
    },
    digest(start: number) {
      firstDigestMs ??= elapsed();
      hashMs += performance.now() - start;
      duration('hash', start);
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
      return {
        inspected,
        bytesHashed,
        firstDigestMs,
        hashMs: Math.round(hashMs),
        firstProgressMs,
        elapsedMs: elapsed(),
      };
    },
  };
}

export type DeviceMediaBaseline = NonNullable<ReturnType<typeof startDeviceMediaBaseline>>;
