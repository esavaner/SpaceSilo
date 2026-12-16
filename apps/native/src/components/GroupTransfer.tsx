import type { ReactNode } from 'react';
import { useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { Icon, Select, Text, theme, useThemeColors } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { canEditGroup, compareGroups, getGroupKey, useGroupList, type GroupListItem } from '@/hooks/useGroupList';
import { useServerContext, type ServerConnection } from '@/providers/ServerProvider';
import {
  crossesServers,
  groupLabel,
  needsSourceEdit,
  type GroupLocation,
  type TransferAction,
} from '@/utils/group-transfers';
import { groupOption } from './GroupBadge';
import { ConfirmModal } from './modals/Confirm.modal';
import { ServerErrors } from './ServerErrors';

const Route = styled.View<{ $horizontal: boolean }>`
  flex-direction: ${({ $horizontal }) => ($horizontal ? 'row' : 'column')};
  gap: ${theme.spacing[200]};
  max-width: 100%;
`;

const LocationCard = styled.View<{ $horizontal: boolean; $destination?: boolean }>`
  flex: ${({ $horizontal }) => ($horizontal ? '1 1 0px' : '0 0 auto')};
  min-width: 0;
  padding: ${theme.spacing[400]};
  gap: ${theme.spacing[300]};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $destination }) => ($destination ? theme.colors.tertiary.hover : theme.colors.surface.default)};
`;

const Heading = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const Direction = styled.View`
  align-self: center;
  padding: ${theme.spacing[100]};
`;

const Details = styled.View`
  gap: ${theme.spacing[100]};
`;

function TransferLocation({ label, detail }: { label: string; detail?: string }) {
  return (
    <Details>
      <Text weight={700}>{label}</Text>
      {detail && <Text.S color={theme.colors.text.secondary}>{detail}</Text.S>}
    </Details>
  );
}

function TransferCards({ source, children }: { source: ReactNode; children: ReactNode }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { width, fontScale } = useWindowDimensions();
  const horizontal = width >= 640 && width / fontScale >= 560;
  return (
    <Route $horizontal={horizontal} style={{ width: horizontal ? 640 : '100%' }}>
      <LocationCard $horizontal={horizontal}>
        <Heading>
          <Icon.Folder size={18} color={colors.text.secondary} aria-hidden />
          <Text.Label color={theme.colors.text.secondary}>{t('transfers.sources')}</Text.Label>
        </Heading>
        {source}
      </LocationCard>
      <Direction>
        <Icon.ArrowRight
          size={22}
          color={colors.primary.inverted}
          style={horizontal ? undefined : { transform: [{ rotate: '90deg' }] }}
          aria-hidden
        />
      </Direction>
      <LocationCard $horizontal={horizontal} $destination>
        <Heading>
          <Icon.FolderInput size={18} color={colors.primary.inverted} aria-hidden />
          <Text.Label color={theme.colors.text.secondary}>{t('transfers.to')}</Text.Label>
        </Heading>
        {children}
      </LocationCard>
    </Route>
  );
}

type TransferItem = GroupLocation & { name?: string };

function locationLabel(group: GroupListItem, groups: GroupListItem[], servers: ServerConnection[]) {
  const label = groupLabel(group, groups);
  const server = servers.find(({ id }) => id === group.serverId);
  if (!server || servers.length === 1) return label;
  const duplicate = servers.some(({ id, label }) => id !== server.id && label === server.label);
  return [server.label, duplicate && server.baseUrl, label].filter(Boolean).join(' · ');
}

type RouteProps = {
  items: TransferItem[];
  groups: GroupListItem[];
  sourcePath?: string;
  children: ReactNode;
};

export function GroupTransferRoute({ items, groups, sourcePath, children }: RouteProps) {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const sources = new Map<string, { count: number; name?: string }>();
  for (const item of items) {
    const key = getGroupKey(item);
    const source = sources.get(key);
    if (source) source.count++;
    else sources.set(key, { count: 1, name: item.name });
  }
  const locations = [...sources].map(([id, { count, name }]) => {
    const group = groups.find((candidate) => getGroupKey(candidate) === id);
    const detail =
      count === 1 && name
        ? [sourcePath, name].filter(Boolean).join('/')
        : [`${count} ${t('count.items', { count })}`, sourcePath && '/' + sourcePath].filter(Boolean).join(' · ');
    return <TransferLocation key={id} label={group ? locationLabel(group, groups, servers) : id} detail={detail} />;
  });
  return <TransferCards source={locations}>{children}</TransferCards>;
}

type DestinationProps = {
  groups: GroupListItem[];
  target?: GroupLocation;
  disabled?: boolean;
  onSelect: (group: GroupListItem) => void;
};

export function GroupTransferDestination({ groups, target, disabled, onSelect }: DestinationProps) {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  return (
    <Select
      hideLabel
      disabled={disabled}
      label={t('transfers.destination')}
      placeholder={t('groups.select')}
      closeLabel={t('close')}
      value={target ? getGroupKey(target) : ''}
      options={groups
        .filter(canEditGroup)
        .sort(compareGroups)
        .map((group) => groupOption(group, getGroupKey(group), locationLabel(group, groups, servers)))}
      onValueChange={(key) => {
        const group = groups.find((candidate) => getGroupKey(candidate) === key);
        if (group && canEditGroup(group)) onSelect(group);
      }}
    />
  );
}

type ConfirmationProps = {
  action: TransferAction;
  items: TransferItem[];
  target: GroupLocation;
  sourcePath?: string;
  destinationPath?: string;
  help?: string;
  loading: boolean;
  onConfirm: (labels: Map<string, string>) => void;
};

export function GroupTransferConfirmation({
  action,
  items,
  target,
  sourcePath,
  destinationPath,
  help,
  loading,
  onConfirm,
}: ConfirmationProps) {
  const { t } = useTranslation();
  const { servers, filteredServers } = useServerContext();
  const involved = new Set([...items.map((item) => item.serverId), target.serverId]);
  const { groups, isGroupsLoading, isGroupsFetching, groupErrors } = useGroupList({
    serverScope: filteredServers.filter(({ id }) => involved.has(id)),
  });
  const labels = new Map(groups.map((group) => [getGroupKey(group), locationLabel(group, groups, servers)]));
  const available = [...items, target].every((location) => {
    const group = groups.find((candidate) => getGroupKey(candidate) === getGroupKey(location));
    return group && (canEditGroup(group) || !needsSourceEdit(location, target, action));
  });
  const remote = crossesServers(items, target);
  const disabled = !available || isGroupsFetching || groupErrors.length > 0;
  return (
    <ConfirmModal
      title={t(
        remote
          ? action === 'move'
            ? 'transfers.moveServers'
            : 'transfers.copyServers'
          : action === 'move'
            ? 'transfers.move'
            : 'transfers.copy',
        { count: items.length }
      )}
      confirmLabel={t(action)}
      loading={loading}
      confirmDisabled={disabled}
      closeOnConfirm={false}
      onConfirm={() => {
        if (!disabled && !loading) onConfirm(labels);
      }}
    >
      <ServerErrors errors={groupErrors} />
      {available ? (
        <>
          <GroupTransferRoute items={items} groups={groups} sourcePath={sourcePath}>
            <TransferLocation label={labels.get(getGroupKey(target)) ?? target.groupId} detail={destinationPath} />
          </GroupTransferRoute>
          <Details>
            <Text.S>{t('transfers.access')}</Text.S>
            {help && <Text.S color={theme.colors.text.secondary}>{help}</Text.S>}
          </Details>
        </>
      ) : (
        <Text>{t(isGroupsLoading ? 'loading' : 'transfers.unavailable')}</Text>
      )}
    </ConfirmModal>
  );
}
