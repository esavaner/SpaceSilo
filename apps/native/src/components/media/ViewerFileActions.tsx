import { Button, Icon, IconButton } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';
import { useDownload, type ViewerFile } from '../../hooks/useDownload';
import { ActionRow } from '../layout';

const footerButton = { flexGrow: 1, flexBasis: 112 };

type Props = {
  media: ViewerFile;
  onSelect?: () => void;
  iconOnly?: boolean;
  onDownload?: () => void;
};

export function ViewerFileActions({ media, onSelect, iconOnly, onDownload }: Props) {
  const { t } = useTranslation();
  const download = useDownload();
  if (Platform.isTV) return null;
  const { DownloadIcon } = download;
  const label = media.archive ? download.zipLabel : download.fileLabel;
  const action = {
    accessibilityLabel: label,
    onPress: () => {
      onDownload?.();
      download.mutate(media);
    },
    loading: download.isPending,
  };
  if (iconOnly) return <IconButton icon={DownloadIcon} {...action} />;
  return (
    <ActionRow>
      {onSelect && (
        <Button variant="tertiary" style={footerButton} onPress={onSelect}>
          <Icon.Check size={18} aria-hidden />
          {t('gallery.info.select')}
        </Button>
      )}
      <Button variant="tertiary" style={footerButton} {...action}>
        <DownloadIcon size={18} aria-hidden />
        {label}
      </Button>
    </ActionRow>
  );
}
