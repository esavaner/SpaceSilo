import { Select } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { groupLabel } from '@/utils/group-transfers';
import { groupOption } from './GroupBadge';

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
          placeholder={groupPlaceholder}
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
