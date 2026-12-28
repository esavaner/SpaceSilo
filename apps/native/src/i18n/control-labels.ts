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
