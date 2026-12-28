import { hasServerWideAccess } from '@repo/shared/common';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';

export function useFileStorage(server: ServerConnectionWithClient | undefined, visible: boolean) {
  const client = useQueryClient();
  const account = server?.client.account;
  const queryKey = ['server-file-storage', server?.id, account?.id, account?.role];
  const allowed = hasServerWideAccess(account?.role);
  const cached = useQuery({
    queryKey,
    queryFn: () => server!.client.files.storage(),
    enabled: visible && !!server,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) =>
      allowed && state.status === 'success' && state.data?.backups?.status === 'calculating' ? 1500 : false,
  });
  const measurement = useMutation({
    mutationKey: queryKey,
    mutationFn: () => server!.client.files.refreshStorage(),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
    },
  });
  const backups =
    allowed && cached.data && !cached.isError && !measurement.isError
      ? (cached.data.backups ?? { status: 'unreported' as const, usage: null })
      : undefined;
  const measuring = measurement.isPending || backups?.status === 'calculating';
  return {
    shelves: cached.data?.shelves,
    backups,
    loading: cached.isPending,
    measuring,
    failed: cached.isError || measurement.isError || (measurement.data?.shelves === null && !cached.data?.shelves),
    calculate: async () => {
      if (!server || !visible || measuring) return;
      await measurement.mutateAsync().catch(() => undefined);
    },
  };
}
