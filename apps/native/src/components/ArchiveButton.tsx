import { MenuAction } from './dropdowns/PageOptions.dropdown';
import { Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';
import { archiveDownload, useDownload } from '../hooks/useDownload';
import { useServerContext } from '@/providers/ServerProvider';
import { crossesShelves } from '@/utils/shelf-transfers';

type Props = { items: { serverId: string; shelfId: string; uri: string }[] };

export function ArchiveButton({ items }: Props) {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const download = useDownload();
  const first = items[0];
  if (!first || Platform.isTV) return null;
  const { serverId, shelfId } = first;
  const server = servers.find((item) => item.id === serverId);
  const mixed = crossesShelves(items, first);
  const { DownloadIcon } = download;
  return (
    <>
      <MenuAction
        label={download.zipLabel}
        icon={DownloadIcon}
        disabled={download.isPending || mixed || !server}
        onPress={() => {
          if (!server || mixed) return;
          download.mutate(
            archiveDownload(server.client, { shelfId, source: 'files', items: items.map((file) => file.uri) })
          );
        }}
      />
      {mixed && <Text.S color={theme.colors.text.secondary}>{t('downloads.oneShelf')}</Text.S>}
    </>
  );
}
