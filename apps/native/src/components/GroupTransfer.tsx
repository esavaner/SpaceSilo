import { useRef, useState, type ReactNode } from 'react';
import { useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import {
  Button,
  Icon,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { canEditGroup, compareGroups, getGroupKey, type useGroupList } from '@/hooks/useGroupList';
import { useServerContext, type ServerConnection } from '@/providers/ServerProvider';
import {
  crossesGroups,
  crossesServers,
  groupLabel,
  needsSourceEdit,
  type GroupLocation,
  type TransferAction,
} from '@/utils/group-transfers';
import { GroupBadge } from './GroupBadge';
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

function TransferCards({ source, children, count }: { source: ReactNode; children: ReactNode; count: number }) {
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
          <Text.Caption color={theme.colors.text.secondary}>
            {count} {t('count.items', { count })}
          </Text.Caption>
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

function serverLabel(server: ServerConnection, servers: ServerConnection[]) {
  const duplicate = servers.some(({ id, label }) => id !== server.id && label === server.label);
  return duplicate ? `${server.label} · ${server.baseUrl}` : server.label;
}

type Props = {
  items: TransferItem[];
  groupList: ReturnType<typeof useGroupList>;
  children?: ReactNode;
  target?: GroupLocation;
  onSelect: (target?: GroupLocation) => void;
  onSubmit: (action: TransferAction, target: GroupLocation, labels: Map<string, string>) => void | Promise<void>;
  files?: {
    sourcePath: string;
    dropTargets?: GroupLocation[];
    breadcrumb: ReactNode;
    problem: (action: TransferAction) => string | undefined;
    skipExisting: boolean;
    pending: boolean;
  };
};

export function GroupTransferModal({ items, groupList, target, onSelect, onSubmit, files, children }: Props) {
  const { t } = useTranslation();
  const { closeModal, isClosing } = useModal();
  const submitting = useRef(false);
  const { servers, filteredServers } = useServerContext();
  const { groups, groupErrors, isFetchingGroupsOn } = groupList;
  const [requestedServerId, setServerId] = useState('');
  const serverId = target?.serverId ?? requestedServerId;
  const [attempt, setAttempt] = useState<TransferAction>();
  const sources = new Map<string, { item: TransferItem; count: number }>();
  for (const item of items) {
    const key = getGroupKey(item);
    const source = sources.get(key);
    if (source) source.count++;
    else sources.set(key, { item, count: 1 });
  }
  const byKey = new Map(groups.map((group) => [getGroupKey(group), group]));
  const serverNames = new Map(servers.map((server) => [server.id, serverLabel(server, servers)]));
  const dropTargets = files?.dropTargets;
  const destinations = filteredServers.filter(
    (server) => !dropTargets || dropTargets.some((d) => d.serverId === server.id)
  );
  const options = groups
    .filter((group) => {
      if (group.serverId !== serverId || !canEditGroup(group)) return false;
      const key = getGroupKey(group);
      if (dropTargets) return dropTargets.some((d) => getGroupKey(d) === key);
      return Boolean(files) || sources.size > 1 || !sources.has(key);
    })
    .sort(compareGroups)
    .map((group) => {
      const label = groupLabel(group, groups);
      return { value: getGroupKey(group), label, content: <GroupBadge group={group} label={label} wrap /> };
    });
  const selected = target && options.find((option) => option.value === getGroupKey(target));
  const noGroups = isFetchingGroupsOn(serverId)
    ? t('loading')
    : t(files ? 'files.noWritableDestination' : 'gallery.transfer.noDestination');
  const validate = (action: TransferAction) => {
    if (!serverId) return { server: t('transfers.selectServer') };
    if (
      !destinations.some((server) => server.id === serverId) ||
      groupErrors.some((error) => error.serverId === serverId)
    )
      return { server: t('transfers.unavailable') };
    if (isFetchingGroupsOn(serverId)) return { group: t('transfers.checkingAccess') };
    if (!target || !selected)
      return { group: target ? t('transfers.unavailable') : options.length ? t('groups.select') : noGroups };
    for (const [key, { item }] of sources) {
      if (isFetchingGroupsOn(item.serverId)) return { source: t('transfers.checkingAccess') };
      const group = byKey.get(key);
      if (!group || groupErrors.some((error) => error.serverId === item.serverId))
        return { source: t('transfers.unavailable') };
      if (!canEditGroup(group) && (!files || needsSourceEdit(item, target, action)))
        return { source: t(files ? 'transfers.readOnly' : 'gallery.transfer.edit') };
    }
    const folder = files?.problem(action);
    if (folder) return { folder };
  };
  const error = attempt && validate(attempt);
  const submit = async (action: TransferAction) => {
    if (submitting.current || files?.pending || isClosing) return;
    if (validate(action) || !target) {
      setAttempt(action);
      return;
    }
    setAttempt(undefined);
    const labels = new Map(
      groups.map((group) => {
        const name = groupLabel(group, groups);
        const server = serverNames.get(group.serverId);
        return [getGroupKey(group), servers.length > 1 && server ? `${server} · ${name}` : name];
      })
    );
    submitting.current = true;
    try {
      await onSubmit(action, target, labels);
    } finally {
      submitting.current = false;
    }
  };
  const path = files?.sourcePath;
  const locations = [...sources].map(([key, { item, count }]) => {
    const group = byKey.get(key);
    const detail =
      count === 1 && item.name
        ? [path, item.name].filter(Boolean).join('/')
        : [`${count} ${t('count.items', { count })}`, path && '/' + path].filter(Boolean).join(' · ');
    return (
      <Details key={key} style={{ alignItems: 'flex-start' }}>
        {servers.length > 1 && <Text weight={700}>{serverNames.get(item.serverId)}</Text>}
        <GroupBadge group={group} label={group ? groupLabel(group, groups) : item.groupId} wrap />
        <Text.S color={theme.colors.text.secondary}>{detail}</Text.S>
      </Details>
    );
  });
  const remote = target && selected && crossesServers(items, target);
  const acrossGroups = target && selected && crossesGroups(items, target);
  const help = [
    !files && t('gallery.transfer.help'),
    !files && t('gallery.transfer.trash'),
    remote && t('transfers.session'),
    files && remote && t('transfers.trash'),
    files && acrossGroups && t(remote ? 'transfers.conflicts' : 'files.keepExisting'),
    files?.skipExisting && t('files.skipExisting'),
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.moveCopy')}>
      <ModalTitle>{t('files.moveCopy')}</ModalTitle>
      <ServerErrors errors={groupErrors} />
      <TransferCards
        count={items.length}
        source={
          <>
            {locations}
            {error?.source && (
              <Text.S role="alert" color={theme.colors.error.default}>
                {error.source}
              </Text.S>
            )}
          </>
        }
      >
        <Select
          label={t('server')}
          placeholder={t('transfers.selectServer')}
          closeLabel={t('close')}
          options={destinations.map((server) => ({ value: server.id, label: serverNames.get(server.id)! }))}
          value={serverId}
          error={error?.server}
          onValueChange={(id) => {
            if (id === serverId) return;
            setAttempt(undefined);
            setServerId(id);
            onSelect(undefined);
          }}
        />
        <Select
          label={t('group')}
          placeholder={t('groups.select')}
          noOptionsLabel={serverId ? noGroups : t('transfers.selectServer')}
          closeLabel={t('close')}
          options={options}
          value={selected?.value ?? ''}
          error={error?.group}
          onValueChange={(key) => {
            const group = byKey.get(key);
            if (!group || key === selected?.value) return;
            setAttempt(undefined);
            onSelect({ serverId, groupId: group.id });
          }}
        />
        {selected && files?.breadcrumb}
        {error?.folder && (
          <Text.S role="alert" color={theme.colors.error.default}>
            {error.folder}
          </Text.S>
        )}
      </TransferCards>
      {selected && children}
      {acrossGroups && <Text.S>{t('transfers.access')}</Text.S>}
      {help ? <Text.S color={theme.colors.text.secondary}>{help}</Text.S> : null}
      {files?.pending && <Text.S role="status">{t('transfers.status.local')}</Text.S>}
      <ModalButtons>
        <Button variant="tertiary" onPress={closeModal}>
          {t(files?.pending ? 'close' : 'cancel')}
        </Button>
        <Button variant="secondary" onPress={() => submit('copy')}>
          {t('files.copyHere')}
        </Button>
        <Button onPress={() => submit('move')}>{t('files.moveHere')}</Button>
      </ModalButtons>
    </Modal>
  );
}
