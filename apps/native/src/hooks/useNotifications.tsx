import { createContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'expo-router';
import { useTranslation } from 'react-i18next';
import type { NotificationFeedResponse, NotificationResponse } from '@repo/shared/common';
import { toast } from '@/lib/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { notificationSummary } from '@/utils/notifications';
import { useServerQueries } from './useServerQueries';
import { useRequiredContext } from './useRequiredContext';
import { useToastHistory } from './useToastHistory';

const NotificationsContext = createContext<ReturnType<typeof useActivity> | null>(null);

function useActivity() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { filteredServers } = useServerContext();
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const pathname = usePathname();
  const viewing = pathname === '/notifications';
  const local = useToastHistory(pathname);
  const {
    data: feeds,
    errors,
    sources,
    isLoading,
  } = useServerQueries<NotificationFeedResponse>({
    resource: 'notifications',
    servers: filteredServers,
    params: (server) => [server.client.account?.id],
    queryFn: async (server) => {
      const key = ['notifications', server.id, server.client.account?.id];
      const cached = client.getQueryData<NotificationFeedResponse[]>(key);
      const feed = await server.client.notifications.list(cached?.[0]?.revision);
      return feed ? [feed] : (cached ?? []);
    },
    enabled: active,
    refetchInterval: 60_000,
  });
  const data = feeds.flatMap(({ items, serverId }) => items.map((item) => ({ ...item, serverId })));

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (viewing) void client.invalidateQueries({ queryKey: ['notifications'] });
  }, [client, viewing]);

  // Each account's first successful load is a baseline. Uploads and manual backups already have toasts.
  const seen = useRef(new Map<string, Set<string>>());
  useEffect(() => {
    const next = new Map<string, Set<string>>();
    for (const [index, server] of filteredServers.entries()) {
      const entries = sources[index].pages[0]?.[0]?.items;
      if (!entries) continue;
      const account = `${server.id}:${server.client.account?.id}`;
      const previous = seen.current.get(account);
      const identity = (item: NotificationResponse) => `${item.id}:${item.createdAt}`;
      next.set(account, new Set(entries.map(identity)));
      if (!previous || !active || viewing) continue;
      const latest = entries.find(
        (item) =>
          !item.read && (item.event.kind === 'invite' || item.event.kind === 'scan') && !previous.has(identity(item))
      );
      if (!latest) continue;
      const { title, tone } = notificationSummary(t, latest.event);
      toast[tone](latest.event.kind === 'invite' ? 'serverInvitation' : 'serverScan', title, {
        description: server.label,
      });
    }
    seen.current = next;
  }, [active, filteredServers, sources, t, viewing]);

  async function setRead(serverId: string, read: boolean, id?: string) {
    const server = filteredServers.find((item) => item.id === serverId);
    if (!server) return;
    try {
      await server.client.notifications.setRead({ read, id });
      await client.invalidateQueries({ queryKey: ['notifications', serverId] });
    } catch {
      toast.error('readStatusFailed', t('notifications.updateFailed'), { description: server.label });
    }
  }

  const unread = data.filter((item) => !item.read).length + local.entries.filter((item) => !item.read).length;
  return { data, local, isLoading, errors, unread, setRead };
}

export function NotificationsProvider({ children }: PropsWithChildren) {
  const activity = useActivity();
  return <NotificationsContext value={activity}>{children}</NotificationsContext>;
}

export const useNotifications = () => useRequiredContext(NotificationsContext, 'NotificationsProvider');
