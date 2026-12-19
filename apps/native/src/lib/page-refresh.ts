import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { ClientStatus } from '../api/_client';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';

export type PageRefresh =
  | { page: 'gallery'; refreshDeviceMedia?: () => Promise<void>; onRefreshStart?: () => void }
  | { page: 'files'; serverId?: string; refetch: () => Promise<unknown> }
  | { page: 'group'; groupId: string; serverId: string | undefined }
  | { page: 'server'; serverId: string; refreshFileStorage?: () => Promise<void> }
  | { page: 'sync'; serverId: string }
  | { page: 'backups'; serverIds: string[] }
  | { page: 'trash' | 'notes' | 'groups' | 'shares' | 'connections' | 'notifications' };

const serverResources = new Set([
  'profile',
  'server-gallery-scan-status',
  'server-gallery-stats',
  'server-media-job',
  'server-has-previews',
  'server-settings',
  'sessions',
  'users',
]);

// Several tabs can remain mounted. Only refetch active queries belonging to this view.
function matchesPage(target: PageRefresh, key: QueryKey) {
  const [resource, , param, request] = key;
  const groupList = resource === 'groups' && key.length === 2;
  switch (target.page) {
    case 'gallery':
      return groupList || resource === 'gallery' || resource === 'album-search';
    case 'trash':
      return groupList || resource === 'trash';
    case 'notes':
      return groupList || resource === 'notes';
    case 'groups':
      return groupList || resource === 'groupInvites';
    case 'shares':
      return resource === 'shares';
    case 'notifications':
      return resource === 'notifications';
    case 'group':
      return resource === 'groups' && param === 'detail' && request === target.groupId;
    case 'sync':
      return groupList;
    case 'backups':
      return resource === 'backups';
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
            const inScope = id === null ? target.page === 'group' : typeof id === 'string' && ids.has(id);
            return inScope && matchesPage(target, queryKey);
          },
        }),
    target.page === 'gallery' && target.refreshDeviceMedia?.(),
    target.page === 'server' && target.refreshFileStorage?.(),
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
