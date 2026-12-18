import { MenuAction, type PageOptionsDropdownState } from './dropdowns/PageOptions.dropdown';
import { Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';
import { archiveDownload, useDownload } from '../hooks/useDownload';
import { useServerContext } from '@/providers/ServerProvider';

type GroupItem = { serverId: string; groupId: string };
type Props =
  | { source: 'files'; items: (GroupItem & { uri: string })[] }
  | { source: 'gallery'; items: (GroupItem & { id: string })[] };

export function ArchiveButton(props: Props & Pick<PageOptionsDropdownState, 'closeAndRun'>) {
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
      <MenuAction
        label={download.zipLabel}
        icon={DownloadIcon}
        disabled={download.isPending || mixed || !server}
        hint={mixed && props.source === 'gallery' ? t('gallery.review.oneSource') : undefined}
        onPress={() =>
          props.closeAndRun(() => {
            if (!server || mixed) return;
            const items =
              props.source === 'files' ? props.items.map((file) => file.uri) : props.items.map((photo) => photo.id);
            download.mutate(archiveDownload(server.client, { groupId, source: props.source, items }));
          })
        }
      />
      {mixed && props.source === 'files' && (
        <Text.S color={theme.colors.text.secondary}>{t('downloadOneGroup')}</Text.S>
      )}
    </>
  );
}
