import { readAppDocumentTextSync, writeAppDocumentText } from '@/lib/document-store';
import {
  createDefaultSyncProfile,
  createEmptySyncRunSummary,
  getNextSyncDeadline,
  parsePersistedSyncProfile,
  serializeSyncProfile,
  type DeviceMediaSyncProfile,
  type DeviceMediaSyncRunStatus,
} from '@/utils/device-media-sync-state';
import type { SyncProgress } from './device-media-sync-progress';

const PROFILE_FILENAME = 'device-media-sync-profile-v1.json';
const RUNTIME_FILENAME = 'device-media-sync-runtime-v1.json';

export type DeviceMediaSyncRuntime = SyncProgress & {
  limitedExecution?: boolean;
  status: DeviceMediaSyncRunStatus;
  startedAt: number | null;
  mappingIndex: number;
  runId: string | null;
  error: string | null;
};

export const emptyRuntime = (status: DeviceMediaSyncRunStatus = 'idle'): DeviceMediaSyncRuntime => ({
  status,
  startedAt: null,
  mappingIndex: 0,
  runId: null,
  activity: 'scanning',
  summary: createEmptySyncRunSummary(),
  error: null,
});

export const canceledRuntime = (runtime: DeviceMediaSyncRuntime): DeviceMediaSyncRuntime => {
  const { summary } = runtime;
  return {
    ...runtime,
    status: 'canceled',
    summary: { ...summary, pending: 0, canceled: summary.canceled + summary.pending },
  };
};

const readProfile = () => {
  const raw = readAppDocumentTextSync(PROFILE_FILENAME);
  return (raw && parsePersistedSyncProfile(raw)) || createDefaultSyncProfile();
};

const readRuntime = (profile: DeviceMediaSyncProfile): DeviceMediaSyncRuntime => {
  const raw = readAppDocumentTextSync(RUNTIME_FILENAME);
  if (!raw) return emptyRuntime();
  try {
    const value = JSON.parse(raw) as Partial<DeviceMediaSyncRuntime>;
    if (!value || typeof value.status !== 'string') return emptyRuntime();
    // The profile and runtime are checkpointed separately. Never restore a stale completion.
    if (value.status === 'complete') {
      if (!profile.lastRunAt || !profile.lastResult) return emptyRuntime();
      if (profile.lastResult.failed || profile.lastResult.attention) value.status = 'failed';
    }
    return {
      ...emptyRuntime(),
      ...value,
      status: ['running', 'retrying', 'waiting'].includes(value.status) ? 'interrupted' : value.status,
      summary: { ...createEmptySyncRunSummary(), ...value.summary },
    };
  } catch (error) {
    console.error('Failed to restore device media sync runtime', error);
    return emptyRuntime();
  }
};

export function readSyncState() {
  const profile = readProfile();
  return { profile, runtime: readRuntime(profile) };
}

type SyncState = ReturnType<typeof readSyncState>;

export function createSyncStore(initial: SyncState, publish?: (state: SyncState) => void) {
  let state = initial;
  let saved = serializeSyncProfile(initial.profile);
  const current = () => JSON.stringify(readProfile()) === saved;
  const replace = (next: SyncState) => {
    state = next;
    publish?.(state);
  };
  const restore = () => {
    const next = readSyncState();
    saved = serializeSyncProfile(next.profile);
    replace(next);
  };
  const save = ({ profile = state.profile, runtime = state.runtime }: Partial<SyncState>) => {
    const previous = state.runtime;
    // SQLite owns per-item progress. Write documents only at lifecycle and scope boundaries.
    const checkpoint =
      previous.status !== runtime.status ||
      previous.runId !== runtime.runId ||
      previous.mappingIndex !== runtime.mappingIndex ||
      previous.error !== runtime.error;
    if (profile !== state.profile || checkpoint) {
      // A foreground edit or cancellation can race a suspended runtime.
      if (!current()) return false;
      if (profile !== state.profile) {
        const serialized = serializeSyncProfile(profile);
        if (!writeAppDocumentText(PROFILE_FILENAME, serialized)) {
          replace({ ...state, runtime: { ...previous, error: 'sync.saveFailed' } });
          return false;
        }
        saved = serialized;
      }
      if (checkpoint && !writeAppDocumentText(RUNTIME_FILENAME, JSON.stringify(runtime))) {
        replace({ profile, runtime: { ...runtime, error: 'sync.saveFailed' } });
        return false;
      }
    }
    replace({ profile, runtime });
    return true;
  };
  return {
    get profile() {
      return state.profile;
    },
    get runtime() {
      return state.runtime;
    },
    current,
    restore,
    save,
    cancel() {
      const { profile, runtime } = state;
      return save({
        profile: {
          ...profile,
          activeRunId: null,
          pendingRequested: false,
          nextRunAt: getNextSyncDeadline(Date.now(), profile.intervalMinutes, profile.nextRunAt),
        },
        runtime: canceledRuntime(runtime),
      });
    },
    interrupt() {
      if (state.profile.activeRunId)
        save({ runtime: { ...state.runtime, status: 'interrupted', activity: 'waiting', error: 'sync.paused' } });
    },
  };
}

export type SyncStore = ReturnType<typeof createSyncStore>;
