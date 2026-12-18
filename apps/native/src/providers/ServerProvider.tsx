import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ClientStatus, ServerType } from '../api/_client';
import { CoreApiClient, withSessionLock } from '../api/core.client';
import { storage } from '../utils/storage';
import { createId } from '../utils/common';
import { isSameOrigin } from '../lib/home';
import { normalizeServerUrl } from '../lib/server-url';
import { type AuthResponse } from '@repo/shared/common';

export type ServerConnection = {
  id: string;
  type: ServerType;
  baseUrl: string;
  label: string;
  hidden: boolean;
};

type StoredServerConnection = Omit<ServerConnection, 'hidden'> & {
  hidden?: boolean;
  disabled?: boolean;
  refreshToken?: string;
};

export type ServerConnectionWithClient = ServerConnection & {
  client: CoreApiClient;
  dismissedError?: { resource?: string };
};

export type LoginAndSaveServerInput = {
  type: ServerType;
  baseUrl: string;
  email: string;
  password: string;
};

type ServerContextType = {
  isLoading: boolean;
  restoreError?: Error;
  servers: ServerConnectionWithClient[];
  filteredServers: ServerConnectionWithClient[];
  allServers: ServerConnectionWithClient[];
  defaultServer?: ServerConnectionWithClient;
  defaultDestination?: ServerConnectionWithClient;
  loginAndSaveServer: (input: LoginAndSaveServerInput) => Promise<ServerConnectionWithClient>;
  loginAndSaveHomeServer: (email: string, password: string, baseUrl: string) => Promise<ServerConnectionWithClient>;
  adoptHomeAuthResponse: (response: AuthResponse, baseUrl: string) => Promise<ServerConnectionWithClient>;
  retryRestore: () => Promise<void>;
  removeServer: (serverId: string) => Promise<boolean>;
  setDefaultServer: (serverId: string) => Promise<void>;
  setServerVisible: (serverId: string, visible: boolean) => Promise<void>;
  dismissServerError: (serverId: string, resource?: string) => void;
};

const SERVER_LIST_KEY = 'servers';
const DEFAULT_SERVER_ID_KEY = 'defaultServerId';
const refreshTokenStorageKey = (serverId: string) => `spacesilo-server-${serverId}-refresh-token`;

export const ServerContext = createContext<ServerContextType | undefined>(undefined);

export const ServerProvider = ({ children }: { children: React.ReactNode }) => {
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

  const readServersFromStorage = async () => {
    const raw = await storage.get(SERVER_LIST_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Stored server connections are invalid');
    let changed = false;
    const tokenWrites: Promise<void>[] = [];
    const servers = parsed.map((item) => {
      const stored = item as StoredServerConnection;
      const { disabled, refreshToken, ...connection } = stored;
      const server: ServerConnection = {
        ...connection,
        hidden: connection.hidden ?? Boolean(disabled),
      };
      if ('refreshToken' in stored) {
        if (refreshToken) tokenWrites.push(storage.set(refreshTokenStorageKey(server.id), refreshToken));
        changed = true;
      }
      if ('disabled' in stored || stored.hidden === undefined) changed = true;
      return server;
    });
    if (tokenWrites.length) await Promise.all(tokenWrites);
    if (changed) await writeServersToStorage(servers);
    return servers;
  };

  const writeServersToStorage = async (servers: ServerConnection[]) => {
    await storage.set(SERVER_LIST_KEY, JSON.stringify(servers));
  };

  const queueStorageWrite = <T,>(write: () => Promise<T>) => {
    const update = storageWrites.current.then(() => {
      if (typeof navigator !== 'undefined' && navigator.locks) {
        return navigator.locks.request('spacesilo-server-storage', write);
      }
      return write();
    });
    storageWrites.current = update.then(
      () => undefined,
      () => undefined
    );
    return update;
  };

  const updateServersInStorage = (updater: (current: ServerConnection[]) => ServerConnection[]) =>
    queueStorageWrite(async () => {
      const newServers = updater(await readServersFromStorage());
      await writeServersToStorage(newServers);
      return newServers;
    });

  const clearServerQueries = (serverId: string) => {
    // Server-backed query keys are `[resource, serverId, ...params]`.
    queryClient.removeQueries({ predicate: (query) => query.queryKey[1] === serverId });
  };

  const dismissServerError = (serverId: string, resource?: string) => {
    setServers((current) =>
      current.map((server) => (server.id === serverId ? { ...server, dismissedError: { resource } } : server))
    );
  };

  const refreshConnection = (serverId: string, keepDismissal: boolean) => {
    setServers((current) =>
      current.map((server) =>
        server.id === serverId
          ? { ...server, dismissedError: keepDismissal ? server.dismissedError : undefined }
          : server
      )
    );
  };

  const onClientStatusChange = (serverId: string, client: CoreApiClient, status: ClientStatus) => {
    if (activeClients.current.get(serverId) !== client) return;
    if (status === ClientStatus.LOGGED_OUT) clearServerQueries(serverId);
    refreshConnection(serverId, status === ClientStatus.ERROR);
  };

  const onClientServerDisabledChange = (serverId: string, client: CoreApiClient, disabled: boolean) => {
    if (activeClients.current.get(serverId) !== client) return;
    if (disabled && client.account?.role !== 'owner') clearServerQueries(serverId);
    refreshConnection(serverId, disabled);
  };

  const updateRefreshTokenInStorage = async (serverId: string, client: CoreApiClient, token: string | undefined) => {
    if (activeClients.current.get(serverId) !== client) return;
    if (token) await storage.set(refreshTokenStorageKey(serverId), token);
    else await storage.delete(refreshTokenStorageKey(serverId));
  };

  const onClientServerNameChange = async (serverId: string, client: CoreApiClient, serverName: string) => {
    if (activeClients.current.get(serverId) !== client) return;
    await updateServersInStorage((currentServers) =>
      currentServers.map((server) => (server.id === serverId ? { ...server, label: serverName } : server))
    );
    if (activeClients.current.get(serverId) !== client) return;
    setServers((current) =>
      current.map((server) => (server.id === serverId ? { ...server, label: serverName } : server))
    );
  };

  const loadRefreshTokenFromStorage = async (serverId: string, client: CoreApiClient) => {
    if (activeClients.current.get(serverId) !== client) return undefined;
    const token = await storage.get(refreshTokenStorageKey(serverId));
    return activeClients.current.get(serverId) === client ? token || undefined : undefined;
  };

  const persistAuthenticatedClient = async ({
    type,
    baseUrl,
    client,
    refreshToken,
    matchByOrigin = false,
  }: {
    type: ServerType;
    baseUrl: string;
    client: CoreApiClient;
    refreshToken: string;
    matchByOrigin?: boolean;
  }) => {
    const canonicalLabel = client.serverName.trim();
    if (!canonicalLabel) throw new Error('Server response did not include a server name');
    const canonicalBaseUrl = normalizeServerUrl(baseUrl) || baseUrl.trim();
    const matchesConnection = (server: ServerConnection) =>
      server.type === type &&
      (matchByOrigin
        ? isSameOrigin(server.baseUrl, canonicalBaseUrl)
        : (normalizeServerUrl(server.baseUrl) || server.baseUrl.trim()) === canonicalBaseUrl);
    const existing = (await readServersFromStorage()).find(matchesConnection);
    let saved: ServerConnection | undefined;
    let replacedClient: CoreApiClient | undefined;
    try {
      await withSessionLock(existing?.id, async () => {
        await updateServersInStorage((currentServers) => {
          const existingIndex = currentServers.findIndex(matchesConnection);
          const newServers = [...currentServers];
          if (existingIndex >= 0) {
            saved = {
              ...newServers[existingIndex],
              baseUrl: canonicalBaseUrl,
              label: canonicalLabel,
            };
            newServers[existingIndex] = saved;
          } else {
            saved = {
              id: createId(),
              type,
              label: canonicalLabel,
              baseUrl: canonicalBaseUrl,
              hidden: false,
            };
            newServers.push(saved);
          }
          replacedClient = activeClients.current.get(saved.id);
          activeClients.current.set(saved.id, client);
          return newServers;
        });
        if (!saved) throw new Error('Unable to save server connection');
        await updateRefreshTokenInStorage(saved.id, client, refreshToken);
      });
    } catch (error) {
      if (saved && activeClients.current.get(saved.id) === client) {
        if (replacedClient) activeClients.current.set(saved.id, replacedClient);
        else activeClients.current.delete(saved.id);
      }
      throw error;
    }

    if (!saved) throw new Error('Unable to save server connection');

    const newServer = {
      ...saved,
      client,
    };

    clearServerQueries(saved.id);
    setServers((prev) =>
      prev.some((server) => server.id === newServer.id)
        ? prev.map((server) => (server.id === newServer.id ? newServer : server))
        : [...prev, newServer]
    );
    return newServer;
  };

  const createPendingClient = (baseUrl: string, credentials?: Pick<LoginAndSaveServerInput, 'email' | 'password'>) => {
    let serverId: string | undefined;
    let refreshToken: string | undefined;
    const client: CoreApiClient = new CoreApiClient({
      baseUrl,
      ...credentials,
      saveRefreshToken: (token) => {
        if (serverId) return updateRefreshTokenInStorage(serverId, client, token);
        refreshToken = token;
      },
      loadRefreshToken: async () => (serverId ? loadRefreshTokenFromStorage(serverId, client) : refreshToken),
      getRefreshLockKey: () => serverId,
      onStatusChange: (status) => {
        if (serverId) onClientStatusChange(serverId, client, status);
      },
      onServerDisabledChange: (disabled) => {
        if (serverId) onClientServerDisabledChange(serverId, client, disabled);
      },
      onServerNameChange: (serverName) => {
        if (serverId) return onClientServerNameChange(serverId, client, serverName);
      },
    });
    return {
      client,
      get refreshToken() {
        return refreshToken;
      },
      async persist(type: ServerType, missingTokenMessage: string, matchByOrigin?: boolean) {
        if (typeof refreshToken !== 'string' || !refreshToken) throw new Error(missingTokenMessage);
        const connection = await persistAuthenticatedClient({ type, baseUrl, client, refreshToken, matchByOrigin });
        serverId = connection.id;
        return connection;
      },
    };
  };

  const loginAndSaveServer = async ({ type, baseUrl, email, password }: LoginAndSaveServerInput) => {
    const pending = createPendingClient(normalizeServerUrl(baseUrl) || baseUrl.trim(), { email, password });
    const { client } = pending;
    await client.waitForLogin();
    const { refreshToken } = pending;
    const invalidLogin = 'Login response did not include a user and refresh token';
    if (!client.account?.id || typeof refreshToken !== 'string' || !refreshToken) throw new Error(invalidLogin);
    await client.users.findOne(client.account.id);
    return pending.persist(type, invalidLogin);
  };

  const loginAndSaveHomeServer = (email: string, password: string, baseUrl: string) =>
    loginAndSaveServer({ type: ServerType.CORE, baseUrl, email, password });

  const adoptHomeAuthResponse = async (response: AuthResponse, baseUrl: string) => {
    const pending = createPendingClient(normalizeServerUrl(baseUrl) || baseUrl.trim());
    await pending.client.adoptAuthResponse(response);
    await pending.client.waitForLogin();
    return pending.persist(ServerType.CORE, 'Setup response did not include a refresh token', true);
  };

  const rebuildServers = async () => {
    setRestoreError(undefined);
    const savedServers = await readServersFromStorage();
    const newServers = savedServers.map((server) => {
      const client: CoreApiClient = new CoreApiClient({
        ...server,
        saveRefreshToken: (token) => updateRefreshTokenInStorage(server.id, client, token),
        loadRefreshToken: () => loadRefreshTokenFromStorage(server.id, client),
        getRefreshLockKey: () => server.id,
        onStatusChange: (status) => onClientStatusChange(server.id, client, status),
        onServerDisabledChange: (disabled) => onClientServerDisabledChange(server.id, client, disabled),
        onServerNameChange: (serverName) => onClientServerNameChange(server.id, client, serverName),
      });
      return { ...server, client };
    });
    activeClients.current = new Map(newServers.map((server) => [server.id, server.client]));
    setServers(newServers);
    // Status/name callbacks update each live connection independently. Replaying
    // the initial list here would resurrect connections removed during startup.
    await Promise.all(newServers.map((server) => server.client.reconnect()));
  };

  const retryRestore = async () => {
    setIsLoading(true);
    try {
      await rebuildServers();
    } catch (error) {
      setRestoreError(error instanceof Error ? error : new Error('Failed to restore server connections'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (restoreStarted.current) return;
    restoreStarted.current = true;
    rebuildServers()
      .catch((error) => {
        setRestoreError(error instanceof Error ? error : new Error('Failed to restore server connections'));
        console.error('Failed to restore server connections', error);
      })
      .finally(() => setIsLoading(false));
  }, []);

  const removeServer = async (serverId: string) => {
    let removed = false;
    await withSessionLock(serverId, async () => {
      const removedClient = activeClients.current.get(serverId);
      activeClients.current.delete(serverId);
      try {
        await storage.delete(refreshTokenStorageKey(serverId));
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

  const setServerVisible = async (serverId: string, visible: boolean) => {
    await updateServersInStorage((currentServers) =>
      currentServers.map((item) => (item.id === serverId ? { ...item, hidden: !visible } : item))
    );
    setServers((prev) => prev.map((item) => (item.id === serverId ? { ...item, hidden: !visible } : item)));
  };

  const servers = allServers.filter(
    (server) =>
      server.client.status === ClientStatus.LOGGED_IN &&
      !(server.client.serverDisabled && server.client.account?.role !== 'owner')
  );
  const defaultServer = allServers.find((server) => server.id === storedDefaultServerId) ?? servers[0];
  const defaultServerId = defaultServer?.id ?? null;
  const defaultDestination = servers.find((server) => server.id === defaultServerId) ?? servers[0];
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
        refreshConnection(recovered.id, false);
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

  return (
    <ServerContext.Provider
      value={{
        isLoading,
        restoreError,
        servers,
        filteredServers,
        allServers,
        defaultServer,
        defaultDestination,
        loginAndSaveServer,
        loginAndSaveHomeServer,
        adoptHomeAuthResponse,
        retryRestore,
        removeServer,
        setDefaultServer,
        setServerVisible,
        dismissServerError,
      }}
    >
      {children}
    </ServerContext.Provider>
  );
};

export const useServerContext = () => {
  const context = useContext(ServerContext);
  if (!context) throw new Error('useServerContext must be used within a ServerProvider');
  return context;
};
