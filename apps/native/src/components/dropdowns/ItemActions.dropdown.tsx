import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { Button, DropdownMenu, DropdownOption, Icon, Text, useThemeColors } from '@repo/shared/native';

export const ItemActionsDropdown = ({
  items,
  onOpenChange,
  style,
}: {
  items: { label: string; icon: ReactNode; color?: string; onPress: () => void }[];
  onOpenChange: (open: boolean) => void;
  style?: React.ComponentProps<typeof DropdownMenu>['style'];
}) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const pendingAction = useRef<(() => void) | null>(null);
  const label = t('common.labels.actions');

  return (
    <DropdownMenu
      style={style}
      label={label}
      closeLabel={t('common.actions.close')}
      onClose={() => {
        onOpenChange(false);
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      trigger={({ isOpen, toggle, menuId }) => (
        <Button
          variant="tertiary"
          size="small"
          accessibilityLabel={label}
          accessibilityState={{ expanded: isOpen }}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-controls={isOpen ? menuId : undefined}
          onPress={(event) => {
            event.stopPropagation();
            if (!isOpen) onOpenChange(true);
            toggle();
          }}
        >
          <Icon.EllipsisVertical size={18} color={colors.primary.default} aria-hidden />
        </Button>
      )}
    >
      {({ close, menuId }) => (
        <View nativeID={menuId} role="menu">
          {items.map(({ label, icon, color, onPress }) => (
            <DropdownOption
              key={label}
              role="menuitem"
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
