import { InsetPanel, SecondaryText } from './layout';
import { EmptyState, InputInfo, Select, Text } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { getGroupKey } from '@/hooks/useGroupList';
import type { FileFolder } from '@/hooks/useFileList';
import type { useGroupDestination } from '@/hooks/useGroupDestination';
import type { useUploadDestination } from '@/hooks/useUploadDestination';
import { groupLabel } from '@/utils/group-transfers';
import { groupOption } from './GroupBadge';

type Props = {
  destination: ReturnType<typeof useGroupDestination | typeof useUploadDestination>;
  showGroupSelect?: boolean;
};

export const GroupDestinationFields = ({ destination, showGroupSelect = true }: Props) => {
  const { t } = useTranslation();
  const personal = t('personal');
  return (
    <>
      {destination.availableServers.length > 1 ? (
        <Select
          label={t('server')}
          closeLabel={t('close')}
          options={destination.availableServers.map((server) => ({ value: server.id, label: server.label }))}
          value={destination.selectedServerId}
          onValueChange={destination.selectServer}
        />
      ) : null}

      {showGroupSelect && destination.serverGroups.length > 0 ? (
        <Select
          label={t('belongsTo')}
          placeholder={t('groups.select')}
          closeLabel={t('close')}
          options={destination.serverGroups.map((group) => {
            const name = groupLabel(group, destination.serverGroups);
            const label = group.personal && group.name !== personal ? `${name} · ${personal}` : name;
            return groupOption(group, getGroupKey(group), label);
          })}
          value={destination.targetGroup ? getGroupKey(destination.targetGroup) : ''}
          onValueChange={destination.selectGroup}
        />
      ) : null}
    </>
  );
};

export function FolderDestination({ folder }: { folder?: FileFolder }) {
  const { t } = useTranslation();
  return (
    <InsetPanel>
      <Text.Label>{t('files.upload.destination')}</Text.Label>
      <Text.S>{[folder?.label, folder?.path].filter(Boolean).join(' / ') || t('home')}</Text.S>
    </InsetPanel>
  );
}

export function GroupDestinationStatus({
  destination,
  submitted,
  groupRequired,
}: Pick<Props, 'destination'> & { submitted: boolean; groupRequired: string }) {
  const { t } = useTranslation();
  if (destination.targetGroup) return null;
  if (destination.isGroupsLoading) return <SecondaryText>{t('loading')}</SecondaryText>;
  return submitted ? <InputInfo error>{groupRequired}</InputInfo> : <EmptyState description={groupRequired} />;
}
