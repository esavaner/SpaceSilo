import { isRecord } from '@repo/shared/common';
import { z } from 'zod';
import { createId } from './common';

export type DeviceMediaSyncRunStatus =
  'idle' | 'delayed' | 'waiting' | 'retrying' | 'interrupted' | 'running' | 'complete' | 'failed' | 'canceled';

export type SyncRunSummary = ReturnType<typeof createEmptySyncRunSummary>;
export type DeviceMediaSyncScope = { id: string; mapping: SyncMapping | null };
export const DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID = 'library';
const DEFAULT_SYNC_INTERVAL_MINUTES = 1440;

export const createEmptySyncRunSummary = () => ({
  uploaded: 0,
  deduplicated: 0,
  collisionsKept: 0,
  collisionsSkipped: 0,
  failed: 0,
  attention: 0,
  excluded: 0,
  canceled: 0,
  pending: 0,
  uncertain: 0,
  unavailable: 0,
  unsupported: 0,
  incompleteScopes: 0,
  missingPlacements: 0,
});

const normalizeCount = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

const normalizeSummary = (value: Record<string, unknown>): SyncRunSummary => {
  const summary = createEmptySyncRunSummary();
  for (const key of Object.keys(summary) as (keyof SyncRunSummary)[]) summary[key] = normalizeCount(value[key]);
  return summary;
};

const positiveInteger = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
const timestamp = z.number().nullable().catch(null);
const id = z.string().regex(/\S/);
const mapping = z.object({
  id,
  sourceAlbumId: id,
  sourceAlbumTitle: z.string(),
  targetAlbumId: id,
  targetAlbumName: z.string(),
  status: z.enum(['healthy', 'attention', 'disabled', 'pending']).catch('pending'),
  lastError: z.string().nullable().catch(null),
});

const profile = z
  .object({
    version: z.literal(1),
    serverId: z.string(),
    accountId: z.string(),
    syncReviewId: id.optional(),
    personalShelfId: z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
    enabled: z.boolean(),
    intervalMinutes: z.transform((value) => positiveInteger(value, DEFAULT_SYNC_INTERVAL_MINUTES)),
    wifiOnly: z
      .boolean()
      .nullish()
      .transform((value) => value ?? true),
    chargingOnly: z
      .boolean()
      .nullish()
      .transform((value) => value ?? false),
    collisionPolicy: z
      .enum(['rename', 'skip'])
      .nullish()
      .transform((value) => value ?? 'rename'),
    mappings: z.array(mapping),
    revision: z.transform((value) => positiveInteger(value, 1)),
    nextRunAt: timestamp,
    lastRunAt: timestamp,
    pendingRequested: z.transform((value) => value === true),
    activeRunId: id.nullable().catch(null),
    lastResult: z.transform((value) => (isRecord(value) ? normalizeSummary(value) : null)),
  })
  .refine(({ enabled, serverId, accountId }) => !enabled || !!(serverId.trim() && accountId.trim()));

export type DeviceMediaSyncProfile = z.infer<typeof profile>;
type SyncMapping = DeviceMediaSyncProfile['mappings'][number];
export type SyncMappingInput = Pick<
  SyncMapping,
  'sourceAlbumId' | 'sourceAlbumTitle' | 'targetAlbumId' | 'targetAlbumName'
>;

export const createSyncMapping = (input: SyncMappingInput & { status?: SyncMapping['status'] }): SyncMapping => ({
  ...input,
  id: createId(),
  status: input.status ?? 'pending',
  lastError: null,
});

export const createDefaultSyncProfile = (bindings?: {
  serverId: string;
  accountId: string;
  personalShelfId?: string | null;
}): DeviceMediaSyncProfile =>
  profile.parse({
    version: 1,
    serverId: bindings?.serverId ?? '',
    accountId: bindings?.accountId ?? '',
    personalShelfId: bindings?.personalShelfId,
    enabled: false,
    mappings: [],
  });

export function parsePersistedSyncProfile(value: unknown): DeviceMediaSyncProfile | null {
  try {
    return profile.parse(typeof value === 'string' ? JSON.parse(value) : value);
  } catch {
    return null;
  }
}

export const serializeSyncProfile = (value: DeviceMediaSyncProfile) => JSON.stringify(profile.parse(value));

export const canEnableDeviceMediaSync = (profile: DeviceMediaSyncProfile) =>
  Boolean(profile.serverId && profile.accountId && profile.personalShelfId);

export const syncDeadlineReached = ({ nextRunAt }: DeviceMediaSyncProfile) =>
  nextRunAt !== null && nextRunAt <= Date.now();

export const getNextSyncDeadline = (now: number, intervalMinutes: number, due: number | null = null) => {
  const intervalMs = positiveInteger(intervalMinutes, DEFAULT_SYNC_INTERVAL_MINUTES) * 60_000;
  if (due === null) return now + intervalMs;
  if (now < due) return due;
  return due + (Math.floor((now - due) / intervalMs) + 1) * intervalMs;
};

export const startSyncRun = (profile: DeviceMediaSyncProfile, runId: string, now: number, startedAt: number | null) => {
  const resumed = profile.activeRunId === runId;
  return {
    ...profile,
    activeRunId: runId,
    lastRunAt: resumed ? (startedAt ?? profile.lastRunAt ?? now) : now,
    pendingRequested: false,
    nextRunAt:
      resumed && profile.nextRunAt !== null
        ? profile.nextRunAt
        : getNextSyncDeadline(now, profile.intervalMinutes, profile.nextRunAt),
  };
};

export const bumpSyncProfileRevision = (profile: DeviceMediaSyncProfile): DeviceMediaSyncProfile => ({
  ...profile,
  revision: profile.revision + 1,
});
