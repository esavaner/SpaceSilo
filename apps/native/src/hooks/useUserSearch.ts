import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useServerContext } from '@/providers/ServerProvider';
import { type UserSearchResponse } from '@repo/shared/common';

export const useUserSearch = (serverId?: string) => {
  const [query, setQuery] = useState('');
  const { allServers, servers } = useServerContext();

  const server =
    (serverId ? allServers.find((item) => item.id === serverId) : undefined) ?? servers[0] ?? allServers[0];
  const normalizedQuery = query.trim();

  const { data, error, isLoading } = useQuery<UserSearchResponse[]>({
    queryKey: ['users', server?.id, normalizedQuery],
    queryFn: async () => {
      if (!server || normalizedQuery.length === 0) {
        return [];
      }

      return server.client.users.search(normalizedQuery);
    },
    enabled: normalizedQuery.length > 0 && Boolean(server),
  });

  const searchUsers = (text: string) => {
    setQuery(text);
  };

  return {
    isSearchLoading: isLoading,
    query,
    searchError: error,
    results: normalizedQuery.length > 0 ? (data ?? []) : [],
    searchUsers,
  };
};
