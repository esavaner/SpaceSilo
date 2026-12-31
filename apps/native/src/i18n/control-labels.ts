import type { usePagination } from '@repo/shared/native';
import type { TFunction } from 'i18next';

export const passwordLabels = (t: TFunction) => ({
  showPasswordLabel: t('password.show'),
  hidePasswordLabel: t('password.hide'),
});

export const paginationLabels = (t: TFunction) => ({
  previous: t('pagination.previous'),
  next: t('pagination.next'),
  jump: t('pagination.jump'),
});

export const simplePagination = (
  t: TFunction,
  { currentPage, totalCount, itemsPerPage, paginate }: ReturnType<typeof usePagination>
) => ({
  variant: 'simple' as const,
  currentPage,
  totalCount,
  perPage: itemsPerPage,
  paginate,
  labels: paginationLabels(t),
});
