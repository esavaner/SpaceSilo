import { canEditShelf, getShelfKey, type ShelfListItem } from '@/hooks/useShelfList';
import type { ServerConnection } from '@/providers/ServerProvider';
import { appendToGroup } from '@repo/shared/common';
import { shelfLabel, serverLabel } from '@/utils/shelf-transfers';
import type { GalleryAlbumItem, GalleryItem, GalleryPhotoItem } from './GalleryBrowserGrid';

type ServerItem = GalleryPhotoItem | GalleryAlbumItem;

export type GallerySource = {
  key: string;
  mark: string;
  label: string;
  shelf?: ShelfListItem;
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

export function gallerySources(servers: ServerConnection[], shelves: ShelfListItem[], items: GalleryItem[]) {
  const serverMarks = prefixes(servers.map((server) => server.label));
  const serverShelves = new Map<string, ShelfListItem[]>();
  for (const shelf of shelves) appendToGroup(serverShelves, shelf.serverId, shelf);
  const sources = new Map<string, GallerySource>();
  const marks = new Set<string>();
  const add = (key: string, initials: string, label: string, shelf?: ShelfListItem) => {
    let mark = initials;
    for (let n = 2; marks.has(mark); n++) mark = initials + n;
    marks.add(mark);
    sources.set(key, { key, mark, label, shelf });
  };
  // Assign initials before filtering or paging so the same source keeps its mark.
  for (const server of servers) {
    const peers = serverShelves.get(server.id) ?? [];
    const shelfMarks = prefixes(peers.map((shelf) => shelf.name));
    const name = serverLabel(server, servers);
    for (const shelf of peers) {
      const initials = serverMarks.get(server.label)! + shelfMarks.get(shelf.name)!;
      add(getShelfKey(shelf), initials, `${name} / ${shelfLabel(shelf, peers)}`, shelf);
    }
  }
  const visibleKeys = new Set<string>();
  for (const item of items) {
    if (item.type === 'device-photo') continue;
    const key = getShelfKey(item);
    visibleKeys.add(key);
    // The feed can arrive before shelf permissions, or while that request is failing.
    if (!sources.has(key)) {
      const name = serverLabel({ id: item.serverId, label: item.label, baseUrl: item.baseUrl }, servers);
      const initials = (serverMarks.get(item.label) ?? '') + (Array.from(item.shelfName)[0]?.toUpperCase() ?? '');
      add(key, initials, `${name} / ${item.shelfName}`);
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
    const key = getShelfKey(item);
    let source = bySource.get(key);
    if (!source) {
      // Selected items can outlive a page refresh.
      const location = sources.get(key) ?? { key, mark: '', label: `${item.label} / ${item.shelfName}` };
      source = { ...location, items: [], photos: [], albums: [], incomplete: [] };
      bySource.set(key, source);
    }
    source.items.push(item);
    if (item.type === 'album') source.albums.push(item);
    else if (item.incomplete || !item.version) source.incomplete.push(item);
    else source.photos.push(item);
  }
  const selected = [...bySource.values()];
  const shelf = selected.length === 1 ? selected[0].shelf : undefined;
  const mixed = selected.length > 1;
  const hasAlbums = selected.some((source) => source.albums.length);
  const incomplete = selected.some((source) => source.incomplete.length);
  const editable = selected.length > 0 && selected.every((source) => canEditShelf(source.shelf));
  return {
    selected,
    shelf,
    editable,
    mixed,
    hasAlbums,
    incomplete,
    canTransfer: editable && !hasAlbums && !incomplete,
    canTrash: editable && (!hasAlbums || !mixed),
  };
}
