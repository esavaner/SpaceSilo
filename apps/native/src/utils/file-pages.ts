import { mergePages, type PageSource } from './merge-pages';
import { fileComparator, type FileEntryResponse, type FileSort } from '@repo/shared/common';

export const FILE_PAGE_SIZE = 60;
export type FileListItem = FileEntryResponse & { serverId: string };
export const fileParentPath = (uri: string) => uri.substring(0, uri.lastIndexOf('/'));
export const getFileKey = (item: Pick<FileListItem, 'uri' | 'shelfId' | 'serverId'>) =>
  `${item.serverId}:${item.shelfId}:${item.uri}`;

export function mergeFilePages(sources: PageSource<FileListItem>[], sort: FileSort) {
  return mergePages(sources, FILE_PAGE_SIZE, fileComparator(sort), getFileKey);
}

// React Query preserves unchanged page arrays even when selection or fetch
// progress causes the pane to render with new source wrappers.
export function createFilePageMerger(sort: FileSort) {
  let previous: PageSource<FileListItem>[] = [];
  let result = mergeFilePages(previous, sort);
  return (sources: PageSource<FileListItem>[]) => {
    const unchanged =
      sources.length === previous.length &&
      sources.every(({ serverId, isError, pages }, i) => {
        const last = previous[i];
        return (
          serverId === last.serverId &&
          isError === last.isError &&
          pages.length === last.pages.length &&
          pages.every((page, j) => page === last.pages[j])
        );
      });
    if (!unchanged) {
      result = mergeFilePages(sources, sort);
      previous = sources;
    }
    return result;
  };
}
