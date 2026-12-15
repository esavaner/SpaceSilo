import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { Button, DropdownMenu, DropdownOption, Icon, Text } from '@repo/shared/native';

export const ItemActionsDropdown = ({
  disabled,
  items,
  label: customLabel,
  onOpenChange,
  style,
}: {
  disabled?: boolean;
  items: { label: string; icon: ReactNode; color?: string; onPress: () => void }[];
  label?: string;
  onOpenChange?: (open: boolean) => void;
  style?: React.ComponentProps<typeof DropdownMenu>['style'];
}) => {
  const { t } = useTranslation();
  const pendingAction = useRef<(() => void) | null>(null);
  const label = customLabel ?? t('actions');

  return (
    <DropdownMenu
      style={style}
      label={label}
      closeLabel={t('close')}
      onClose={() => {
        onOpenChange?.(false);
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      trigger={({ isOpen, toggle, menuId }) => (
        <Button
          isIcon
          variant="tertiary"
          size="small"
          disabled={disabled}
          accessibilityLabel={label}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-controls={isOpen ? menuId : undefined}
          onPress={(event) => {
            event.stopPropagation();
            if (!isOpen) onOpenChange?.(true);
            toggle();
          }}
        >
          <Icon.EllipsisVertical size={18} aria-hidden />
        </Button>
      )}
    >
      {({ close, menuId }) => (
        <View nativeID={menuId} role="menu" accessibilityLabel={label}>
          {items.map(({ label, icon, color, onPress }) => (
            <DropdownOption
              key={label}
              onPress={(event) => {
                event.stopPropagation();
                pendingAction.current = onPress;
                close();
              }}
            >
              {icon}
              <Text.S color={color}>{label}</Text.S>
            </DropdownOption>
          ))}
        </View>
      )}
    </DropdownMenu>
  );
};
