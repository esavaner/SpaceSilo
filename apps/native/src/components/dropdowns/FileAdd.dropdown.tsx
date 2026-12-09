import { FileCreateFolderModal } from '../modals/FileCreateFolder.modal';
import { UploadPickerModal } from '../modals/UploadPicker.modal';
import { Button, DropdownMenu, DropdownOption, Icon, Text, useModal, useThemeColors } from '@repo/shared/native';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

type FileAddDropdownProps = {
  currentPath: string;
  disabled: boolean;
};

export const FileAddDropdown = ({ currentPath, disabled }: FileAddDropdownProps) => {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const colors = useThemeColors();
  const pendingAction = useRef<(() => void) | null>(null);

  return (
    <DropdownMenu
      label={t('files.actions.add')}
      closeLabel={t('common.actions.close')}
      onClose={() => {
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      trigger={({ isOpen, toggle, menuId }) => (
        <Button
          disabled={disabled}
          onPress={toggle}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-controls={isOpen ? menuId : undefined}
        >
          <Icon.Plus size={18} color={colors.text.inverted} />
          {t('files.actions.add')}
        </Button>
      )}
    >
      {({ close, menuId }) => (
        <View nativeID={menuId} role="menu">
          <DropdownOption
            role="menuitem"
            onPress={() => {
              pendingAction.current = () => openModal(<FileCreateFolderModal currentPath={currentPath} />);
              close();
            }}
          >
            <Icon.Folder size={18} color={colors.text.default} />
            <Text.S>{t('files.actions.folder')}</Text.S>
          </DropdownOption>
          <DropdownOption
            role="menuitem"
            onPress={() => {
              pendingAction.current = () => openModal(<UploadPickerModal kind="file" currentPath={currentPath} />);
              close();
            }}
          >
            <Icon.FileText size={18} color={colors.text.default} />
            <Text.S>{t('files.actions.file')}</Text.S>
          </DropdownOption>
        </View>
      )}
    </DropdownMenu>
  );
};
