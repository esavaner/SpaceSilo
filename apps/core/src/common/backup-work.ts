import { transferChunkSize } from '@repo/shared/common';
import { setTimeout as delay } from 'node:timers/promises';

export const stallInterval = 10 * 60_000;

// A turn covers local work only. Never hold a disk slot while waiting for
// another server, even when two servers are sending to each other.
export class BackupQueue {
  private readonly queue: Array<() => void> = [];
  private readonly restores: Array<() => void> = [];

  constructor(private free: number) {}

  async run<T>(signal: AbortSignal, operation: () => Promise<T>, interactive = false) {
    signal.throwIfAborted();
    if (this.free) this.free--;
    else {
      const queue = interactive ? this.restores : this.queue;
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const cancel = () => {
        const index = queue.indexOf(resolve);
        if (index >= 0) {
          queue.splice(index, 1);
          reject(signal.reason);
        }
      };
      queue.push(resolve);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        await promise;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    }
    try {
      signal.throwIfAborted();
      return await operation();
    } finally {
      const next = this.restores.shift() ?? this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }
}

export class UploadLimit {
  private readonly turns = new BackupQueue(1);
  private next = 0;
  readonly chunkSize: number;

  constructor(private readonly bytesPerSecond: number) {
    this.chunkSize = Math.min(transferChunkSize, bytesPerSecond || transferChunkSize);
  }

  async pace(bytes: number, signal: AbortSignal) {
    if (!bytes || !this.bytesPerSecond) return;
    await this.turns.run(signal, async () => {
      const wait = this.next - performance.now();
      if (wait > 0) await delay(wait, undefined, { signal });
      this.next = performance.now() + (bytes * 1000) / this.bytesPerSecond;
    });
  }
}

export class BackupProgress {
  at = Date.now();
  processedBytes = 0;
  totalBytes: number | null = null;
  waiting = false;
  keepAlive?: () => Promise<void>;
  private lastContact = this.at;
  private savedAt = this.at;

  constructor(
    private readonly queue: BackupQueue,
    readonly upload: UploadLimit,
    private readonly signal: AbortSignal,
    private readonly save: () => Promise<void>
  ) {}

  get checkpoint() {
    return { progressAt: new Date(this.at), processedBytes: this.processedBytes, totalBytes: this.totalBytes };
  }

  get stalled() {
    return !this.waiting && Date.now() - this.at >= stallInterval;
  }

  async acknowledged() {
    this.lastContact = Date.now();
    await this.advance();
  }

  async advance(bytes = 0, flush = false) {
    this.at = Date.now();
    this.processedBytes += bytes;
    if (flush || this.at - this.savedAt >= 5000) {
      this.savedAt = this.at;
      await this.save();
      // Rehashing a large resumed prefix or rechecking a long manifest
      // can outlast the receiver's 30-minute idle lease.
      if (this.keepAlive && this.at - this.lastContact >= 5 * 60_000) await this.keepAlive();
    }
  }

  async wait<T>(operation: () => Promise<T>) {
    this.waiting = true;
    try {
      return await operation();
    } finally {
      this.waiting = false;
      this.at = Date.now();
    }
  }

  async local<T>(operation: () => Promise<T>) {
    this.waiting = true;
    return this.queue.run(this.signal, () => {
      this.waiting = false;
      this.at = Date.now();
      return operation();
    });
  }
}
