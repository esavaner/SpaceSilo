import { simplePagination } from '@/i18n/control-labels';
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
  const page = usePagination(files, 5);
  if (!page.totalCount) return null;

  return (
    <InsetPanel style={{ gap: 8 }}>
      {title && <Text.Label>{title}</Text.Label>}
      {page.currentItems.map(children)}
      <Pagination {...simplePagination(t, page)} style={{ alignSelf: 'center' }} />
    </InsetPanel>
  );
}
