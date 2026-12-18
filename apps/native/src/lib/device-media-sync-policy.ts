import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DeviceMediaItem } from './device-media-library';
import type { DeviceMediaSyncProfile } from '../utils/device-media-sync-state';

export const watchConstraint = (
  subscribe: (update: (allowed: boolean) => void) => { remove(): void },
  read: () => Promise<boolean>,
  changed: (allowed: boolean) => void
) => {
  let checked: { at: number; allowed: boolean } | undefined;
  let pending: Promise<boolean> | undefined;
  const subscription = subscribe((allowed) => {
    const previous = checked?.allowed;
    checked = { at: Date.now(), allowed };
    if (previous !== allowed) changed(allowed);
  });
  return {
    check(fresh = false) {
      if (!fresh && checked && Date.now() - checked.at < 30_000) return Promise.resolve(checked.allowed);
      const before = checked;
      return (pending ??= read()
        .catch(() => false)
        .then((allowed) => {
          if (checked === before) checked = { at: Date.now(), allowed };
          return checked?.allowed ?? allowed;
        })
        .finally(() => {
          pending = undefined;
        }));
    },
    remove: () => subscription.remove(),
  };
};

// Changes can arrive as a burst, even while the old workers are settling.
// Keep one wake-up and recheck the current profile when it actually fires.
export function createSyncRetry(resume: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  let changed = false;
  function schedule(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      resume();
    }, ms);
  }
  return {
    change(allowed: boolean) {
      changed = allowed;
      clearTimeout(timer);
      timer = undefined;
      if (allowed) {
        delay = 1000;
        schedule(200);
      }
    },
    begin() {
      changed = false;
      clearTimeout(timer);
      timer = undefined;
    },
    waiting(blocked = false) {
      if (changed) schedule(200);
      // Policy waits have their own listener and fallback sample. They must
      // not consume the server retry budget before the network is usable.
      else if (blocked) delay = 1000;
      else {
        schedule(delay);
        delay = Math.min(30_000, delay * 2);
      }
    },
    get pending() {
      return timer !== undefined;
    },
    reset() {
      clearTimeout(timer);
      timer = undefined;
      changed = false;
      delay = 1000;
    },
  };
}

export function syncDue(profile: DeviceMediaSyncProfile, now = Date.now()) {
  return (
    profile.enabled &&
    (profile.activeRunId !== null ||
      profile.pendingRequested ||
      (profile.nextRunAt !== null && profile.nextRunAt <= now))
  );
}

export function sameSyncRun(current: DeviceMediaSyncProfile, binding: DeviceMediaSyncProfile) {
  return (
    current.enabled &&
    !!binding.activeRunId &&
    current.activeRunId === binding.activeRunId &&
    current.revision === binding.revision &&
    current.serverId === binding.serverId &&
    current.accountId === binding.accountId &&
    current.personalGroupId === binding.personalGroupId
  );
}

// A resume can change scope or reuse an older upload session. Count the
// resolved version once per run, independently of the transport identity.
export function syncCreationKey(runId: string, version: string) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([runId, version]))));
}

// Preserve the headless identity on handoff. Restored queue rows keep their stored ID.
export function syncUploadId(runId: string, revision: number, scope: string, item: DeviceMediaItem) {
  const identity = JSON.stringify([
    runId,
    revision,
    scope,
    item.id,
    item.components.map((c) => [c.identity, c.role, c.filename, c.modificationTime, c.size, c.changeVersion]),
  ]);
  return 'sync-' + bytesToHex(sha256(new TextEncoder().encode(identity)));
}
