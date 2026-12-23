import { useServerContext } from '@/providers/ServerProvider';
import { useDebouncedServerSearch } from './useServerQueries';

export const useUserSearch = (serverId: string) => {
  const { allServers } = useServerContext();
  const { query, results, errors, isLoading, setQuery } = useDebouncedServerSearch({
    resource: 'users',
    servers: allServers.filter((server) => server.id === serverId),
    delay: 300,
    queryFn: (server, query) => server.client.users.search(query),
  });

  return {
    isSearchLoading: isLoading,
    query,
    searchError: errors[0]?.error,
    results,
    searchUsers: setQuery,
  };
};
