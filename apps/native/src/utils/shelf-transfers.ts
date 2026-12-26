import type { TransferAction } from '@repo/shared/common';

export type ShelfLocation = { serverId: string; shelfId: string };

export function sameShelf(a: ShelfLocation, b: ShelfLocation) {
  return a.serverId === b.serverId && a.shelfId === b.shelfId;
}

export function crossesShelves(items: ShelfLocation[], destination: ShelfLocation) {
  return items.some((item) => !sameShelf(item, destination));
}

export function crossesServers(items: ShelfLocation[], destination: ShelfLocation) {
  return items.some((item) => item.serverId !== destination.serverId);
}

export function needsSourceEdit(item: ShelfLocation, destination: ShelfLocation, action: TransferAction) {
  return action === 'move' || item.serverId === destination.serverId;
}

type NamedShelf = { serverId: string; id: string; name: string };
type NamedServer = { id: string; label: string; baseUrl: string };

export function serverLabel(server: NamedServer, servers: NamedServer[]) {
  const duplicate = servers.some(({ id, label }) => id !== server.id && label === server.label);
  return duplicate ? `${server.label} · ${server.baseUrl}` : server.label;
}

export function shelfLabel(shelf: NamedShelf, shelves: NamedShelf[], servers?: NamedServer[]) {
  const ambiguous = shelves.some(
    (other) => other.serverId === shelf.serverId && other.id !== shelf.id && other.name === shelf.name
  );
  const name = ambiguous ? `${shelf.name} (${shelf.id})` : shelf.name;
  const server = servers && servers.length > 1 ? servers.find((item) => item.id === shelf.serverId) : undefined;
  return server ? `${server.label} · ${name}` : name;
}
