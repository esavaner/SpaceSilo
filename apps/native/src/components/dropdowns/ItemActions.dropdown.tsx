import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dropdown, DropdownOption, Icon, Text } from '@repo/shared/native';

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
  style?: React.ComponentProps<typeof Dropdown>['style'];
}) => {
  const { t } = useTranslation();
  const label = customLabel ?? t('actions');

  return (
    <Dropdown
      style={style}
      label={label}
      closeLabel={t('close')}
      disabled={disabled}
      onClose={() => onOpenChange?.(false)}
      trigger={(props) => (
        <Button
          {...props}
          isIcon
          variant="tertiary"
          size="small"
          onPress={(event) => {
            event.stopPropagation();
            if (!props['aria-expanded']) onOpenChange?.(true);
            props.onPress();
          }}
        >
          <Icon.EllipsisVertical size={18} aria-hidden />
        </Button>
      )}
    >
      {({ closeAndRun }) =>
        items.map(({ label, icon, color, onPress }) => (
          <DropdownOption
            key={label}
            onPress={(event) => {
              event.stopPropagation();
              closeAndRun(onPress);
            }}
          >
            {icon}
            <Text.S color={color}>{label}</Text.S>
          </DropdownOption>
        ))
      }
    </Dropdown>
  );
};
