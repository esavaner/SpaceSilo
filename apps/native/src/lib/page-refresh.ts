import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { ClientStatus } from '../api/_client';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';

export type PageRefresh =
  | { page: 'gallery'; refreshDeviceMedia?: () => Promise<void> }
  | { page: 'files'; path: string }
  | { page: 'group'; groupId: string; serverId: string | undefined }
  | { page: 'server' | 'sync'; serverId: string }
  | { page: 'backups'; serverIds: string[] }
  | { page: 'trash' | 'notes' | 'groups' | 'connections' };

const serverResources = new Set([
  'profile',
  'server-gallery-scan-status',
  'server-gallery-stats',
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
    case 'trash': {
      if (groupList) return true;
      const trash = target.page === 'trash';
      if (resource === 'gallery') return Boolean((request as { trash?: boolean } | undefined)?.trash) === trash;
      return trash ? resource === 'albums' && param === 'trash' : resource === 'album-search';
    }
    case 'files':
      return groupList || (resource === 'files' && param === target.path) || resource === 'file-search';
    case 'notes':
      return groupList || resource === 'notes';
    case 'groups':
      return groupList || resource === 'groupInvites';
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
    if ('serverId' in target) return !target.serverId || server.id === target.serverId;
    return target.page === 'connections' || !server.hidden;
  });
  const ids = new Set(scope.map((server) => server.id));
  await Promise.all([
    client.refetchQueries({
      type: 'active',
      predicate: ({ queryKey }) => {
        const id = queryKey[1];
        const inScope = id === null ? target.page === 'group' : typeof id === 'string' && ids.has(id);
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
