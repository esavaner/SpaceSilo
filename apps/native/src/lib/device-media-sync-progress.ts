import type { DeviceMediaItem } from './device-media-library';
import { readSyncOutcomes, writeSyncOutcomes } from './device-media-store';
import { getDeviceMediaStatusVersion } from '../utils/device-media-status-cache';
import {
  createEmptySyncRunSummary,
  type DeviceMediaSyncProfile,
  type SyncRunSummary,
} from '../utils/device-media-sync-state';
import type { DeviceMediaSyncBatchItem } from '../utils/device-media-sync-run';

type SyncActivity = 'scanning' | 'hashing' | 'checking' | 'uploading' | 'placing' | 'waiting';
export type SyncProgress = { activity: SyncActivity; summary: SyncRunSummary };

type Outcome = Exclude<keyof SyncRunSummary, 'attention'> | 'resolved';
export type ScopeOutcome = DeviceMediaSyncBatchItem & { item: Pick<DeviceMediaItem, 'platformAssetId'> };
type Result = ScopeOutcome & ({ item: DeviceMediaItem; version?: undefined } | { version: string });

function outcomeOf(result: Result): Outcome {
  switch (result.status) {
    case 'uploaded':
      if (result.result === 'deduplicated') return 'deduplicated';
      return result.collisionAction === 'rename' ? 'collisionsKept' : 'uploaded';
    case 'skipped':
      return result.collisionAction === 'skip' ? 'collisionsSkipped' : 'excluded';
    case 'canceled':
      return 'canceled';
    case 'failed':
      return 'failed';
    case 'unavailable':
    case 'unsupported':
      return result.status;
    case 'suspended':
    case 'queued':
      return 'pending';
    default:
      return 'uncertain';
  }
}

function count(summary: SyncRunSummary, outcome: Outcome, delta: number) {
  if (outcome === 'resolved') return;
  summary[outcome] += delta;
  if (outcome === 'collisionsKept') summary.uploaded += delta;
  if (!['uploaded', 'deduplicated', 'collisionsKept', 'pending'].includes(outcome)) summary.attention += delta;
}

// This is accounting only. Never use a previous outcome to skip verification or placement.
export function createSyncProgress(
  publish?: (progress: SyncProgress) => void,
  run?: string,
  rows: { key: string; outcome: string }[] = []
) {
  const outcomes = new Map<string, Outcome>();
  const summary = createEmptySyncRunSummary();
  let activity: SyncActivity = 'scanning';
  for (const { key, outcome } of rows) {
    outcomes.set(key, outcome as Outcome);
    count(summary, outcome as Outcome, 1);
  }
  const notify = () => publish?.({ activity, summary: { ...summary } });
  let writing = Promise.resolve();
  const update = (entries: [string, Outcome][]) => {
    const changes = new Map<string, Outcome>();
    for (const [key, next] of entries) {
      const previous = outcomes.get(key);
      if (previous === next || (!previous && next === 'resolved')) continue;
      // A repeated check of our own commit is still a new upload for this run.
      if (previous === 'collisionsKept' && (next === 'uploaded' || next === 'deduplicated')) continue;
      if (previous === 'uploaded' && next === 'deduplicated') continue;
      if (previous) count(summary, previous, -1);
      count(summary, next, 1);
      outcomes.set(key, next);
      changes.set(key, next);
    }
    if (changes.size) {
      if (run) writing = writing.then(() => writeSyncOutcomes(run, changes));
      notify();
    }
    return writing;
  };
  return {
    get summary() {
      return { ...summary };
    },
    hasUnfinishedAttempt(assetId: string) {
      const attempt = outcomes.get('attempt:' + assetId);
      return attempt !== undefined && attempt !== 'resolved';
    },
    activity(next: SyncActivity) {
      activity = next;
      notify();
    },
    record(results: Result[]) {
      const changes: [string, Outcome][] = [];
      for (const result of results) {
        const id = result.item.platformAssetId;
        const outcome = outcomeOf(result);
        // Lightweight observations need not have the final component sizes yet.
        const provisional =
          outcome === 'pending' ||
          outcome === 'uncertain' ||
          outcome === 'failed' ||
          outcome === 'canceled' ||
          outcome === 'unavailable' ||
          outcome === 'unsupported';
        changes.push(['attempt:' + id, provisional ? outcome : 'resolved']);
        if (!provisional)
          changes.push([JSON.stringify([id, result.version ?? getDeviceMediaStatusVersion(result.item)]), outcome]);
      }
      return update(changes);
    },
    scope(id: string, complete: boolean, results: ScopeOutcome[]) {
      const changes: [string, Outcome][] = [['scope:' + id, complete ? 'resolved' : 'incompleteScopes']];
      for (const result of results) {
        changes.push([
          JSON.stringify(['placement', id, result.item.platformAssetId]),
          result.placement === 'not-in-target-album' ? 'missingPlacements' : 'resolved',
        ]);
      }
      return update(changes);
    },
    async finish() {
      // An interrupted page can shrink before a repeat scan. Never call missing work complete.
      if (summary.pending) {
        const changes: [string, Outcome][] = [];
        for (const [key, outcome] of outcomes) if (outcome === 'pending') changes.push([key, 'uncertain']);
        await update(changes);
      }
      await writing;
      return { ...summary };
    },
  };
}

export type SyncProgressTracker = ReturnType<typeof createSyncProgress>;

export async function openSyncProgress(
  profile: DeviceMediaSyncProfile,
  installationId: string,
  runId: string,
  publish?: (progress: SyncProgress) => void
) {
  const run = JSON.stringify([profile.serverId, profile.accountId, installationId, runId]);
  return createSyncProgress(publish, run, await readSyncOutcomes(run));
}
