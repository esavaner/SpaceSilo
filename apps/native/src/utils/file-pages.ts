import { mergePages, type PageSource } from './merge-pages';
import { fileComparator, type FileEntryResponse, type FileSort } from '@repo/shared/common';

export const FILE_PAGE_SIZE = 60;
export type FileListItem = FileEntryResponse & { serverId: string };
export const fileParentPath = (uri: string) => uri.substring(0, uri.lastIndexOf('/'));
export const getFileKey = (item: Pick<FileListItem, 'uri' | 'groupId' | 'serverId'>) =>
  `${item.serverId}:${item.groupId}:${item.uri}`;

export function mergeFilePages(sources: PageSource<FileListItem>[], sort: FileSort) {
  return mergePages(sources, FILE_PAGE_SIZE, fileComparator(sort), getFileKey);
}
