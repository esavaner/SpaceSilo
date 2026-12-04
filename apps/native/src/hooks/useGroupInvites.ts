import { type GroupInviteResponse } from '@repo/shared/common';
import { useServerContext } from '@/providers/ServerProvider';
import { useServerQueries } from './useServerQueries';

export type PendingGroupInvite = GroupInviteResponse & {
  serverId: string;
};

export const useGroupInvites = () => {
  const { servers } = useServerContext();

  return useServerQueries<GroupInviteResponse>({
    resource: 'groupInvites',
    servers,
    queryFn: (server) => server.client.groups.findInvites(),
  });
};
