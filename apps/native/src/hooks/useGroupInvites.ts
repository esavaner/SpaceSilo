import { useIsFocused } from 'expo-router';
import { type GroupInviteResponse } from '@repo/shared/common';
import { useServerContext } from '@/providers/ServerProvider';
import { useServerQueries } from './useServerQueries';

export const useGroupInvites = () => {
  const isFocused = useIsFocused();
  const { filteredServers } = useServerContext();

  return useServerQueries<GroupInviteResponse>({
    resource: 'groupInvites',
    enabled: isFocused,
    servers: filteredServers,
    queryFn: (server) => server.client.groups.findInvites(),
  });
};
