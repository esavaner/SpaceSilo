import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { FileRenameModal } from '../modals/FileRename.modal';
import { FileRemoveModal } from '../modals/FileRemove.modal';
import { FileMoveCopyModal } from '../modals/FileMoveCopy.modal';
import { FileInfoDrawer } from '../drawers/FileInfo.drawer';
import { Icon, useModal, useThemeColors } from '@repo/shared/native';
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
  const colors = useThemeColors();
  const [infoOpen, setInfoOpen] = useState(false);

  const items = [
    {
      label: t('dropdown.info'),
      icon: <Icon.Info size={18} color={colors.text.default} />,
      onPress: () => setInfoOpen(true),
    },
    ...(canEdit
      ? [
          {
            label: t('dropdown.rename'),
            icon: <Icon.PencilLine size={18} color={colors.text.default} />,
            onPress: () => openModal(<FileRenameModal file={file} />),
          },
          {
            label: `${t('dropdown.move')} / ${t('dropdown.copy')}`,
            icon: <Icon.Copy size={18} color={colors.text.default} />,
            onPress: () => openModal(<FileMoveCopyModal selectedItems={[file]} />),
          },
          {
            label: t('dropdown.remove'),
            icon: <Icon.Trash size={18} color={colors.text.default} />,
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
