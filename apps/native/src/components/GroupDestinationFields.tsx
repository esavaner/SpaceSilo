import { Select } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';

type Props = {
  destination: {
    availableServers: ServerConnectionWithClient[];
    selectedServerId: string;
    selectServer: (id: string) => void;
    serverGroups: GroupListItem[];
    targetGroup: GroupListItem | null;
    selectGroup: (key: string) => void;
  };
  groupPlaceholder?: string;
  showGroupSelect?: boolean;
};

export const GroupDestinationFields = ({ destination, groupPlaceholder, showGroupSelect = true }: Props) => {
  const { t } = useTranslation();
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
          label={t('common.labels.belongsTo')}
          placeholder={groupPlaceholder}
          closeLabel={t('close')}
          options={destination.serverGroups.map((group) => ({
            value: getGroupKey(group),
            label: group.personal ? `${group.name} · ${t('personal')}` : group.name,
          }))}
          value={destination.targetGroup ? getGroupKey(destination.targetGroup) : ''}
          onValueChange={destination.selectGroup}
        />
      ) : null}
    </>
  );
};
