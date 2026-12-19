import type { QueryClient } from '@tanstack/react-query';
import type { reconcileServerMedia } from './device-media-store';

type Target = { serverId: string; accountId: string };
type Listener = (target: Target, assetIds: string[]) => void;
const listeners = new Set<Listener>();

export function subscribeDeviceMediaStatuses(target: Target, reload: (assetIds: string[]) => void) {
  const listener: Listener = (change, ids) => {
    if (target.serverId === change.serverId && target.accountId === change.accountId) reload(ids);
  };
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Only signal durable writes. Subscribers read the winning version from SQLite.
export const publishDeviceMediaStatuses: Listener = (target, assetIds) => {
  if (!assetIds.length) return;
  for (const listener of listeners) listener(target, assetIds);
};

export async function observeServerMedia(
  target: Target,
  observedAt: number,
  evidence: Parameters<typeof reconcileServerMedia>[3]
) {
  try {
    // Keep SQLite lazy without asking Metro to load a split bundle during reconnect.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { reconcileServerMedia } = require('./device-media-store') as typeof import('./device-media-store');
    const ids = await reconcileServerMedia(target.serverId, target.accountId, observedAt, evidence);
    publishDeviceMediaStatuses(target, ids);
  } catch {
    console.warn('Failed to reconcile device media matches');
  }
}

// A fixed window bounds refetches during a long run without starving the final update.
export function createDeviceMediaRefresh(
  client: QueryClient,
  currentAccount: (serverId: string) => string | undefined
) {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  function schedule({ serverId, accountId }: Target) {
    const key = JSON.stringify([serverId, accountId]);
    if (pending.has(key)) return;
    pending.set(
      key,
      setTimeout(() => {
        pending.delete(key);
        if (currentAccount(serverId) !== accountId) return;
        void client.invalidateQueries({ queryKey: ['gallery', serverId, accountId] });
        for (const resource of ['albums', 'album-search']) {
          void client.invalidateQueries({ queryKey: [resource, serverId] });
        }
      }, 1500)
    );
  }
  function clear() {
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
  }
  return { schedule, clear };
}
