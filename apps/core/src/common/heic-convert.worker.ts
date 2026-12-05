import { readFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';
import convert from 'heic-convert';

type HeicWorkerData = {
  sourcePath: string;
};

async function run() {
  if (!parentPort) {
    throw new Error('HEIC conversion worker has no parent port.');
  }

  const { sourcePath } = workerData as HeicWorkerData;
  const converted = await convert({
    buffer: await readFile(sourcePath),
    format: 'JPEG',
    quality: 0.95,
  });
  const output = new Uint8Array(converted);
  parentPort.postMessage(output.buffer, [output.buffer]);
  parentPort.close();
}

void run().catch((error: unknown) => {
  parentPort?.postMessage({
    error: error instanceof Error ? error.message : String(error),
  });
  parentPort?.close();
});
