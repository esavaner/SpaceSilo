import { Button, Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';
import { archiveDownload, useDownload } from '../hooks/useDownload';
import { useServerContext } from '@/providers/ServerProvider';

type GroupItem = { serverId: string; groupId: string };
type Props =
  | { source: 'files'; items: (GroupItem & { uri: string })[] }
  | { source: 'gallery'; items: (GroupItem & { id: string })[] };

export function ArchiveButton(props: Props) {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const download = useDownload();
  const first = props.items[0];
  if (!first || Platform.isTV) return null;
  const { serverId, groupId } = first;
  const server = servers.find((item) => item.id === serverId);
  const mixed = props.items.some((item) => item.serverId !== serverId || item.groupId !== groupId);
  const { DownloadIcon } = download;
  return (
    <>
      <Button
        variant="tertiary"
        loading={download.isPending}
        disabled={download.isPending || mixed || !server}
        onPress={() => {
          if (!server || mixed) return;
          const items =
            props.source === 'files' ? props.items.map((file) => file.uri) : props.items.map((photo) => photo.id);
          download.mutate(archiveDownload(server.client, { groupId, source: props.source, items }));
        }}
      >
        <DownloadIcon size={18} aria-hidden />
        {download.zipLabel}
      </Button>
      {mixed && <Text.S color={theme.colors.text.secondary}>{t('downloadOneGroup')}</Text.S>}
    </>
  );
}
