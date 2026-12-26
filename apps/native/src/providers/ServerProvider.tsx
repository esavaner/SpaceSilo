import { useEffect, useRef, useState } from 'react';
import { createProvider } from '../hooks/useRequiredContext';
import { useQueryClient } from '@tanstack/react-query';
import { ClientStatus } from '../api/_client';
import { CoreApiClient, withSessionLock } from '../api/core.client';
import { storage } from '../utils/storage';
import {
  parseServerList,
  readRefreshToken,
  SERVER_LIST_KEY,
  writeRefreshToken,
  type ServerConnection,
} from '../lib/server-storage';
import { createId } from '../utils/common';
import { isSameOrigin } from '../lib/home';
import { normalizeServerUrl, type AuthResponse, type LoginRequest } from '@repo/shared/common';

export type { ServerConnection };

export type ServerConnectionWithClient = ServerConnection & {
  client: CoreApiClient;
  dismissedError?: { resource?: string };
};

function upsertServer<T extends ServerConnection>(current: T[], next: T) {
  const index = current.findIndex((server) => server.id === next.id);
  if (index < 0) return [...current, next];
  const updated = [...current];
  updated[index] = next;
  return updated;
}

const DEFAULT_SERVER_ID_KEY = 'defaultServerId';
const readServersFromStorage = async () => parseServerList(await storage.get(SERVER_LIST_KEY));

function useServers() {
  const [isLoading, setIsLoading] = useState(true);
  const [restoreError, setRestoreError] = useState<Error>();
  const [allServers, setServers] = useState<ServerConnectionWithClient[]>([]);
  const [storedDefaultServerId, setStoredDefaultServerId] = useState<string | null>(
    () => storage.getSync(DEFAULT_SERVER_ID_KEY) || null
  );
  const queryClient = useQueryClient();
  const storageWrites = useRef<Promise<void>>(Promise.resolve());
  const activeClients = useRef(new Map<string, CoreApiClient>());
  const restoreStarted = useRef(false);

  const queueStorageWrite = (write: () => Promise<void>) => {
    const update = storageWrites.current.then(() => {
      if (typeof navigator !== 'undefined' && navigator.locks) {
        return navigator.locks.request('stowfinch-server-storage', write);
      }
      return write();
    });
    storageWrites.current = update.catch(() => undefined);
    return update;
  };

  const updateServersInStorage = (updater: (current: ServerConnection[]) => ServerConnection[]) =>
    queueStorageWrite(async () => {
      const newServers = updater(await readServersFromStorage());
      await storage.set(SERVER_LIST_KEY, JSON.stringify(newServers));
    });

  const clearServerQueries = (serverId: string) => {
    // Server-backed query keys are `[resource, serverId, ...params]`.
    queryClient.removeQueries({ predicate: (query) => query.queryKey[1] === serverId });
  };

  const patchServer = (serverId: string, patch: Partial<ServerConnectionWithClient>) =>
    setServers((current) => current.map((server) => (server.id === serverId ? { ...server, ...patch } : server)));

  const dismissServerError = (serverId: string, resource?: string) =>
    patchServer(serverId, { dismissedError: { resource } });

  const saveSettings = async (
    serverId: string,
    patch: Partial<Pick<ServerConnection, 'hidden' | 'label'>>,
    client?: CoreApiClient
  ) => {
    const active = () => !client || activeClients.current.get(serverId) === client;
    await updateServersInStorage((servers) =>
      active() ? servers.map((server) => (server.id === serverId ? { ...server, ...patch } : server)) : servers
    );
    if (active()) patchServer(serverId, patch);
  };

  const persistAuthenticatedClient = async (client: CoreApiClient, refreshToken: string, matchByOrigin = false) => {
    const canonicalLabel = client.serverName.trim();
    if (!canonicalLabel) throw new Error('Server response did not include a server name');
    const canonicalBaseUrl = client.baseUrl;
    const matchesConnection = (server: ServerConnection) =>
      matchByOrigin
        ? isSameOrigin(server.baseUrl, canonicalBaseUrl)
        : normalizeServerUrl(server.baseUrl) === canonicalBaseUrl;
    const existing = (await readServersFromStorage()).find(matchesConnection);
    let saved: ServerConnection | undefined;
    let replacedClient: CoreApiClient | undefined;
    try {
      await withSessionLock(existing?.id, async () => {
        await updateServersInStorage((currentServers) => {
          const previous = currentServers.find(matchesConnection);
          saved = {
            id: previous?.id ?? createId(),
            type: 'core',
            label: canonicalLabel,
            baseUrl: canonicalBaseUrl,
            hidden: previous?.hidden ?? false,
          };
          replacedClient = activeClients.current.get(saved.id);
          activeClients.current.set(saved.id, client);
          return upsertServer(currentServers, saved);
        });
        if (!saved) throw new Error('Unable to save server connection');
        if (activeClients.current.get(saved.id) === client) await writeRefreshToken(saved.id, refreshToken);
      });
    } catch (error) {
      if (saved && activeClients.current.get(saved.id) === client) {
        if (replacedClient) activeClients.current.set(saved.id, replacedClient);
        else activeClients.current.delete(saved.id);
      }
      throw error;
    }

    if (!saved) throw new Error('Unable to save server connection');

    const newServer = { ...saved, client };
    clearServerQueries(saved.id);
    setServers((prev) => upsertServer(prev, newServer));
    return newServer;
  };

  const createClient = (baseUrl: string, serverId?: string) => {
    let refreshToken: string | undefined;
    // Ignore callbacks from clients replaced by a re-login or removal.
    const activeId = (): string | undefined =>
      serverId && activeClients.current.get(serverId) === client ? serverId : undefined;
    const client: CoreApiClient = new CoreApiClient({
      baseUrl,
      saveRefreshToken: (token) => {
        if (!serverId) refreshToken = token;
        else if (activeId()) return writeRefreshToken(serverId, token);
      },
      loadRefreshToken: async () => {
        if (!serverId) return refreshToken;
        const id = activeId();
        if (!id) return;
        const token = await readRefreshToken(id);
        if (activeId() === id) return token || undefined;
      },
      getRefreshLockKey: () => serverId,
      onStatusChange: (status) => {
        const id = activeId();
        if (!id) return;
        if (status === ClientStatus.LOGGED_OUT) clearServerQueries(id);
        patchServer(id, status === ClientStatus.ERROR ? {} : { dismissedError: undefined });
      },
      onServerDisabledChange: (disabled) => {
        const id = activeId();
        if (!id) return;
        if (disabled && client.account?.role !== 'owner') clearServerQueries(id);
        patchServer(id, disabled ? {} : { dismissedError: undefined });
      },
      onServerNameChange: (label) => {
        const id = activeId();
        if (id) return saveSettings(id, { label }, client);
      },
    });
    return {
      client,
      async persist(matchByOrigin?: boolean) {
        if (!refreshToken) throw new Error('Missing refresh token');
        const connection = await persistAuthenticatedClient(client, refreshToken, matchByOrigin);
        serverId = connection.id;
        refreshToken = undefined;
        return connection;
      },
    };
  };

  const loginAndSaveServer = async ({ baseUrl, ...credentials }: LoginRequest & { baseUrl: string }) => {
    const pending = createClient(baseUrl);
    const user = await pending.client.login(credentials);
    // Verify the access token before replacing a stored connection.
    await pending.client.users.findOne(user.id);
    return pending.persist();
  };

  const adoptHomeAuthResponse = async (response: AuthResponse, baseUrl: string) => {
    const pending = createClient(baseUrl);
    await pending.client.adoptAuthResponse(response);
    return pending.persist(true);
  };

  const retryRestore = async () => {
    setIsLoading(true);
    setRestoreError(undefined);
    try {
      const savedServers = await readServersFromStorage();
      const newServers = savedServers.map((server) => ({
        ...server,
        client: createClient(server.baseUrl, server.id).client,
      }));
      activeClients.current = new Map(newServers.map((server) => [server.id, server.client]));
      setServers(newServers);
      // Status/name callbacks update each live connection independently. Replaying
      // the initial list here would resurrect connections removed during startup.
      await Promise.all(newServers.map((server) => server.client.reconnect()));
    } catch (error) {
      console.error('Failed to restore server connections', error);
      setRestoreError(error instanceof Error ? error : new Error('Failed to restore server connections'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (restoreStarted.current) return;
    restoreStarted.current = true;
    void retryRestore();
  }, []);

  const removeServer = async (serverId: string) => {
    let removed = false;
    await withSessionLock(serverId, async () => {
      const removedClient = activeClients.current.get(serverId);
      activeClients.current.delete(serverId);
      try {
        await writeRefreshToken(serverId);
        await updateServersInStorage((currentServers) => {
          removed = currentServers.some((s) => s.id === serverId);
          return currentServers.filter((s) => s.id !== serverId);
        });
      } catch (error) {
        if (removedClient) activeClients.current.set(serverId, removedClient);
        throw error;
      }
    });

    if (!removed) return false;
    clearServerQueries(serverId);
    setServers((prev) => prev.filter((s) => s.id !== serverId));
    return true;
  };

  const setServerVisible = (serverId: string, visible: boolean) => saveSettings(serverId, { hidden: !visible });

  const servers = allServers.filter(
    (server) =>
      server.client.status === ClientStatus.LOGGED_IN &&
      !(server.client.serverDisabled && server.client.account?.role !== 'owner')
  );
  const defaultServer = allServers.find((server) => server.id === storedDefaultServerId) ?? servers.at(0);
  const defaultServerId = defaultServer?.id ?? null;
  const defaultDestination = servers.find((server) => server.id === defaultServerId) ?? servers.at(0);
  const filteredServers = servers.filter((server) => !server.hidden);

  // Background reads of unrelated resources (e.g. notifications) don't resolve a failed content request.
  useEffect(() => {
    const dismissed = allServers.filter((server) => server.dismissedError?.resource);
    if (!dismissed.length) return;
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
      const [resource, id] = event.query.queryKey;
      const recovered = dismissed.find((server) => server.id === id && server.dismissedError?.resource === resource);
      if (recovered && recovered.client.status === ClientStatus.LOGGED_IN && !recovered.client.serverDisabled)
        patchServer(recovered.id, { dismissedError: undefined });
    });
  }, [allServers, queryClient]);

  const saveDefaultServer = (serverId: string | null) =>
    queueStorageWrite(async () => {
      if (serverId) await storage.set(DEFAULT_SERVER_ID_KEY, serverId);
      else await storage.delete(DEFAULT_SERVER_ID_KEY);
      setStoredDefaultServerId(serverId);
    });

  const setDefaultServer = async (serverId: string) => {
    if (!allServers.some((server) => server.id === serverId)) throw new Error('Unknown server');
    await saveDefaultServer(serverId);
  };

  useEffect(() => {
    // Keep an unavailable preference until its connection is removed.
    if (isLoading || restoreError || defaultServerId === storedDefaultServerId) return;
    void saveDefaultServer(defaultServerId).catch((error) => console.error('Failed to save default server', error));
  }, [defaultServerId, isLoading, restoreError, storedDefaultServerId]);

  return {
    isLoading,
    restoreError,
    servers,
    filteredServers,
    allServers,
    defaultServer,
    defaultDestination,
    loginAndSaveServer,
    adoptHomeAuthResponse,
    retryRestore,
    removeServer,
    setDefaultServer,
    setServerVisible,
    dismissServerError,
  };
}

export const [ServerProvider, useServerContext] = createProvider('ServerProvider', useServers);
