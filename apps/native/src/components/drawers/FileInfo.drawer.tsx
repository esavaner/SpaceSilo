import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { SideDrawer } from '@repo/shared/native';
import { type FileListItem } from '@/hooks/useFileList';
import { MediaViewerInfo } from '../media/MediaViewerInfo';

type FileInfoDrawerProps = {
  file: FileListItem;
  open: boolean;
  onClose: () => void;
};

export const FileInfoDrawer = ({ file, open, onClose }: FileInfoDrawerProps) => {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();

  return (
    <SideDrawer
      accessibilityLabel={t('files.infoModal.title')}
      open={open}
      side="right"
      mode="overlay"
      width={Math.min(width, 480)}
      onClose={onClose}
      panel={
        <MediaViewerInfo
          source={{
            kind: 'file',
            serverId: file.serverId,
            groupId: file.groupId,
            fileUri: file.uri,
          }}
          onClose={onClose}
        />
      }
    />
  );
};
