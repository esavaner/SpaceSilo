import { useServerContext } from '@/providers/ServerProvider';
import { type NoteResponse } from '@repo/shared/common';
import { useServerQueries } from './useServerQueries';

export type NoteListItem = NoteResponse & {
  serverId: string;
};

const compareNotes = (left: NoteListItem, right: NoteListItem) => {
  const pinnedDifference = Number(right.pinned) - Number(left.pinned);

  if (pinnedDifference !== 0) {
    return pinnedDifference;
  }

  const updatedDifference = +new Date(right.updatedAt) - +new Date(left.updatedAt);

  if (updatedDifference !== 0) {
    return updatedDifference;
  }

  const createdDifference = +new Date(right.createdAt) - +new Date(left.createdAt);

  if (createdDifference !== 0) {
    return createdDifference;
  }

  return right.id.localeCompare(left.id);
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
