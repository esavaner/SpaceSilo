import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { SideDrawer } from '@repo/shared/native';
import type { ComponentProps } from 'react';
import { MediaViewerInfo } from '../media/MediaViewerInfo';

type FileInfoDrawerProps = ComponentProps<typeof MediaViewerInfo> & {
  infoKey?: string;
  open: boolean;
};

export const FileInfoDrawer = ({ infoKey, open, ...info }: FileInfoDrawerProps) => {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();

  return (
    <SideDrawer
      accessibilityLabel={t('files.info.title')}
      open={open}
      side="right"
      mode="overlay"
      width={Math.min(width, 480)}
      onClose={info.onClose}
      panel={<MediaViewerInfo key={infoKey} {...info} />}
    />
  );
};
