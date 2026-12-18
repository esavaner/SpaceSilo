import type { GroupAccessLevel, Role } from '../prisma/generated/enums';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const uniqueIds = (ids?: readonly string[]) => [...new Set((ids ?? []).filter(Boolean))];

// Match the database's C collation for IDs and keep page order independent of the device locale.
export const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type DatedItem = {
  id: string;
  capturedAt?: Date | string | null;
  createdAt: Date | string;
};

// Newest first; ties broken by id so paging stays stable.
export const compareNewest = (left: DatedItem, right: DatedItem) =>
  +new Date(right.capturedAt ?? right.createdAt) - +new Date(left.capturedAt ?? left.createdAt) ||
  right.id.localeCompare(left.id);

export const sanitizeServerKey = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');

export const hasServerWideAccess = (role?: Role) => role === 'owner' || role === 'admin';

export type GroupAccessRequirement = GroupAccessLevel | 'owner';
const accessRank: Record<GroupAccessRequirement, number> = { read: 1, edit: 2, admin: 3, owner: 4 };

export const hasGroupAccess = (access: GroupAccessRequirement, required: GroupAccessRequirement) =>
  accessRank[access] >= accessRank[required];
