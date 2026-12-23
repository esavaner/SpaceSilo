import { Pagination, Text, usePagination } from '@repo/shared/native';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { InsetPanel } from '../layout';

type Props<T> = {
  files: readonly T[];
  title?: string;
  children: (file: T) => ReactNode;
};

export function FileSelection<T>({ files, title, children }: Props<T>) {
  const { t } = useTranslation();
  const { currentItems, currentPage, totalCount, itemsPerPage, paginate } = usePagination(files, 5);
  if (!totalCount) return null;

  return (
    <InsetPanel style={{ gap: 8 }}>
      {title && <Text.Label>{title}</Text.Label>}
      {currentItems.map(children)}
      <Pagination
        variant="simple"
        style={{ alignSelf: 'center' }}
        currentPage={currentPage}
        totalCount={totalCount}
        perPage={itemsPerPage}
        paginate={paginate}
        labels={{ previous: t('trashActions.previous'), next: t('trashActions.next'), jump: t('trashActions.jump') }}
      />
    </InsetPanel>
  );
}
