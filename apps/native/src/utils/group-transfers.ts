export type GroupLocation = { serverId: string; groupId: string };
export type TransferAction = 'move' | 'copy';

export function sameGroup(a: GroupLocation, b: GroupLocation) {
  return a.serverId === b.serverId && a.groupId === b.groupId;
}

export function crossesGroups(items: GroupLocation[], destination: GroupLocation) {
  return items.some((item) => !sameGroup(item, destination));
}

type NamedGroup = { serverId: string; id: string; name: string };

export function groupLabel(group: NamedGroup, groups: NamedGroup[]) {
  const ambiguous = groups.some(
    (other) => other.serverId === group.serverId && other.id !== group.id && other.name === group.name
  );
  return ambiguous ? `${group.name} (${group.id})` : group.name;
}
