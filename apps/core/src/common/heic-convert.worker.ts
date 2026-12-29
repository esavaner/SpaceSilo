import { readFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';
import convert from 'heic-convert';

if (!parentPort) throw new Error('HEIC conversion worker has no parent port.');

// An uncaught conversion error reaches the parent's Worker error listener.
const converted = await convert({
  buffer: await readFile(workerData.sourcePath),
  format: 'JPEG',
  quality: 0.95,
});
const output = new Uint8Array(converted);
parentPort.postMessage(output.buffer, [output.buffer]);
parentPort.close();
