import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';

export function useFileStorage(server: ServerConnectionWithClient | undefined, visible: boolean) {
  const client = useQueryClient();
  const queryKey = ['server-file-storage', server?.id, server?.client.account?.id, server?.client.account?.role];
  const cached = useQuery({
    queryKey,
    queryFn: () => server!.client.files.storage(),
    enabled: visible && !!server,
    refetchOnWindowFocus: false,
  });
  const measurement = useMutation({
    mutationKey: queryKey,
    mutationFn: () => server!.client.files.refreshStorage(),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
    },
  });
  return {
    shelves: cached.data?.shelves,
    loading: cached.isPending,
    measuring: measurement.isPending,
    failed: cached.isError || measurement.isError || (measurement.data?.shelves === null && !cached.data?.shelves),
    calculate: async () => {
      if (!server || measurement.isPending) return;
      // Both the page refresh and the button report errors inline.
      await measurement.mutateAsync().catch(() => undefined);
    },
  };
}
