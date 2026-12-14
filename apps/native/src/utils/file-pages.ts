import { fileComparator, type FileEntryResponse, type FileSort } from '@repo/shared/common';

export const FILE_PAGE_SIZE = 60;
export type FileListItem = FileEntryResponse & { serverId: string };
export const getFileKey = (item: Pick<FileListItem, 'uri' | 'groupId' | 'serverId'>) =>
  `${item.serverId}:${item.groupId}:${item.uri}`;

type FileSource = {
  serverId: string;
  pages: (FileListItem[] | undefined)[];
  isError: boolean;
};

/** Each page requests one extra row to distinguish an exact final page. */
export function mergeFilePages(sources: FileSource[], sort: FileSort) {
  const compare = fileComparator(sort);
  const loaded = new Map<string, FileListItem>();
  let boundary: FileListItem | undefined;
  let nextPage: number | undefined;

  for (const source of sources) {
    for (const [index, page] of source.pages.entries()) {
      if (!page) break;
      for (const item of page.slice(0, FILE_PAGE_SIZE)) loaded.set(getFileKey(item), item);
      if (page.length <= FILE_PAGE_SIZE) break;
      if (source.isError || source.pages[index + 1]) continue;

      // Only publish rows that cannot be preceded by an unseen row. A failed
      // server keeps its loaded rows but never holds back the healthy servers.
      const last = page[FILE_PAGE_SIZE - 1];
      if (!boundary || compare(last, boundary) < 0) {
        boundary = last;
        nextPage = index + 1 === source.pages.length ? index + 1 : undefined;
      }
    }
  }

  return {
    items: [...loaded.values()].filter((item) => !boundary || compare(item, boundary) <= 0).sort(compare),
    next: boundary && nextPage ? { serverId: boundary.serverId, page: nextPage } : undefined,
  };
}
