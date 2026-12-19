import { Platform } from 'react-native';
import { useServerContext } from '@/providers/ServerProvider';
import { archiveDownload, fileDownload, useDownload } from '../../hooks/useDownload';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { FileRenameModal } from '../modals/FileRename.modal';
import { FileShareModal } from '../modals/ShareLink.modal';
import { FileRemoveModal } from '../modals/FileRemove.modal';
import { FileMoveCopyModal } from '../modals/FileMoveCopy.modal';
import { FileInfoDrawer } from '../drawers/FileInfo.drawer';
import { Icon, useModal } from '@repo/shared/native';
import { ItemActionsDropdown } from './ItemActions.dropdown';
import { type FileListItem } from '@/hooks/useFileList';

type FileOptionsDropdownProps = {
  file: FileListItem;
  path: string;
  canEdit: boolean;
  onOpenChange: (open: boolean) => void;
};

const OptionsMenu = styled(ItemActionsDropdown)`
  margin-left: auto;
`;

export const FileOptionsDropdown = ({ file, path, canEdit, onOpenChange }: FileOptionsDropdownProps) => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const [infoOpen, setInfoOpen] = useState(false);

  const { servers } = useServerContext();
  const server = servers.find((item) => item.id === file.serverId);
  const download = useDownload();
  const { DownloadIcon } = download;
  const items = [
    {
      label: t('info'),
      icon: <Icon.Info size={18} />,
      onPress: () => setInfoOpen(true),
    },
    ...(server && !Platform.isTV
      ? [
          {
            label: file.isDirectory ? download.zipLabel : download.fileLabel,
            icon: <DownloadIcon size={18} />,
            onPress: () => {
              if (download.isPending) return;
              const { groupId, uri } = file;
              download.mutate(
                file.isDirectory
                  ? archiveDownload(server.client, { groupId, source: 'files', items: [uri] }, file.name)
                  : fileDownload(server.client, { groupId, fileUri: uri }, file)
              );
            },
          },
        ]
      : []),
    ...(canEdit
      ? [
          {
            label: t('sharing.create'),
            icon: <Icon.Share size={18} />,
            onPress: () => openModal(<FileShareModal files={[file]} />),
          },
          {
            label: t('rename'),
            icon: <Icon.PencilLine size={18} />,
            onPress: () => openModal(<FileRenameModal file={file} />),
          },
        ]
      : []),
    ...(canEdit || servers.some((candidate) => !candidate.hidden && candidate.id !== file.serverId)
      ? [
          {
            label: canEdit ? `${t('move')} / ${t('copy')}` : t('copy'),
            icon: <Icon.Copy size={18} />,
            onPress: () => openModal(<FileMoveCopyModal path={path} selectedItems={[file]} />),
          },
        ]
      : []),
    ...(canEdit
      ? [
          {
            label: t('trashActions.move'),
            icon: <Icon.Trash size={18} />,
            onPress: () => openModal(<FileRemoveModal files={[file]} />),
          },
        ]
      : []),
  ];

  return (
    <>
      <OptionsMenu items={items} onOpenChange={onOpenChange} />
      <FileInfoDrawer open={infoOpen} file={file} onClose={() => setInfoOpen(false)} />
    </>
  );
};
