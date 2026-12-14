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

export const useNoteList = (enabled: boolean) => {
  const { filteredServers } = useServerContext();

  const {
    data,
    isFetching: isNotesFetching,
    errors: noteErrors,
  } = useServerQueries({
    resource: 'notes',
    enabled,
    servers: filteredServers,
    queryFn: (server) => server.client.notes.findAll(),
  });

  return {
    notes: [...data].sort(compareNotes),
    isNotesFetching,
    noteErrors,
  };
};
