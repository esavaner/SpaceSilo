import { FileCreateFolderModal } from '../modals/FileCreateFolder.modal';
import { UploadPickerModal } from '../modals/UploadPicker.modal';
import { Button, DropdownMenu, DropdownOption, Icon, Text, useModal } from '@repo/shared/native';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { FileFolder } from '@/hooks/useFileList';

type FileAddDropdownProps = {
  folder?: FileFolder;
  disabled: boolean;
  compact: boolean;
};

export const FileAddDropdown = ({ folder, disabled, compact }: FileAddDropdownProps) => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const pendingAction = useRef<(() => void) | null>(null);

  return (
    <DropdownMenu
      label={t('add')}
      closeLabel={t('close')}
      onClose={() => {
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      trigger={({ isOpen, toggle, menuId }) => (
        <Button
          accessibilityLabel={t('add')}
          isIcon={compact}
          disabled={disabled}
          onPress={toggle}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-controls={isOpen ? menuId : undefined}
        >
          <Icon.Plus size={18} />
          {!compact && t('add')}
        </Button>
      )}
    >
      {({ close, menuId }) => (
        <View nativeID={menuId} role="menu" accessibilityLabel={t('add')}>
          <DropdownOption
            onPress={() => {
              pendingAction.current = () => openModal(<FileCreateFolderModal folder={folder} />);
              close();
            }}
          >
            <Icon.Folder size={18} />
            <Text.S>{t('folder')}</Text.S>
          </DropdownOption>
          <DropdownOption
            onPress={() => {
              pendingAction.current = () => openModal(<UploadPickerModal kind="file" folder={folder} />);
              close();
            }}
          >
            <Icon.FileText size={18} />
            <Text.S>{t('file')}</Text.S>
          </DropdownOption>
        </View>
      )}
    </DropdownMenu>
  );
};
