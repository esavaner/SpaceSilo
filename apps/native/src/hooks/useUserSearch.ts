import { skipToken, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useServerContext } from '@/providers/ServerProvider';

export const useUserSearch = (serverId: string) => {
  const [query, setQuery] = useState('');
  const { allServers } = useServerContext();

  const server = allServers.find((item) => item.id === serverId);
  const normalizedQuery = query.trim();

  const { data, error, isLoading } = useQuery({
    queryKey: ['users', server?.id, normalizedQuery],
    queryFn: server && normalizedQuery ? () => server.client.users.search(normalizedQuery) : skipToken,
  });

  return {
    isSearchLoading: isLoading,
    query,
    searchError: error,
    results: normalizedQuery.length > 0 ? (data ?? []) : [],
    searchUsers: setQuery,
  };
};
