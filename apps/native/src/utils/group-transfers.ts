import type { TransferAction } from '@repo/shared/common';

export type GroupLocation = { serverId: string; groupId: string };

export function sameGroup(a: GroupLocation, b: GroupLocation) {
  return a.serverId === b.serverId && a.groupId === b.groupId;
}

export function crossesGroups(items: GroupLocation[], destination: GroupLocation) {
  return items.some((item) => !sameGroup(item, destination));
}

export function crossesServers(items: GroupLocation[], destination: GroupLocation) {
  return items.some((item) => item.serverId !== destination.serverId);
}

export function needsSourceEdit(item: GroupLocation, destination: GroupLocation, action: TransferAction) {
  return action === 'move' || item.serverId === destination.serverId;
}

type NamedGroup = { serverId: string; id: string; name: string };
type NamedServer = { id: string; label: string; baseUrl: string };

export function serverLabel(server: NamedServer, servers: NamedServer[]) {
  const duplicate = servers.some(({ id, label }) => id !== server.id && label === server.label);
  return duplicate ? `${server.label} · ${server.baseUrl}` : server.label;
}

export function groupLabel(group: NamedGroup, groups: NamedGroup[], servers?: NamedServer[]) {
  const ambiguous = groups.some(
    (other) => other.serverId === group.serverId && other.id !== group.id && other.name === group.name
  );
  const name = ambiguous ? `${group.name} (${group.id})` : group.name;
  const server = servers && servers.length > 1 ? servers.find((item) => item.id === group.serverId) : undefined;
  return server ? `${server.label} · ${name}` : name;
}
