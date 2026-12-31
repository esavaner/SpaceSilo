import { isTV } from '@/tv';
import { useServerContext } from '@/providers/ServerProvider';
import { fileDownload, useDownload } from '../../hooks/useDownload';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { FileRenameModal } from '../modals/FileName.modal';
import { FileShareModal } from '../modals/ShareLink.modal';
import { FileRemoveModal } from '../modals/FileRemove.modal';
import { FileMoveCopyModal } from '../modals/FileMoveCopy.modal';
import { FileInfoDrawer } from '../drawers/FileInfo.drawer';
import { Icon, useModal, type DropdownActionItem } from '@repo/shared/native';
import { ItemActionsDropdown } from './ItemActions.dropdown';
import { type FileListItem } from '@/hooks/useFileList';

type FileOptionsDropdownProps = {
  file: FileListItem;
  canEdit: boolean;
  onOpenChange: (open: boolean) => void;
};

const OptionsMenu = styled(ItemActionsDropdown)`
  margin-left: auto;
`;

export const FileOptionsDropdown = ({ file, canEdit, onOpenChange }: FileOptionsDropdownProps) => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const [infoOpen, setInfoOpen] = useState(false);

  const { servers } = useServerContext();
  const server = servers.find((item) => item.id === file.serverId);
  const download = useDownload();
  const items: DropdownActionItem[] = [
    {
      label: t('info'),
      icon: Icon.Info,
      onPress: () => setInfoOpen(true),
    },
  ];
  if (server && !isTV()) {
    items.push({
      label: file.isDirectory ? download.zipLabel : download.fileLabel,
      icon: download.DownloadIcon,
      disabled: download.isPending,
      onPress: () => {
        if (download.isPending) return;
        const { shelfId, uri } = file;
        download.mutate(fileDownload(server.client, { shelfId, fileUri: uri }, file));
      },
    });
  }
  if (canEdit) {
    items.push(
      {
        label: t('sharing.create'),
        icon: Icon.Share,
        onPress: () => openModal(<FileShareModal files={[file]} />),
      },
      {
        label: t('rename'),
        icon: Icon.PencilLine,
        onPress: () => openModal(<FileRenameModal file={file} />),
      }
    );
  }
  if (canEdit || servers.some((candidate) => !candidate.hidden && candidate.id !== file.serverId)) {
    items.push({
      label: t(canEdit ? 'files.moveCopy' : 'copy'),
      icon: Icon.Copy,
      onPress: () => openModal(<FileMoveCopyModal selectedItems={[file]} />),
    });
  }
  if (canEdit) {
    items.push({
      label: t('trash.move'),
      icon: Icon.Trash,
      destructive: true,
      onPress: () => openModal(<FileRemoveModal files={[file]} />),
    });
  }

  return (
    <>
      <OptionsMenu label={t('actionsFor', { name: file.name })} items={items} onOpenChange={onOpenChange} />
      <FileInfoDrawer
        open={infoOpen}
        source={{ kind: 'file', serverId: file.serverId, shelfId: file.shelfId, fileUri: file.uri }}
        onClose={() => setInfoOpen(false)}
      />
    </>
  );
};
