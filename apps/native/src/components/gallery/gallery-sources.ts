import { canEditGroup, getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import type { ServerConnection } from '@/providers/ServerProvider';
import { appendToGroup } from '@repo/shared/common';
import { groupLabel, serverLabel } from '@/utils/group-transfers';
import type { GalleryAlbumItem, GalleryItem, GalleryPhotoItem } from './GalleryBrowserGrid';

type ServerItem = GalleryPhotoItem | GalleryAlbumItem;

export type GallerySource = {
  key: string;
  mark: string;
  label: string;
  group?: GroupListItem;
};

// Home and Hillside become Ho and Hi. Identical names still need a numeric suffix.
function prefixes(names: string[]) {
  const initials = new Map<string, Set<string>>();
  for (const name of names) {
    const first = Array.from(name.trim())[0]?.toUpperCase() ?? '';
    const peers = initials.get(first);
    if (peers) peers.add(name);
    else initials.set(first, new Set([name]));
  }
  const result = new Map<string, string>();
  for (const [first, peers] of initials) {
    for (const name of peers) {
      const second = Array.from(name.trim())[1];
      result.set(name, peers.size > 1 && second ? first + second.toLowerCase() : first);
    }
  }
  return result;
}

export function gallerySources(servers: ServerConnection[], groups: GroupListItem[], items: GalleryItem[]) {
  const serverMarks = prefixes(servers.map((server) => server.label));
  const serverGroups = new Map<string, GroupListItem[]>();
  for (const group of groups) appendToGroup(serverGroups, group.serverId, group);
  const sources = new Map<string, GallerySource>();
  const marks = new Set<string>();
  const add = (key: string, initials: string, label: string, group?: GroupListItem) => {
    let mark = initials;
    for (let n = 2; marks.has(mark); n++) mark = initials + n;
    marks.add(mark);
    sources.set(key, { key, mark, label, group });
  };
  // Assign initials before filtering or paging so the same source keeps its mark.
  for (const server of servers) {
    const peers = serverGroups.get(server.id) ?? [];
    const groupMarks = prefixes(peers.map((group) => group.name));
    const name = serverLabel(server, servers);
    for (const group of peers) {
      const initials = serverMarks.get(server.label)! + groupMarks.get(group.name)!;
      add(getGroupKey(group), initials, `${name} / ${groupLabel(group, peers)}`, group);
    }
  }
  const visibleKeys = new Set<string>();
  for (const item of items) {
    if (item.type === 'device-photo') continue;
    const key = getGroupKey(item);
    visibleKeys.add(key);
    // The feed can arrive before group permissions, or while that request is failing.
    if (!sources.has(key)) {
      const name = serverLabel({ id: item.serverId, label: item.label, baseUrl: item.baseUrl }, servers);
      const initials = (serverMarks.get(item.label) ?? '') + (Array.from(item.groupName)[0]?.toUpperCase() ?? '');
      add(key, initials, `${name} / ${item.groupName}`);
    }
  }
  const visible = [...sources.values()].filter((source) => visibleKeys.has(source.key));
  return {
    sources,
    visible,
    showSources: visible.length > 0 && (sources.size > 1 || servers.length > 1),
    showSourceMarks: visible.length > 1,
  };
}

export type SelectedSource = GallerySource & {
  items: ServerItem[];
  photos: GalleryPhotoItem[];
  albums: GalleryAlbumItem[];
  incomplete: GalleryPhotoItem[];
};

export function gallerySelection(items: GalleryItem[], sources: Map<string, GallerySource>) {
  const bySource = new Map<string, SelectedSource>();
  for (const item of items) {
    if (item.type === 'device-photo') continue;
    const key = getGroupKey(item);
    let source = bySource.get(key);
    if (!source) {
      // Selected items can outlive a page refresh.
      const location = sources.get(key) ?? { key, mark: '', label: `${item.label} / ${item.groupName}` };
      source = { ...location, items: [], photos: [], albums: [], incomplete: [] };
      bySource.set(key, source);
    }
    source.items.push(item);
    if (item.type === 'album') source.albums.push(item);
    else if (item.incomplete || !item.version) source.incomplete.push(item);
    else source.photos.push(item);
  }
  const selected = [...bySource.values()];
  const group = selected.length === 1 ? selected[0].group : undefined;
  const mixed = selected.length > 1;
  const hasAlbums = selected.some((source) => source.albums.length);
  const incomplete = selected.some((source) => source.incomplete.length);
  const editable = selected.length > 0 && selected.every((source) => canEditGroup(source.group));
  return {
    selected,
    group,
    editable,
    mixed,
    hasAlbums,
    incomplete,
    canTransfer: editable && !hasAlbums && !incomplete,
    canTrash: editable && (!hasAlbums || !mixed),
  };
}
