import { type Comparator, type SortBy } from '@/hooks/useFileList';
import { fileSortFields } from '@repo/shared/common';
import { useTranslation } from 'react-i18next';
import { DropdownOption, Icon, Text } from '@repo/shared/native';
import { PageOptionsLabel, PageOptionsSection } from './PageOptions.dropdown';

type Props = {
  handleSort: (sortBy: SortBy) => void;
  comparator: Comparator;
  close: () => void;
};

export const FileFilterOptions = ({ handleSort, comparator, close }: Props) => {
  const { t } = useTranslation();

  return (
    <PageOptionsSection>
      <PageOptionsLabel>{t('files.sort')}</PageOptionsLabel>
      {fileSortFields.map((sort) => (
        <DropdownOption
          key={sort}
          selected={sort === comparator.sort}
          onPress={() => {
            handleSort(sort);
            close();
          }}
        >
          <Text.S style={{ flex: 1 }}>{t(`sort.${sort}`)}</Text.S>
          {sort === comparator.sort ? (
            comparator.order === 1 ? (
              <Icon.ChevronUp size={18} aria-hidden />
            ) : (
              <Icon.ChevronDown size={18} aria-hidden />
            )
          ) : null}
        </DropdownOption>
      ))}
    </PageOptionsSection>
  );
};
