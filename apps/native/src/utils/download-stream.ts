// Expo dispatches each write to native I/O. Combine small network chunks and
// ZIP headers, while letting large chunks pass through without another copy.
export function downloadStream(write: (bytes: Uint8Array) => Promise<void>) {
  const buffer = new Uint8Array(128 * 1024);
  let used = 0;
  const flush = async () => {
    if (used) await write(used === buffer.length ? buffer : buffer.slice(0, used));
    used = 0;
  };
  return new WritableStream<Uint8Array>({
    async write(chunk) {
      if (used + chunk.length > buffer.length) await flush();
      if (chunk.length >= buffer.length) return write(chunk);
      buffer.set(chunk, used);
      used += chunk.length;
      if (used === buffer.length) await flush();
    },
    close: flush,
  });
}
