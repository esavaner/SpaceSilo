import { useEffect, useLayoutEffect, useState } from 'react';
import { ACTIVITY_HISTORY_LIMIT } from '@repo/shared/common';
import { Platform } from 'react-native';
import { subscribeToasts } from '@/lib/toast';
import { z } from 'zod';
import { ClientStatus } from '../api/_client';
import { activeRoute, routeLabels } from '@/constants/routes';
import { readAppDocumentTextSync, writeAppDocumentText } from '@/lib/document-store';
import { useServerContext } from '@/providers/ServerProvider';
import { createId } from '@/utils/common';
import { storage } from '@/utils/storage';

const storageKey = 'activity-history';
const filename = 'activity-history.json';
const entry = z.object({
  id: z.string(),
  createdAt: z.number(),
  read: z.boolean(),
  accounts: z.array(z.string()).min(1),
  source: z.string(),
  title: z.string(),
  description: z.string().optional(),
  tone: z.enum(['info', 'success', 'warning', 'error', 'loading']),
});

export type ToastEntry = z.infer<typeof entry>;

function restore(): ToastEntry[] {
  try {
    const raw = Platform.OS === 'web' ? storage.getSync(storageKey) : readAppDocumentTextSync(filename);
    return entry
      .array()
      .parse(JSON.parse(raw ?? '[]'))
      .slice(0, ACTIVITY_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

export function useToastHistory(pathname: string) {
  const { filteredServers, allServers, isLoading, restoreError } = useServerContext();
  const [history, setHistory] = useState(restore);
  const route = activeRoute(pathname);
  const source = route ? routeLabels[route] : pathname.startsWith('/view') ? 'nav.viewer' : 'nav.connections';
  const accounts = filteredServers.map(({ id, client }) => `${id}:${client.account?.id}`);

  useLayoutEffect(
    () =>
      subscribeToasts((message) => {
        // Queues may finish after the user has hidden one of the source accounts.
        const scope =
          message.accounts ??
          (accounts.length
            ? accounts
            : allServers.flatMap(({ id, client }) => (client.account ? [`${id}:${client.account.id}`] : [])));
        if (!scope.length) return;
        const item = { ...message, id: createId(), createdAt: Date.now(), read: false, accounts: scope, source };
        setHistory((previous) => [item, ...previous].slice(0, ACTIVITY_HISTORY_LIMIT));
      }),
    [accounts, allServers, source]
  );

  // A toast can summarize multiple servers. Only show it while those accounts are visible.
  useEffect(() => {
    if (isLoading || restoreError) return;
    // An offline server may not have restored its account yet. Keep its history hidden until it reconnects.
    const saved = (key: string) =>
      accounts.includes(key) ||
      allServers.some(({ id, client }) =>
        client.account
          ? key === `${id}:${client.account.id}`
          : key.startsWith(`${id}:`) && client.status !== ClientStatus.LOGGED_OUT
      );
    setHistory((previous) => {
      const retained = previous.filter((item) => item.accounts.every(saved));
      return retained.length === previous.length ? previous : retained;
    });
  }, [accounts, allServers, isLoading, restoreError]);

  useEffect(() => {
    const saved = JSON.stringify(history);
    // If device storage is unavailable, the in-memory log still works. Never toast about logging a toast.
    if (Platform.OS === 'web') void storage.set(storageKey, saved).catch(() => undefined);
    else writeAppDocumentText(filename, saved);
  }, [history]);

  function setRead(read: boolean, id?: string) {
    setHistory((items) =>
      items.map((item) =>
        (!id || id === item.id) && item.accounts.every((key) => accounts.includes(key)) ? { ...item, read } : item
      )
    );
  }

  return { entries: history.filter((item) => item.accounts.every((key) => accounts.includes(key))), setRead };
}
