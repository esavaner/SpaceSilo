import type { DeviceMediaItem } from '../src/lib/device-media-library';

export function photo({
  id = 'photo',
  uri = `file:///${id}.jpg`,
  size = 3,
  modificationTime = 42,
}: { id?: string; uri?: string; size?: number | null; modificationTime?: number | null } = {}): DeviceMediaItem {
  const asset: Omit<DeviceMediaItem, 'id' | 'components'> = {
    platformAssetId: id,
    platform: 'android',
    uri,
    size,
    modificationTime,
    changeVersion: 'primary:volume:1:1',
    filename: `${id}.jpg`,
    type: 'photo',
    creationTime: 1,
    sourceAlbums: [],
    availability: 'available',
  };
  return {
    ...asset,
    id: `media:android:${id}`,
    components: [{ ...asset, identity: `android:${id}`, role: 'main', inCloud: false, mediaSubtypes: [] }],
  };
}
