export type SyncCollisionPolicy = 'rename' | 'skip';
export type DeviceMediaSyncMappingHealth = 'healthy' | 'attention' | 'disabled' | 'pending';
export type DeviceMediaSyncRunStatus =
  'idle' | 'delayed' | 'waiting' | 'retrying' | 'interrupted' | 'running' | 'complete' | 'failed' | 'canceled';

export type SyncMapping = {
  id: string;
  sourceAlbumId: string;
  sourceAlbumTitle: string;
  targetAlbumId: string;
  targetAlbumName: string;
  revision: number;
  status: DeviceMediaSyncMappingHealth;
  lastError: string | null;
  lastVerifiedAt: number | null;
};

export type SyncRunSummary = {
  uploaded: number;
  deduplicated: number;
  collisionsKept: number;
  collisionsSkipped: number;
  failed: number;
  attention: number;
  excluded: number;
  canceled: number;
  pending: number;
  uncertain: number;
  unavailable: number;
  unsupported: number;
  incompleteScopes: number;
  missingPlacements: number;
};

export type DeviceMediaSyncProfile = {
  version: 1;
  serverId: string;
  accountId: string;
  personalGroupId?: string | null;
  enabled: boolean;
  intervalMinutes: number;
  wifiOnly: boolean;
  chargingOnly: boolean;
  collisionPolicy: SyncCollisionPolicy;
  mappings: SyncMapping[];
  revision: number;
  nextRunAt: number | null;
  lastRunAt: number | null;
  pendingRequested: boolean;
  activeRunId: string | null;
  lastResult: SyncRunSummary | null;
};

export type DeviceMediaSyncScope = {
  id: string;
  mapping: SyncMapping | null;
};

export type SyncVerification = {
  completeScope: boolean;
  requiredComponentsVerified: boolean;
  placementResolved: boolean;
  unavailable?: boolean;
  unavailableSource?: boolean;
  unavailableTarget?: boolean;
  unavailablePermission?: boolean;
  unavailableSession?: boolean;
  excluded?: boolean;
  missing?: boolean;
  skipped?: boolean;
  trash?: boolean;
  trashed?: boolean;
  purged?: boolean;
  unknown?: boolean;
  crossGroupPlacement?: boolean;
  incomplete?: boolean;
  incompleteScope?: boolean;
  unresolvedPlacement?: boolean;
  narrowedPermission?: boolean;
  running?: boolean;
  waiting?: boolean;
  interrupted?: boolean;
  delayed?: boolean;
  disabled?: boolean;
  firstVerification?: boolean;
};

export const DEFAULT_SYNC_INTERVAL_MINUTES = 1440;
export const DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID = 'library';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stableString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

const positiveInteger = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;

const normalizeTimestamp = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

export const createEmptySyncRunSummary = (): SyncRunSummary => ({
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

const normalizeSummary = (value: unknown): SyncRunSummary => {
  if (!isRecord(value)) return createEmptySyncRunSummary();
  return {
    uploaded: normalizeCount(value.uploaded),
    deduplicated: normalizeCount(value.deduplicated),
    collisionsKept: normalizeCount(value.collisionsKept),
    collisionsSkipped: normalizeCount(value.collisionsSkipped),
    failed: normalizeCount(value.failed),
    attention: normalizeCount(value.attention),
    excluded: normalizeCount(value.excluded),
    canceled: normalizeCount(value.canceled),
    pending: normalizeCount(value.pending),
    uncertain: normalizeCount(value.uncertain),
    unavailable: normalizeCount(value.unavailable),
    unsupported: normalizeCount(value.unsupported),
    incompleteScopes: normalizeCount(value.incompleteScopes),
    missingPlacements: normalizeCount(value.missingPlacements),
  };
};

export const accumulateSyncRunSummary = (
  current: SyncRunSummary | null | undefined,
  update: Partial<SyncRunSummary> | null | undefined
): SyncRunSummary => {
  const base = normalizeSummary(current);
  const increment = normalizeSummary(update);
  return {
    uploaded: base.uploaded + increment.uploaded,
    deduplicated: base.deduplicated + increment.deduplicated,
    collisionsKept: base.collisionsKept + increment.collisionsKept,
    collisionsSkipped: base.collisionsSkipped + increment.collisionsSkipped,
    failed: base.failed + increment.failed,
    attention: base.attention + increment.attention,
    excluded: base.excluded + increment.excluded,
    canceled: base.canceled + increment.canceled,
    pending: base.pending + increment.pending,
    uncertain: base.uncertain + increment.uncertain,
    unavailable: base.unavailable + increment.unavailable,
    unsupported: base.unsupported + increment.unsupported,
    incompleteScopes: base.incompleteScopes + increment.incompleteScopes,
    missingPlacements: base.missingPlacements + increment.missingPlacements,
  };
};

export const createSyncMapping = (
  input: {
    sourceAlbumId: string;
    sourceAlbumTitle: string;
    targetAlbumId: string;
    targetAlbumName: string;
    status?: DeviceMediaSyncMappingHealth;
  },
  revision = 1
): SyncMapping => ({
  id:
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `sync-mapping-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
  sourceAlbumId: input.sourceAlbumId,
  sourceAlbumTitle: input.sourceAlbumTitle,
  targetAlbumId: input.targetAlbumId,
  targetAlbumName: input.targetAlbumName,
  revision,
  status: input.status ?? 'pending',
  lastError: null,
  lastVerifiedAt: null,
});

export const createDefaultSyncProfile = (bindings?: {
  serverId: string;
  accountId: string;
  personalGroupId?: string | null;
}): DeviceMediaSyncProfile => ({
  version: 1,
  serverId: bindings?.serverId ?? '',
  accountId: bindings?.accountId ?? '',
  ...(bindings?.personalGroupId != null ? { personalGroupId: bindings.personalGroupId } : {}),
  enabled: false,
  intervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES,
  wifiOnly: true,
  chargingOnly: false,
  collisionPolicy: 'rename',
  mappings: [],
  revision: 1,
  nextRunAt: null,
  lastRunAt: null,
  pendingRequested: false,
  activeRunId: null,
  lastResult: null,
});

export const getDeviceMediaSyncScopes = (mappings: SyncMapping[]): DeviceMediaSyncScope[] => [
  { id: DEVICE_MEDIA_SYNC_LIBRARY_SCOPE_ID, mapping: null },
  ...mappings.map((mapping) => ({ id: mapping.id, mapping })),
];

export const canEnableDeviceMediaSync = (profile: DeviceMediaSyncProfile) =>
  Boolean(profile.serverId && profile.accountId && profile.personalGroupId);

export const canRemoveDeviceMediaSyncMapping = (enabled: boolean, status: DeviceMediaSyncMappingHealth) =>
  !enabled || status === 'attention';

export const getNextSyncDeadline = (
  savedAt: number | Date | string,
  intervalMinutes = DEFAULT_SYNC_INTERVAL_MINUTES
) => {
  const timestamp = normalizeTimestamp(savedAt instanceof Date ? savedAt.getTime() : savedAt);
  if (timestamp === null) return null;
  return timestamp + positiveInteger(intervalMinutes, DEFAULT_SYNC_INTERVAL_MINUTES) * 60_000;
};

export const advanceSyncDeadline = (
  currentDue: number | Date | string | null | undefined,
  now: number | Date | string,
  intervalMinutes = DEFAULT_SYNC_INTERVAL_MINUTES
) => {
  const intervalMs = positiveInteger(intervalMinutes, DEFAULT_SYNC_INTERVAL_MINUTES) * 60_000;
  const due = normalizeTimestamp(currentDue instanceof Date ? currentDue.getTime() : currentDue);
  const timestamp = normalizeTimestamp(now instanceof Date ? now.getTime() : now);
  if (timestamp === null) return { nextRunAt: due ?? 0, pendingRequested: false };
  if (due === null) return { nextRunAt: timestamp + intervalMs, pendingRequested: false };
  if (timestamp < due) return { nextRunAt: due, pendingRequested: false };
  return {
    nextRunAt: due + (Math.floor((timestamp - due) / intervalMs) + 1) * intervalMs,
    pendingRequested: true,
  };
};

export const coalesceSyncRequest = <T extends { pendingRequested?: boolean }>(
  profile: T
): T & { pendingRequested: true } => ({ ...profile, pendingRequested: true });

export const startSyncRun = (profile: DeviceMediaSyncProfile, runId: string, now: number, startedAt: number | null) => {
  const resumed = profile.activeRunId === runId;
  const advanced =
    !resumed && profile.nextRunAt && profile.nextRunAt <= now
      ? advanceSyncDeadline(profile.nextRunAt, now, profile.intervalMinutes)
      : null;
  return {
    ...profile,
    activeRunId: runId,
    lastRunAt: resumed ? (startedAt ?? profile.lastRunAt ?? now) : now,
    pendingRequested: false,
    nextRunAt: advanced?.nextRunAt ?? profile.nextRunAt ?? getNextSyncDeadline(now, profile.intervalMinutes),
  };
};

export const bumpSyncProfileRevision = <T extends DeviceMediaSyncProfile>(profile: T): T => {
  const revision = profile.revision + 1;
  return {
    ...profile,
    revision,
    mappings: profile.mappings.map((mapping) => ({ ...mapping, revision })),
  };
};

const mappingStatus = (value: unknown): DeviceMediaSyncMappingHealth =>
  value === 'healthy' || value === 'attention' || value === 'disabled' || value === 'pending' ? value : 'pending';

const parseMapping = (value: unknown, profileRevision: number): SyncMapping | null => {
  if (!isRecord(value)) return null;
  if (
    !stableString(value.id) ||
    !stableString(value.sourceAlbumId) ||
    typeof value.sourceAlbumTitle !== 'string' ||
    !stableString(value.targetAlbumId) ||
    typeof value.targetAlbumName !== 'string'
  ) {
    return null;
  }
  const state = isRecord(value.state) ? value.state : {};
  const lastError = value.lastError ?? state.lastError;
  return {
    id: value.id,
    sourceAlbumId: value.sourceAlbumId,
    sourceAlbumTitle: value.sourceAlbumTitle,
    targetAlbumId: value.targetAlbumId,
    targetAlbumName: value.targetAlbumName,
    revision: positiveInteger(value.revision ?? state.revision, profileRevision),
    status: mappingStatus(value.status ?? state.status),
    lastError: typeof lastError === 'string' ? lastError : null,
    lastVerifiedAt: normalizeTimestamp(value.lastVerifiedAt ?? state.lastVerifiedAt),
  };
};

export const parsePersistedSyncProfile = (value: unknown): DeviceMediaSyncProfile | null => {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    typeof parsed.serverId !== 'string' ||
    typeof parsed.accountId !== 'string' ||
    typeof parsed.enabled !== 'boolean' ||
    !Array.isArray(parsed.mappings)
  ) {
    return null;
  }
  if (parsed.enabled && (!stableString(parsed.serverId) || !stableString(parsed.accountId))) {
    return null;
  }
  if (parsed.personalGroupId != null && typeof parsed.personalGroupId !== 'string') {
    return null;
  }
  if (parsed.wifiOnly != null && typeof parsed.wifiOnly !== 'boolean') {
    return null;
  }
  if (parsed.chargingOnly != null && typeof parsed.chargingOnly !== 'boolean') {
    return null;
  }

  const intervalMinutes = positiveInteger(parsed.intervalMinutes, DEFAULT_SYNC_INTERVAL_MINUTES);
  if (parsed.collisionPolicy != null && parsed.collisionPolicy !== 'rename' && parsed.collisionPolicy !== 'skip') {
    return null;
  }
  const revision = positiveInteger(parsed.revision, 1);
  const mappings = parsed.mappings.map((mapping) => parseMapping(mapping, revision));
  if (mappings.some((mapping) => mapping === null)) return null;

  return {
    version: 1,
    serverId: parsed.serverId,
    accountId: parsed.accountId,
    ...(typeof parsed.personalGroupId === 'string' ? { personalGroupId: parsed.personalGroupId } : {}),
    enabled: parsed.enabled,
    intervalMinutes,
    wifiOnly: typeof parsed.wifiOnly === 'boolean' ? parsed.wifiOnly : true,
    chargingOnly: parsed.chargingOnly === true,
    collisionPolicy: parsed.collisionPolicy === 'skip' ? 'skip' : 'rename',
    mappings: mappings as SyncMapping[],
    revision,
    nextRunAt: normalizeTimestamp(parsed.nextRunAt),
    lastRunAt: normalizeTimestamp(parsed.lastRunAt),
    pendingRequested: parsed.pendingRequested === true,
    activeRunId: stableString(parsed.activeRunId) ? parsed.activeRunId : null,
    lastResult: isRecord(parsed.lastResult) ? normalizeSummary(parsed.lastResult) : null,
  };
};

export const serialize = (profile: DeviceMediaSyncProfile) => {
  const normalized = parsePersistedSyncProfile(profile);
  if (!normalized) throw new TypeError('Cannot serialize an invalid sync profile');
  return JSON.stringify(normalized);
};

export const serializeSyncProfile = serialize;

export const resolveSyncMappingHealth = (
  verification: SyncVerification | null | undefined,
  runStatus?: DeviceMediaSyncRunStatus
): DeviceMediaSyncMappingHealth => {
  if (verification?.disabled || verification?.delayed || runStatus === 'delayed') return 'disabled';
  if (runStatus === 'failed' || runStatus === 'canceled') return 'attention';
  if (
    runStatus === 'running' ||
    runStatus === 'retrying' ||
    runStatus === 'waiting' ||
    runStatus === 'interrupted' ||
    verification?.running ||
    verification?.waiting ||
    verification?.interrupted ||
    verification?.firstVerification
  ) {
    return 'pending';
  }
  if (!verification) return 'attention';
  const attention =
    verification.unavailable ||
    verification.unavailableSource ||
    verification.unavailableTarget ||
    verification.unavailablePermission ||
    verification.unavailableSession ||
    verification.excluded ||
    verification.missing ||
    verification.skipped ||
    verification.trash ||
    verification.trashed ||
    verification.purged ||
    verification.unknown ||
    verification.crossGroupPlacement ||
    verification.incomplete ||
    verification.incompleteScope ||
    verification.unresolvedPlacement ||
    verification.narrowedPermission ||
    !verification.completeScope ||
    !verification.requiredComponentsVerified ||
    !verification.placementResolved;
  return attention ? 'attention' : 'healthy';
};

export const interruptRestoredRun = <T extends { status?: DeviceMediaSyncRunStatus; activeRunId?: string | null }>(
  run: T
): T & { status: DeviceMediaSyncRunStatus } =>
  run.activeRunId || run.status === 'running' || run.status === 'retrying' || run.status === 'waiting'
    ? { ...run, status: 'interrupted' }
    : { ...run, status: run.status ?? 'idle' };
