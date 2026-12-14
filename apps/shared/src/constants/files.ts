export const fileSortFields = ['name', 'size', 'date', 'type'] as const;
export type FileSort = { sort: (typeof fileSortFields)[number]; order: 1 | -1 };

type SortableFile = {
  name: string;
  uri: string;
  groupId: string;
  serverId?: string;
  isDirectory: boolean;
  size?: number;
  modificationTime?: Date | string;
  type?: string;
};

// Locale defaults can differ between a server and the device merging its pages.
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const fileComparator =
  ({ sort, order }: FileSort) =>
  (a: SortableFile, b: SortableFile) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    let difference = 0;
    if (sort === 'size') difference = (a.size ?? 0) - (b.size ?? 0);
    if (sort === 'date') difference = +new Date(a.modificationTime ?? 0) - +new Date(b.modificationTime ?? 0);
    if (sort === 'type' && !a.isDirectory) difference = compareText(a.type ?? '', b.type ?? '');
    const name = compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.name, b.name);
    return (
      (difference || name) * order ||
      compareText(a.groupId, b.groupId) ||
      compareText(a.uri, b.uri) ||
      compareText(a.serverId ?? '', b.serverId ?? '')
    );
  };
