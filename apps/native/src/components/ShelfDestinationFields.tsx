import { InsetPanel } from './layout';
import { EmptyState, InputInfo, LoadingState, Select, Text } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { getShelfKey } from '@/hooks/useShelfList';
import type { FileFolder } from '@/hooks/useFileList';
import type { useShelfDestination } from '@/hooks/useShelfDestination';
import type { useUploadDestination } from '@/hooks/useUploadDestination';
import { shelfLabel } from '@/utils/shelf-transfers';
import { shelfOption } from './ShelfBadge';

type Props = {
  destination: ReturnType<typeof useShelfDestination | typeof useUploadDestination>;
  showShelfSelect?: boolean;
  disabled?: boolean;
};

export const ShelfDestinationFields = ({ destination, showShelfSelect = true, disabled }: Props) => {
  const { t } = useTranslation();
  const personal = t('personal');
  return (
    <>
      {destination.availableServers.length > 1 ? (
        <Select
          required
          disabled={disabled}
          label={t('server')}
          closeLabel={t('close')}
          options={destination.availableServers.map((server) => ({ value: server.id, label: server.label }))}
          value={destination.selectedServerId}
          onValueChange={destination.selectServer}
        />
      ) : null}

      {showShelfSelect && destination.serverShelves.length > 0 ? (
        <Select
          required
          disabled={disabled}
          label={t('saveTo')}
          placeholder={t('shelves.select')}
          closeLabel={t('close')}
          options={destination.serverShelves.map((shelf) => {
            const name = shelfLabel(shelf, destination.serverShelves);
            const label = shelf.personal && shelf.name !== personal ? `${name} · ${personal}` : name;
            return shelfOption(shelf, getShelfKey(shelf), label);
          })}
          value={destination.targetShelf ? getShelfKey(destination.targetShelf) : ''}
          onValueChange={destination.selectShelf}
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

export function ShelfDestinationStatus({
  destination,
  submitted,
  shelfRequired,
}: Pick<Props, 'destination'> & { submitted: boolean; shelfRequired: string }) {
  const { t } = useTranslation();
  if (submitted && destination.isShelvesLoading) return <InputInfo error>{t('form.waitForOptions')}</InputInfo>;
  if (destination.targetShelf) return null;
  if (destination.isShelvesLoading) return <LoadingState label={t('loading')} />;
  return submitted ? <InputInfo error>{shelfRequired}</InputInfo> : <EmptyState description={shelfRequired} />;
}
