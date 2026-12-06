import { type GroupInviteResponse } from '@repo/shared/common';
import { useServerContext } from '@/providers/ServerProvider';
import { useServerQueries } from './useServerQueries';

export type PendingGroupInvite = GroupInviteResponse & {
  serverId: string;
};

export const useGroupInvites = () => {
  const { filteredServers } = useServerContext();

  return useServerQueries<GroupInviteResponse>({
    resource: 'groupInvites',
    servers: filteredServers,
    queryFn: (server) => server.client.groups.findInvites(),
  });
};
