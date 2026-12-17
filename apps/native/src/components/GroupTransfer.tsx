import { useRef, useState, type ReactNode } from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import {
  Button,
  Icon,
  InfoNote,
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
import { CompactStack, Row, Section, WrappingGrid, WrappingRow } from './layout';
import { ServerErrors } from './ServerErrors';

const Sources = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.default};
`;

const fieldStyle = { flexGrow: 1, flexShrink: 1, flexBasis: 210, minWidth: 0 };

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
    problem: (action: TransferAction) => string | undefined;
    skipExisting: boolean;
    pending: boolean;
  };
};

export function GroupTransferModal({ items, groupList, target, onSelect, onSubmit, files, children }: Props) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  const desktop = Platform.OS === 'web' && width > theme.breakpointNumbers.sm;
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
    return (
      <CompactStack key={key}>
        <Row>
          <Icon.Folder size={18} color={colors.primary.inverted} aria-hidden />
          <Text weight={700} style={{ flex: 1 }}>
            {count === 1 && item.name ? item.name : `${count} ${t('count.items', { count })}`}
          </Text>
        </Row>
        <WrappingRow>
          <Text.Label color={theme.colors.text.secondary}>{t('transfers.sources')}</Text.Label>
          {servers.length > 1 && <Text.S color={theme.colors.text.secondary}>{serverNames.get(item.serverId)}</Text.S>}
          <GroupBadge group={group} label={group ? groupLabel(group, groups) : item.groupId} wrap />
          {path ? <Text.S color={theme.colors.text.secondary}>/{path}</Text.S> : null}
        </WrappingRow>
      </CompactStack>
    );
  });
  const remote = target && selected && crossesServers(items, target);
  const acrossGroups = target && selected && crossesGroups(items, target);
  const note = [
    acrossGroups && t('transfers.access'),
    remote && t('transfers.keepOpen'),
    !files && t('gallery.transfer.help'),
    files && acrossGroups && !remote && t('files.keepExisting'),
    files?.skipExisting && t('files.skipExisting'),
  ]
    .filter(Boolean)
    .join('\n');
  const details = [
    remote && t('transfers.session'),
    !files && t('gallery.transfer.trash'),
    files && remote && t('transfers.trash'),
    files && remote && t('transfers.conflicts'),
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <Modal
      closeLabel={t('close')}
      accessibilityLabel={t('files.moveCopy')}
      style={desktop ? { width: 640, maxWidth: '100%' } : undefined}
    >
      <ModalTitle>{t('files.moveCopy')}</ModalTitle>
      <ServerErrors errors={groupErrors} />
      <Sources>
        {locations}
        {error?.source && (
          <Text.S role="alert" color={theme.colors.error.default}>
            {error.source}
          </Text.S>
        )}
      </Sources>
      <Section>
        <Row>
          <Icon.FolderInput size={20} color={colors.primary.inverted} aria-hidden />
          <Text weight={700}>{t('transfers.destination')}</Text>
        </Row>
        <WrappingGrid>
          <Select
            containerStyle={fieldStyle}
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
            containerStyle={fieldStyle}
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
        </WrappingGrid>
        {selected && children}
        {error?.folder && (
          <Text.S role="alert" color={theme.colors.error.default}>
            {error.folder}
          </Text.S>
        )}
      </Section>
      {note ? <InfoNote details={details ? { label: t('details'), text: details } : undefined}>{note}</InfoNote> : null}
      {files?.pending && <Text.S role="status">{t('transfers.status.local')}</Text.S>}
      <ModalButtons style={{ gap: 8, marginTop: 0, justifyContent: desktop ? 'flex-end' : 'center' }}>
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
