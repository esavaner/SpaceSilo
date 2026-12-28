import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { ClientStatus } from '../api/_client';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';

export type PageRefresh =
  | { page: 'gallery'; refreshDeviceMedia?: () => Promise<void>; onRefreshStart?: () => void }
  | { page: 'files'; serverId?: string; refetch: () => Promise<unknown> }
  | { page: 'shelf'; shelfId: string; serverId: string | undefined }
  | { page: 'server'; serverId: string }
  | { page: 'sync'; serverId: string }
  | { page: 'backups'; serverIds: string[] }
  | { page: 'trash' | 'notes' | 'shelves' | 'shares' | 'connections' | 'notifications' };

const serverResources = new Set([
  'profile',
  'server-file-storage',
  'server-gallery-scan-status',
  'server-gallery-stats',
  'server-media-job',
  'server-has-previews',
  'server-settings',
  'trash-retention',
  'sessions',
  'users',
]);

// Several tabs can remain mounted. Only refetch active queries belonging to this view.
function matchesPage(target: PageRefresh, key: QueryKey) {
  const [resource, , param, request] = key;
  const shelfList = resource === 'shelves' && key.length === 2;
  if (resource === 'notes' && param === 'storage') return target.page === 'server';
  switch (target.page) {
    case 'gallery':
      return shelfList || resource === 'gallery' || resource === 'album-search';
    case 'trash':
    case 'notes':
      return shelfList || resource === target.page;
    case 'shelves':
      return shelfList || resource === 'shelfInvites';
    case 'shares':
    case 'notifications':
    case 'backups':
      return resource === target.page;
    case 'shelf':
      return resource === 'shelves' && param === 'detail' && request === target.shelfId;
    case 'sync':
      return shelfList;
    case 'server':
      return (
        typeof resource === 'string' && serverResources.has(resource) && (resource !== 'users' || key.length === 2)
      );
    case 'files':
    case 'connections':
      return false;
  }
}

export async function refreshPage(
  client: QueryClient,
  servers: ServerConnectionWithClient[],
  target: PageRefresh,
  onServerError: (label: string) => void
) {
  const scope = servers.filter((server) => {
    if (target.page === 'backups') return target.serverIds.includes(server.id);
    if (target.page === 'files') return !server.hidden && (!target.serverId || server.id === target.serverId);
    if ('serverId' in target) return !target.serverId || server.id === target.serverId;
    return target.page === 'connections' || !server.hidden;
  });
  const ids = new Set(scope.map((server) => server.id));
  await Promise.all([
    target.page === 'files'
      ? target.refetch()
      : client.refetchQueries({
          type: 'active',
          predicate: ({ queryKey }) => {
            const id = queryKey[1];
            const inScope = id === null ? target.page === 'shelf' : typeof id === 'string' && ids.has(id);
            return inScope && matchesPage(target, queryKey);
          },
        }),
    target.page === 'gallery' && target.refreshDeviceMedia?.(),
    ...scope.map(async ({ id, label, client: server }) => {
      try {
        if (server.status === ClientStatus.ERROR) {
          if (!(await server.reconnect())) onServerError(label);
        } else if (server.status === ClientStatus.LOGGED_IN) {
          await client.fetchQuery({
            queryKey: ['server-state', id],
            queryFn: () => server.serverState.get(),
            // A local server may be reachable even when the browser reports no Internet.
            networkMode: 'always',
            staleTime: 0,
            retry: false,
          });
        }
      } catch {
        onServerError(label);
      }
    }),
  ]);
}
