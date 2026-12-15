import { useEffect, useState } from 'react';
import { mergePages } from '../utils/merge-pages';
import type { GroupListItem } from './useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import { type NoteResponse } from '@repo/shared/common';
import { useServerQueries } from './useServerQueries';

export type NoteListItem = NoteResponse & {
  serverId: string;
};

const compareNotes = (left: NoteListItem, right: NoteListItem) => {
  const pinned = Number(right.pinned) - Number(left.pinned);
  if (pinned !== 0) return pinned;
  const updated = +new Date(right.updatedAt) - +new Date(left.updatedAt);
  if (updated !== 0) return updated;
  const created = +new Date(right.createdAt) - +new Date(left.createdAt);
  return created === 0 ? right.id.localeCompare(left.id) : created;
};

const pageSize = 40;

export const useNoteList = (enabled: boolean, groups: GroupListItem[], input: string) => {
  const { filteredServers } = useServerContext();
  const [query, setQuery] = useState('');
  const search = input.trim();
  useEffect(() => {
    const timeout = setTimeout(() => setQuery(search), search ? 300 : 0);
    return () => clearTimeout(timeout);
  }, [search]);

  const groupIds = (serverId: string) =>
    groups
      .filter((group) => group.serverId === serverId)
      .map((group) => group.id)
      .sort();
  const servers = filteredServers.filter((server) => groupIds(server.id).length);
  const scope = JSON.stringify([
    query,
    servers.map((server) => [server.id, server.client.account?.id, groupIds(server.id)]),
  ]);
  const [paging, setPaging] = useState<{ scope: string; counts: Record<string, number> }>({ scope, counts: {} });
  const counts = paging.scope === scope ? paging.counts : {};
  const { sources, isFetching, errors } = useServerQueries({
    resource: 'notes',
    enabled,
    servers,
    params: (server) => [server.client.account?.id, groupIds(server.id), query, server.label],
    pageCount: (server) => counts[server.id] ?? 1,
    queryFn: (server, page) =>
      server.client.notes.findAll({
        groupIds: groupIds(server.id),
        query: server.label.toLowerCase().includes(query.toLowerCase()) ? undefined : query,
        skip: page * pageSize,
        take: pageSize + 1,
      }),
  });
  const { items, next } = mergePages(sources, pageSize, compareNotes, (note) => note.serverId + ':' + note.id);
  return {
    notes: items,
    isNotesFetching: isFetching || search !== query,
    noteErrors: errors,
    loadMore: next ? () => setPaging({ scope, counts: { ...counts, [next.serverId]: next.page + 1 } }) : undefined,
  };
};
