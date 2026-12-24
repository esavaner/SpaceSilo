import { mergePages } from '../utils/merge-pages';
import type { GroupListItem } from './useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import { compareNewest, NOTE_PAGE_SIZE, type NoteResponse } from '@repo/shared/common';
import { sortedGroupIds } from '../utils/list-state';
import { useDebouncedQuery, useServerPaging, useServerQueries } from './useServerQueries';

export type NoteListItem = NoteResponse & {
  serverId: string;
};

const compareNotes = (left: NoteListItem, right: NoteListItem) =>
  Number(right.pinned) - Number(left.pinned) ||
  +new Date(right.updatedAt) - +new Date(left.updatedAt) ||
  compareNewest(left, right);

export const useNoteList = (enabled: boolean, groups: GroupListItem[], input: string) => {
  const { filteredServers } = useServerContext();
  const { query, pending } = useDebouncedQuery(input, 300);

  const groupIds = sortedGroupIds(groups);
  const servers = filteredServers.filter((server) => groupIds.has(server.id));
  const scope = JSON.stringify([
    query,
    servers.map((server) => [server.id, server.client.account?.id, groupIds.get(server.id)!]),
  ]);
  const { pageCount, loadPage } = useServerPaging(scope);
  const { sources, isFetching, errors } = useServerQueries({
    resource: 'notes',
    enabled,
    servers,
    params: (server) => [server.client.account?.id, groupIds.get(server.id)!, query, server.label],
    pageCount,
    queryFn: (server, page) =>
      server.client.notes.findAll({
        groupIds: groupIds.get(server.id)!,
        query: server.label.toLowerCase().includes(query.toLowerCase()) ? undefined : query,
        skip: page * NOTE_PAGE_SIZE,
        take: NOTE_PAGE_SIZE + 1,
      }),
  });
  const { items, next } = mergePages(sources, NOTE_PAGE_SIZE, compareNotes, (note) => note.serverId + ':' + note.id);
  return {
    notes: items,
    isNotesFetching: isFetching || pending,
    noteErrors: errors,
    loadMore: next ? () => loadPage(next) : undefined,
  };
};
