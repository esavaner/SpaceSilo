import { CompactStack, FormActions, ItemDetails, Row } from './layout';
import {
  Button,
  EmptyState,
  Icon,
  Modal,
  ModalButtons,
  Pagination,
  ProgressBar,
  Text,
  theme,
  useModal,
  usePagination,
  useThemeColors,
} from '@repo/shared/native';
import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import type { DeviceMediaUploadItem } from '@/providers/DeviceMediaUploadProvider';
import type { FileUploadItem } from '@/providers/FileUploadProvider';
import type { TransferJob } from '@/providers/TransferProvider';
import { tApiErr } from '@/i18n/translate';
import { isUploadFinished, prioritizeUploadQueue, uploadStatusKey } from '@/utils/upload-summary';
import { fileSize } from '@/utils/common';
import { syncErrorText } from '@/utils/device-media-sync-text';

const pageSize = 20;

type QueueItem = FileUploadItem | DeviceMediaUploadItem | TransferJob;

type QueueActions = {
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  uploading: boolean;
};

const QueueList = styled.View`
  background-color: ${theme.colors.surface.medium};
  gap: ${theme.borderWeight[25]};
`;

const Entry = styled(Row)`
  align-items: flex-start;
  padding: ${theme.spacing[200]} 0;
  background-color: ${theme.colors.surface.weak};
`;

const Metadata = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  column-gap: ${theme.spacing[150]};
`;

export function QueueCancelButton({ children, onPress }: { children: string; onPress: () => void }) {
  return (
    <Button variant="tertiary" onPress={onPress}>
      <Text.S weight={600} color={theme.colors.text.error} style={{ flexShrink: 1 }}>
        {children}
      </Text.S>
    </Button>
  );
}

function queueStatus(item: QueueItem, colors: ReturnType<typeof useThemeColors>) {
  const muted = colors.text.muted;
  switch (item.status) {
    case 'uploaded':
    case 'moved':
    case 'copied':
      return { Icon: Icon.CircleCheck, color: colors.text.success };
    case 'failed':
      return { Icon: Icon.TriangleExclamationPoint, color: colors.text.error };
    case 'suspended':
      return { Icon: Icon.Pause, color: muted };
    case 'canceled':
      return { Icon: Icon.Ban, color: muted };
    case 'skipped':
      return { Icon: Icon.Info, color: muted };
    case 'uploading':
      return { Icon: Icon.CloudUpload, color: colors.primary.inverted };
    case 'relaying':
      return { Icon: Icon.ArrowRight, color: colors.primary.inverted };
    default: {
      const photo = 'deviceItem' in item || ('run' in item ? item.kind : item.target.kind) === 'gallery';
      return { Icon: photo ? Icon.Image : Icon.FileText, color: muted };
    }
  }
}

function queueNote(t: TFunction, item: QueueItem) {
  if ('deviceItem' in item)
    return item.placement === 'not-in-target-album' ? t('phone.upload.missingAlbum') : undefined;
  if (!('run' in item)) return item.warning;
  if (item.kind !== 'gallery') {
    return `${item.source.label} /${item.uri} → ${item.destination.label} /${item.filePath ?? item.path}`;
  }
  return [
    `${item.source.label} → ${item.destination.label}`,
    item.filePath,
    item.status === 'skipped' && t('gallery.transfer.skipped'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function UploadRow({ item, uploading, onCancel, onRetry }: QueueActions & { item: QueueItem }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const device = 'deviceItem' in item;
  const transfer = 'run' in item;
  const section = transfer ? 'transfers' : 'uploads';
  const failed = item.status === 'failed';
  const error = transfer
    ? failed && tApiErr(t, item.error, 'transfers.interrupted')
    : device && item.error
      ? syncErrorText(t, item.error)
      : item.error;
  const note = queueNote(t, item);

  const cancelLabel = t(`${section}.cancel`, { name: item.name });
  const canRetry = failed || (!device && item.status === 'canceled');
  const cleanup = transfer && canRetry && item.action === 'move' && item.filePath;
  const moving = item.status === 'uploading' || item.status === 'relaying';
  const progress = Math.max(0, Math.min(100, item.progress));
  const { Icon: StatusIcon, color } = queueStatus(item, colors);

  return (
    <Entry>
      <StatusIcon size={18} color={color} style={{ marginTop: 1 }} aria-hidden />
      <ItemDetails>
        <Row>
          <ItemDetails>
            <Text.S weight={600} numberOfLines={2}>
              {item.name}
            </Text.S>
            <Metadata>
              <Text.Caption weight={500} color={color}>
                {t(`${section}.status.${uploadStatusKey(item)}`)}
              </Text.Caption>
              {moving && (
                <Text.Caption weight={600} color={color}>
                  {progress}%
                </Text.Caption>
              )}
              {typeof item.size === 'number' && (
                <Text.Caption color={colors.text.assistive}>· {fileSize(item.size)}</Text.Caption>
              )}
            </Metadata>
            {moving && <ProgressBar label={t(`${section}.itemProgress`, { name: item.name })} value={progress} />}
          </ItemDetails>
          {!isUploadFinished(item.status) && (
            <Button
              isIcon
              center
              variant="tertiary"
              hitSlop={4}
              title={cancelLabel}
              accessibilityLabel={cancelLabel}
              onPress={() => onCancel(item.id)}
            >
              <Icon.X size={18} color={colors.text.muted} aria-hidden />
            </Button>
          )}
          {canRetry && (
            <Button
              center
              variant="secondary"
              size="small"
              hitSlop={6}
              style={{ maxWidth: '50%' }}
              disabled={uploading}
              accessibilityLabel={t(cleanup ? 'transfers.retryCleanupNamed' : `${section}.retry`, { name: item.name })}
              onPress={() => onRetry(item.id)}
            >
              {t(cleanup ? 'transfers.retryCleanup' : 'retry')}
            </Button>
          )}
        </Row>
        {cleanup ? <Text.S color={colors.text.warning}>{t('transfers.cleanupPending')}</Text.S> : null}
        {error ? <Text.S color={failed ? colors.text.error : colors.text.secondary}>{error}</Text.S> : null}
        {note ? (
          <Text.Caption color={transfer ? colors.text.secondary : colors.text.warning}>{note}</Text.Caption>
        ) : null}
      </ItemDetails>
    </Entry>
  );
}

type QueueGroup = QueueActions & {
  source: 'transfers' | 'files' | 'phone';
  label: string;
  items: QueueItem[];
  after?: ReactNode;
};

type UploadQueueProps = {
  title: string;
  empty: string;
  header: ReactNode;
  groups: QueueGroup[];
  actions?: ReactNode;
};

function queueSource(item: QueueItem) {
  return 'run' in item ? 'transfers' : 'deviceItem' in item ? 'phone' : 'files';
}

export function UploadQueue({ title, empty, header, groups, actions }: UploadQueueProps) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const sources = groups.filter((group) => group.items.length);
  // One pager across all sources. Prioritize before slicing so active work stays on the first page.
  const ordered = prioritizeUploadQueue(sources.flatMap((group) => group.items));
  const { currentItems, currentPage, totalCount, itemsPerPage, paginate } = usePagination(ordered, pageSize);
  const paginated = totalCount > itemsPerPage;

  return (
    <Modal
      title={title}
      closeLabel={t('close')}
      size="wide"
      pinnedHeader={header}
      page={paginated ? currentPage : undefined}
    >
      {!totalCount && <EmptyState description={empty} />}
      {sources.map(({ source, label, after, onCancel, onRetry, uploading }) => {
        const visible = currentItems.filter((item) => queueSource(item) === source);
        if (!visible.length) return null;
        return (
          <CompactStack key={source}>
            {sources.length > 1 && <Text.Label>{label}</Text.Label>}
            <QueueList accessibilityLabel={label}>
              {visible.map((item) => (
                <UploadRow key={item.id} item={item} onCancel={onCancel} onRetry={onRetry} uploading={uploading} />
              ))}
            </QueueList>
            {after}
          </CompactStack>
        );
      })}
      <ModalButtons style={{ alignItems: 'center' }}>
        {paginated && (
          <Pagination
            variant="simple"
            style={{ flexGrow: 1, justifyContent: 'center' }}
            currentPage={currentPage}
            totalCount={totalCount}
            perPage={itemsPerPage}
            paginate={paginate}
            labels={{ previous: t('pagination.previous'), next: t('pagination.next'), jump: t('pagination.jump') }}
          />
        )}
        <FormActions style={{ maxWidth: '100%' }}>
          {actions}
          <Button onPress={closeModal}>{t('close')}</Button>
        </FormActions>
      </ModalButtons>
    </Modal>
  );
}
