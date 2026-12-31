import { hasShelfAccess, remoteFileSourceAccess, type TransferAction } from '@repo/shared/common';
import { useRef, useState, type ReactNode } from 'react';
import {
  Button,
  Icon,
  InfoNote,
  InputInfo,
  Modal,
  ModalButtons,
  Select,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { canEditShelf, compareShelves, getShelfKey, type useShelfList } from '@/hooks/useShelfList';
import { useServerContext } from '@/providers/ServerProvider';
import { crossesShelves, crossesServers, shelfLabel, serverLabel, type ShelfLocation } from '@/utils/shelf-transfers';
import { ShelfBadge, shelfOption } from './ShelfBadge';
import { CompactStack, InsetPanel, Row, SecondaryText, Section, WrappingGrid, WrappingRow } from './layout';
import { ServerErrors } from './ServerErrors';

const fieldStyle = { flexGrow: 1, flexShrink: 1, flexBasis: 210, minWidth: 0 };

type TransferItem = ShelfLocation & { name?: string };

type Props = {
  items: TransferItem[];
  shelfList: ReturnType<typeof useShelfList>;
  children?: ReactNode;
  target?: ShelfLocation;
  onSelect: (target?: ShelfLocation) => void;
  onSubmit: (action: TransferAction, target: ShelfLocation, labels: Map<string, string>) => void | Promise<void>;
  files?: {
    sourcePath: string;
    dropTargets?: ShelfLocation[];
    problem: (action: TransferAction) => string | undefined;
    skipExisting: boolean;
    pending?: TransferAction;
  };
};

export function ShelfTransferModal({ items, shelfList, target, onSelect, onSubmit, files, children }: Props) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { closeModal, isClosing } = useModal();
  const submitting = useRef(false);
  const { servers, filteredServers } = useServerContext();
  const { shelves, shelvesByKey: byKey, shelfErrors, isFetchingShelvesOn } = shelfList;
  const [requestedServerId, setServerId] = useState('');
  const serverId = target?.serverId ?? requestedServerId;
  const [attempt, setAttempt] = useState<TransferAction>();
  const sources = new Map<string, { item: TransferItem; count: number }>();
  for (const item of items) {
    const key = getShelfKey(item);
    const source = sources.get(key);
    if (source) source.count++;
    else sources.set(key, { item, count: 1 });
  }
  const serverNames = new Map(servers.map((server) => [server.id, serverLabel(server, servers)]));
  const dropTargets = files?.dropTargets;
  const destinations = filteredServers.filter(
    (server) => !dropTargets || dropTargets.some((d) => d.serverId === server.id)
  );
  const options = shelves
    .filter((shelf) => {
      if (shelf.serverId !== serverId || !canEditShelf(shelf)) return false;
      const key = getShelfKey(shelf);
      if (dropTargets) return dropTargets.some((d) => getShelfKey(d) === key);
      return Boolean(files) || sources.size > 1 || !sources.has(key);
    })
    .sort(compareShelves)
    .map((shelf) => shelfOption(shelf, getShelfKey(shelf), shelfLabel(shelf, shelves)));
  const selected = target && options.find((option) => option.value === getShelfKey(target));
  const noShelves = isFetchingShelvesOn(serverId)
    ? t('loading')
    : t(files ? 'files.noWritableDestination' : 'gallery.transfer.noDestination');
  const validate = (action: TransferAction) => {
    if (!serverId) return { server: t('transfers.selectServer') };
    if (
      !destinations.some((server) => server.id === serverId) ||
      shelfErrors.some((error) => error.serverId === serverId)
    )
      return { server: t('transfers.unavailable') };
    if (isFetchingShelvesOn(serverId)) return { shelf: t('transfers.checkingAccess') };
    if (!target || !selected)
      return { shelf: target ? t('transfers.unavailable') : options.length ? t('shelves.select') : noShelves };
    for (const [key, { item }] of sources) {
      if (isFetchingShelvesOn(item.serverId)) return { source: t('transfers.checkingAccess') };
      const shelf = byKey.get(key);
      if (!shelf || shelfErrors.some((error) => error.serverId === item.serverId))
        return { source: t('transfers.unavailable') };
      const required = files && item.serverId !== target.serverId ? remoteFileSourceAccess(action) : 'edit';
      if (!hasShelfAccess(shelf.access, required))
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
      shelves.map((shelf) => {
        const name = shelfLabel(shelf, shelves);
        const server = serverNames.get(shelf.serverId);
        return [getShelfKey(shelf), servers.length > 1 && server ? `${server} · ${name}` : name];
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
    const shelf = byKey.get(key);
    return (
      <CompactStack key={key}>
        <Row>
          <Icon.Folder size={18} color={colors.primary.inverted} aria-hidden />
          <Text weight={700} style={{ flex: 1 }}>
            {count === 1 && item.name ? item.name : `${count} ${t('count.item', { count })}`}
          </Text>
        </Row>
        <WrappingRow>
          <Text.Label color={theme.colors.text.secondary}>{t('transfers.sources')}</Text.Label>
          {servers.length > 1 && (
            <SecondaryText style={{ maxWidth: '100%' }}>{serverNames.get(item.serverId)}</SecondaryText>
          )}
          <ShelfBadge shelf={shelf} label={shelf ? shelfLabel(shelf, shelves) : item.shelfId} wrap />
          {path ? <SecondaryText style={{ maxWidth: '100%' }}>/{path}</SecondaryText> : null}
        </WrappingRow>
      </CompactStack>
    );
  });
  const remote = target && selected && crossesServers(items, target);
  const acrossShelves = target && selected && crossesShelves(items, target);
  const note = [
    acrossShelves && t('transfers.access'),
    remote && t('transfers.keepOpen'),
    !files && t('gallery.transfer.help'),
    files && acrossShelves && !remote && t('files.keepExisting'),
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
    <Modal size="wide" closeLabel={t('close')} title={t('files.moveCopy')}>
      <ServerErrors errors={shelfErrors} />
      <InsetPanel style={{ gap: 8 }}>
        {locations}
        {error?.source && <InputInfo error>{error.source}</InputInfo>}
      </InsetPanel>
      <Section>
        <Row>
          <Icon.FolderInput size={20} color={colors.primary.inverted} aria-hidden />
          <Text weight={700}>{t('transfers.destination')}</Text>
        </Row>
        <WrappingGrid>
          <Select
            required
            disabled={!!files?.pending}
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
            required
            disabled={!!files?.pending}
            containerStyle={fieldStyle}
            label={t('shelf')}
            placeholder={t('shelves.select')}
            noOptionsLabel={serverId ? noShelves : t('transfers.selectServer')}
            closeLabel={t('close')}
            options={options}
            value={selected?.value ?? ''}
            error={error?.shelf}
            onValueChange={(key) => {
              const shelf = byKey.get(key);
              if (!shelf || key === selected?.value) return;
              setAttempt(undefined);
              onSelect({ serverId, shelfId: shelf.id });
            }}
          />
        </WrappingGrid>
        {selected && children}
        {error?.folder && <InputInfo error>{error.folder}</InputInfo>}
      </Section>
      {note ? <InfoNote details={details ? { label: t('details'), text: details } : undefined}>{note}</InfoNote> : null}
      {files?.pending && <Text.S role="status">{t('transfers.status.local')}</Text.S>}
      <ModalButtons>
        <Button variant="tertiary" onPress={closeModal}>
          {t(files?.pending ? 'close' : 'cancel')}
        </Button>
        <Button
          variant="secondary"
          loading={files?.pending === 'copy'}
          disabled={files?.pending === 'move'}
          onPress={() => submit('copy')}
        >
          {t('files.copyHere')}
        </Button>
        <Button loading={files?.pending === 'move'} disabled={files?.pending === 'copy'} onPress={() => submit('move')}>
          {t('files.moveHere')}
        </Button>
      </ModalButtons>
    </Modal>
  );
}
