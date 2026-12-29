import { useTranslation } from 'react-i18next';
import { Dropdown, DropdownAction, Icon, IconButton, type DropdownActionItem } from '@repo/shared/native';

export const ItemActionsDropdown = ({
  disabled,
  items,
  label,
  onOpenChange,
  style,
}: {
  disabled?: boolean;
  items: DropdownActionItem[];
  label: string;
  onOpenChange?: (open: boolean) => void;
  style?: React.ComponentProps<typeof Dropdown>['style'];
}) => {
  const { t } = useTranslation();

  return (
    <Dropdown
      style={style}
      label={label}
      closeLabel={t('close')}
      disabled={disabled}
      onClose={() => onOpenChange?.(false)}
      trigger={(props) => (
        <IconButton
          {...props}
          icon={Icon.EllipsisVertical}
          size="small"
          onPress={(event) => {
            event.stopPropagation();
            if (!props['aria-expanded']) onOpenChange?.(true);
            props.onPress();
          }}
        />
      )}
    >
      {({ closeAndRun }) =>
        items.map((item) => <DropdownAction key={item.label} {...item} closeAndRun={closeAndRun} />)
      }
    </Dropdown>
  );
};
