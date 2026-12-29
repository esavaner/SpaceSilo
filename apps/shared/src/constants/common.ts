import type { ShelfAccessLevel, Role } from '../prisma/generated/enums';

export const ACTIVITY_HISTORY_LIMIT = 50;
export const NOTE_PAGE_SIZE = 40;
export const TRASH_PAGE_SIZE = 10;
export const MAX_TRASH_RETENTION_DAYS = 3650;
export const DAY_MS = 86_400_000;

export const trashSectionByKind = { photo: 'photos', album: 'photos', file: 'files', note: 'notes' } as const;
export type TrashKind = keyof typeof trashSectionByKind;
export type TrashSection = (typeof trashSectionByKind)[TrashKind];
export const trashActions = ['restore', 'purge'] as const;
export type TrashAction = (typeof trashActions)[number];

export const requiredTrashAccess = (kind: TrashKind, action: TrashAction) =>
  action === 'purge' && kind !== 'file' ? 'admin' : 'edit';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const uniqueIds = (ids?: readonly string[]) => [...new Set((ids ?? []).filter(Boolean))];

export function appendToGroup<K, T>(groups: Map<K, T[]>, key: K, item: T) {
  const group = groups.get(key);
  if (group) group.push(item);
  else groups.set(key, [item]);
}

// Keep grouping available on clients without Map.groupBy.
export function groupBy<T, K>(items: Iterable<T>, key: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) appendToGroup(groups, key(item), item);
  return groups;
}

export const SHA256_HEX = /^[a-f0-9]{64}$/;
export const BASE64URL_32_BYTES = /^[\w-]{43}$/;
export const isSha256 = (value: unknown): value is string => typeof value === 'string' && SHA256_HEX.test(value);

// bcrypt ignores input after the first 72 UTF-8 bytes.
export const MAX_PASSWORD_BYTES = 72;
export const fitsPasswordLimit = (value: string) => new TextEncoder().encode(value).length <= MAX_PASSWORD_BYTES;

// Match the database's C collation for IDs and keep page order independent of the device locale.
export const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type DatedItem = {
  id: string;
  capturedAt?: Date | string | null;
  createdAt: Date | string;
};

export const compareDates = (a: DatedItem, b: DatedItem) =>
  +new Date(b.capturedAt ?? b.createdAt) - +new Date(a.capturedAt ?? a.createdAt);

export const compareNewest = (a: DatedItem, b: DatedItem) => compareDates(a, b) || b.id.localeCompare(a.id);

export const sanitizeServerKey = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');

// Server addresses are stored and reused as the base for API requests and shared links.
export function parseServerBaseUrl(value: string) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.hostname.startsWith('-')) return;
    if (url.username || url.password || /[?#]/.test(value)) return;
    return url.href.replace(/\/+$/, '');
  } catch {
    return;
  }
}

// A bare hostname can include a numeric port. Leave other schemes intact for validation.
export function normalizeServerUrl(value: string) {
  const trimmed = value.trim();
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed);
  if (!trimmed || (hasScheme && !/^https?:\/\//i.test(trimmed))) return trimmed;
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  return parseServerBaseUrl(candidate) ?? candidate;
}

export const serverWideRoles: readonly Role[] = ['owner', 'admin'];
export const hasServerWideAccess = (role?: Role) => role !== undefined && serverWideRoles.includes(role);

// Account administration excludes the owner. Profile edits use separate rules.
export const canManageAccount = (caller: Role, target: Role) =>
  target !== 'owner' && (caller === 'owner' || (caller === 'admin' && target === 'user'));

export type ShelfAccessRequirement = ShelfAccessLevel | 'owner';
const accessRank: Record<ShelfAccessRequirement, number> = { read: 1, edit: 2, admin: 3, owner: 4 };

export const effectiveShelfAccess = (
  role: Role | undefined,
  userId: string | undefined,
  ownerId: string,
  membership: ShelfAccessLevel | undefined
): ShelfAccessRequirement | undefined => (hasServerWideAccess(role) || userId === ownerId ? 'owner' : membership);

export const hasShelfAccess = (access: ShelfAccessRequirement, required: ShelfAccessRequirement) =>
  accessRank[access] >= accessRank[required];
