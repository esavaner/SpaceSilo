import { useState } from 'react';
import { canEditShelf, compareShelves, getShelfKey, useShelfList, type ShelfListItem } from './useShelfList';
import { useServerContext } from '@/providers/ServerProvider';
import type { FileFolder } from './useFileList';
import type { ShelfLocation } from '@/utils/shelf-transfers';

export type DestinationOptions = {
  folder?: FileFolder;
  initialShelfId?: string;
  initialServerId?: string;
  deviceMedia?: boolean;
};

type Editor = { current?: ShelfLocation; shelves?: ShelfListItem[] };

export function useShelfDestination({
  current,
  shelves: editorShelves,
  folder,
  initialShelfId,
  initialServerId,
  deviceMedia = false,
}: DestinationOptions & Editor = {}) {
  const { servers, filteredServers, defaultDestination } = useServerContext();
  // Existing content and folders stay on their original server. New items can target hidden connections.
  const availableServers = folder ? filteredServers.filter((server) => server.id === folder.serverId) : servers;
  const { shelves, shelfErrors, isShelvesLoading } = useShelfList({
    serverId: current?.serverId,
    serverScope: current ? undefined : availableServers,
  });
  const fallback = folder?.serverId ?? defaultDestination?.id ?? availableServers[0]?.id ?? '';
  const [requestedServerId, selectServer] = useState(current?.serverId ?? initialServerId ?? fallback);
  const selectedServerId =
    current?.serverId ??
    (availableServers.some((server) => server.id === requestedServerId) ? requestedServerId : fallback);
  const selectedServer = availableServers.find((server) => server.id === selectedServerId) ?? null;
  const serverShelves = (current ? (editorShelves ?? []) : shelves)
    .filter(
      (shelf) =>
        shelf.serverId === selectedServerId &&
        canEditShelf(shelf) &&
        (!deviceMedia || shelf.personal) &&
        (!folder || (shelf.id === folder.shelfId && !shelfErrors.length))
    )
    .sort(compareShelves);
  const initialShelf = current ?? (editorShelves && serverShelves[0]);
  const [key, selectShelf] = useState(() => (initialShelf ? getShelfKey(initialShelf) : ''));
  const targetShelf = deviceMedia
    ? (serverShelves[0] ?? null)
    : (serverShelves.find((shelf) => getShelfKey(shelf) === key) ??
      serverShelves.find((shelf) => shelf.id === initialShelfId) ??
      serverShelves[0] ??
      null);

  return {
    availableServers: current ? [] : availableServers,
    selectedServer,
    selectedServerId,
    selectServer,
    serverShelves,
    targetShelf,
    selectShelf,
    shelfErrors,
    isShelvesLoading,
  };
}
