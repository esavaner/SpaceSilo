import { DropdownOption, Icon, Text, useThemeColors } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { PageOptionsLabel, PageOptionsSection } from './PageOptions.dropdown';

export type GroupFilter = 'all' | 'owned' | 'personal' | 'shared' | 'with-members';

type Props = {
  value: GroupFilter;
  onChange: (value: GroupFilter) => void;
  close: () => void;
};

export const GroupFilterOptions = ({ value, onChange, close }: Props) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const filters: { label: string; value: GroupFilter }[] = [
    { label: t('groups.filters.all'), value: 'all' },
    { label: t('groups.filters.owned'), value: 'owned' },
    { label: t('groups.filters.personal'), value: 'personal' },
    { label: t('groups.filters.shared'), value: 'shared' },
    { label: t('groups.filters.withMembers'), value: 'with-members' },
  ];
  return (
    <PageOptionsSection>
      <PageOptionsLabel>{t('groups.filters.trigger')}</PageOptionsLabel>
      {filters.map((option) => (
        <DropdownOption
          key={option.value}
          role="menuitem"
          accessibilityState={{ selected: option.value === value }}
          $selected={option.value === value}
          onPress={() => {
            onChange(option.value);
            close();
          }}
        >
          <Text.S style={{ flex: 1 }}>{option.label}</Text.S>
          {option.value === value && <Icon.Check size={18} color={colors.text.default} aria-hidden />}
        </DropdownOption>
      ))}
    </PageOptionsSection>
  );
};
