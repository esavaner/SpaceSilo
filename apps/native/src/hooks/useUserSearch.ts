import { useServerContext } from '@/providers/ServerProvider';
import { useDebouncedServerSearch } from './useServerQueries';

export const useUserSearch = (serverId: string) => {
  const { allServers } = useServerContext();
  return useDebouncedServerSearch({
    resource: 'users',
    servers: allServers.filter((server) => server.id === serverId),
    delay: 300,
    queryFn: (server, query, signal) => server.client.users.search(query, signal),
  });
};
