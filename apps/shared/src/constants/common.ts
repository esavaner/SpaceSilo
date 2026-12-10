export const uniqueIds = (ids?: readonly string[]) => [...new Set((ids ?? []).filter(Boolean))];

type DatedItem = {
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
