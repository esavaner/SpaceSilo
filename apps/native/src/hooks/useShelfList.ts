import type { TFunction } from 'i18next';
import type { ShelfLocation } from '@/utils/shelf-transfers';
import { type ServerConnectionWithClient, useServerContext } from '@/providers/ServerProvider';
import {
  hasShelfAccess,
  hasServerWideAccess,
  effectiveShelfAccess,
  ShelfAccessLevel,
  type ShelfListResponse,
  type ShelfResponse,
  type UserResponse,
} from '@repo/shared/common';
import { useEffect, useState } from 'react';
import { useServerQueries } from './useServerQueries';
import { observeServerMedia } from '../lib/device-media-refresh';

export const shelfAccessOptions = (t: TFunction) =>
  Object.values(ShelfAccessLevel).map((value) => ({ label: t(`files.access.${value}`), value }));

export type ShelfDetail = ShelfResponse & { serverId: string };
export type ShelfListItem = ShelfListResponse & { serverId: string };

export const getShelfKey = (shelf: { serverId: string } & ({ id: string } | { shelfId: string })) =>
  `${shelf.serverId}:${'shelfId' in shelf ? shelf.shelfId : shelf.id}`;

export const getShelfAccess = (shelf: ShelfResponse, account: UserResponse | undefined): ShelfListItem['access'] => {
  const membership = shelf.members.find((member) => member.userId === account?.id);
  return effectiveShelfAccess(account?.role, account?.id, shelf.ownerId, membership?.access) ?? 'read';
};

export const canEditShelf = (shelf: Pick<ShelfListItem, 'access'> | undefined) =>
  !!shelf && hasShelfAccess(shelf.access, 'edit');

// Server admins can also see other users' personal shelves.
export const isOwnPersonalShelf = (shelf: ShelfListItem | undefined, accountId: string | undefined) =>
  shelf?.personal && shelf.ownerId === accountId;

export const compareShelves = (left: ShelfListItem, right: ShelfListItem) =>
  Number(Boolean(right.personal)) - Number(Boolean(left.personal)) || left.name.localeCompare(right.name);

type UseShelfListOptions = {
  enabled?: boolean;
  serverId?: string;
  serverScope?: ServerConnectionWithClient[];
  initialExcludedShelfKeys?: string[];
  pruneExcluded?: boolean;
};

export const useShelfList = ({
  enabled = true,
  serverId,
  serverScope,
  initialExcludedShelfKeys = [],
  pruneExcluded = true,
}: UseShelfListOptions = {}) => {
  const { filteredServers } = useServerContext();
  const [excludedShelfKeys, setExcludedShelfKeys] = useState(initialExcludedShelfKeys);
  const availableServers = serverScope ?? filteredServers;
  const queryServers = serverId ? availableServers.filter((server) => server.id === serverId) : availableServers;

  const {
    data: shelfList,
    sources,
    isLoading: isShelvesLoading,
    isFetching: isShelvesFetching,
    errors: shelfErrors,
    refetch: refetchShelves,
  } = useServerQueries({
    resource: 'shelves',
    servers: queryServers,
    enabled,
    queryFn: async (server) => {
      const account = server.client.account;
      const observedAt = Date.now();
      const shelves = hasServerWideAccess(account?.role)
        ? await server.client.shelves.findAll()
        : await server.client.shelves.findUserShelves();
      if (account && server.client.account?.id === account.id) {
        void observeServerMedia({ serverId: server.id, accountId: account.id }, observedAt, {
          shelves: shelves.map((shelf) => shelf.id),
        });
      }
      return shelves;
    },
  });

  const excludedShelfKeySet = new Set(excludedShelfKeys);
  const isShelfIncluded = (shelf: Pick<ShelfListItem, 'id' | 'serverId'>) =>
    !excludedShelfKeySet.has(getShelfKey(shelf));

  const shelvesByKey = new Map(shelfList.map((shelf) => [getShelfKey(shelf), shelf]));
  const availableShelfKeys = [...shelvesByKey.keys()].join('|');
  const canPruneExcluded = pruneExcluded && !isShelvesLoading && shelfErrors.length === 0;

  useEffect(() => {
    if (!canPruneExcluded) return;
    const available = new Set(availableShelfKeys.split('|'));

    setExcludedShelfKeys((current) => {
      const next = current.filter((key) => available.has(key));
      return next.length === current.length ? current : next;
    });
  }, [availableShelfKeys, canPruneExcluded]);

  const handleToggleIncludedShelf = (shelf: Pick<ShelfListItem, 'id' | 'serverId'>) => {
    const shelfKey = getShelfKey(shelf);

    setExcludedShelfKeys((current) =>
      current.includes(shelfKey) ? current.filter((key) => key !== shelfKey) : [...current, shelfKey]
    );
  };

  return {
    shelves: shelfList,
    shelvesByKey,
    findShelf: (location: ShelfLocation) => shelvesByKey.get(getShelfKey(location)),
    // Missing shelves are meaningful only once this account has a complete list.
    loadedShelfServers: new Set(
      sources.filter((source) => source.pages[0] !== undefined).map((source) => source.serverId)
    ),
    excludedShelfKeys,
    refetchShelves,
    shelfErrors,
    includedShelves: shelfList.filter(isShelfIncluded),
    isShelvesLoading,
    isShelvesFetching,
    isFetchingShelvesOn: (id: string) => sources.some((source) => source.serverId === id && source.isFetching),
    isShelfIncluded,
    handleToggleIncludedShelf,
    resetShelfFilter: () => setExcludedShelfKeys([]),
  };
};
