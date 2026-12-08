import { type Comparator, type SortBy } from '@/hooks/useFileList';
import { useTranslation } from 'react-i18next';
import { DropdownOption, Icon, Text, useThemeColors } from '@repo/shared/native';
import { PageOptionsLabel, PageOptionsSection } from './PageOptions.dropdown';

type Props = {
  handleSort: (sortBy: SortBy) => void;
  comparator: Comparator;
  close: () => void;
};

export const FileFilterOptions = ({ handleSort, comparator, close }: Props) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const sortOptions: SortBy[] = ['name', 'size', 'date', 'type'];

  return (
    <PageOptionsSection>
      <PageOptionsLabel>{t('files.sort')}</PageOptionsLabel>
      {sortOptions.map((sort) => (
        <DropdownOption
          key={sort}
          role="menuitem"
          $selected={sort === comparator.sort}
          accessibilityState={{ selected: sort === comparator.sort }}
          onPress={() => {
            handleSort(sort);
            close();
          }}
        >
          <Text.S style={{ flex: 1 }}>{t(`sort.${sort}`)}</Text.S>
          {sort === comparator.sort ? (
            comparator.order === 1 ? (
              <Icon.ChevronUp size={18} color={colors.text.default} aria-hidden />
            ) : (
              <Icon.ChevronDown size={18} color={colors.text.default} aria-hidden />
            )
          ) : null}
        </DropdownOption>
      ))}
    </PageOptionsSection>
  );
};
