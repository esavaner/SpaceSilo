// A lost response says nothing about whether a mutation committed. Resume at
// start with the same identity and let the server supply the next offset.
export class DeviceMediaUnavailable extends Error {
  constructor() {
    super('errors.deviceMediaSyncTargetUnavailable');
  }
}

export async function deviceMediaRequest<T>(
  request: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
  timeout = 30_000
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (parent?.aborted) throw new DeviceMediaUnavailable();
    parent?.addEventListener('abort', abort);
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new DeviceMediaUnavailable()), { once: true });
      timer = setTimeout(abort, timeout);
    });
    return await Promise.race([request(controller.signal), interrupted]);
  } catch (error) {
    // Native file uploads and fetch use different error types for a dropped connection.
    const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
    if (typeof status === 'number' && ![0, 401, 408, 429, 502, 503, 504].includes(status)) throw error;
    throw new DeviceMediaUnavailable();
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', abort);
  }
}
