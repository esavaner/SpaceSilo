import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

async function setup(current) {
  const root = createTestRoot(() => vi.resetModules());
  const updateRetention = vi.fn(async (value) => value);
  const queryClient = { setQueryData: vi.fn(), invalidateQueries: vi.fn() };
  const closeModal = vi.fn();
  const form = vi.fn(({ children }) => children);
  const toggle = vi.fn(() => null);
  const days = vi.fn(() => null);
  const confirm = vi.fn(() => null);
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('./theme.mjs')),
    useModal: () => ({ closeModal }),
    Switch: toggle,
    Input: days,
    Checkbox: confirm,
    Text: { S: () => null },
  }));
  vi.doMock('@/components/layout', () => ({ SecondaryText: () => null }));
  vi.doMock('@/components/modals/Confirm.modal', () => ({ FormModal: form }));
  vi.doMock('@/i18n/translate', () => ({ tApiErr: vi.fn() }));
  vi.doMock('@/lib/toast', () => ({ toast: { success: vi.fn() } }));
  vi.doMock('@tanstack/react-query', () => ({
    useQueryClient: () => queryClient,
    useMutation: ({ mutationFn, onSuccess }) => ({ mutate: async (days) => onSuccess(await mutationFn(days)) }),
  }));
  const { GalleryTrashRetentionModal } = await import('../src/components/modals/GalleryTrashRetention.modal');
  const server = { id: 'home', label: 'Home', client: { trash: { updateRetention } } };
  act(() => root.render(createElement(GalleryTrashRetentionModal, { current, server })));
  return {
    form: () => form.mock.lastCall[0],
    toggle: (value) => act(() => toggle.mock.lastCall[0].onValueChange(value)),
    days: (value) => act(() => days.mock.lastCall[0].onChangeText(value)),
    confirm: () => act(() => confirm.mock.lastCall[0].onValueChange(true)),
    updateRetention,
    queryClient,
    closeModal,
  };
}

it('requires a valid period and fresh confirmation when enabling expiry', async () => {
  const { form, toggle, days, confirm, updateRetention, queryClient, closeModal } = await setup(null);
  expect(form().confirmDisabled).toBe(true);
  toggle(true);
  expect(form()).toMatchObject({ destructive: true, confirmDisabled: true });
  confirm();
  expect(form().confirmDisabled).toBe(false);
  days('0');
  confirm();
  expect(form().confirmDisabled).toBe(true);
  days('7');
  expect(form().confirmDisabled).toBe(true);
  confirm();
  expect(form().confirmDisabled).toBe(false);
  await form().onConfirm();
  expect(updateRetention).toHaveBeenCalledWith({ days: 7 });
  expect(queryClient.setQueryData).toHaveBeenCalledWith(['trash-retention', 'home'], { days: 7 });
  expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['trash', 'home'] });
  expect(closeModal).toHaveBeenCalledOnce();
});

it('allows extending or disabling expiry without confirming deletion', async () => {
  const { form, toggle, days, updateRetention } = await setup(30);
  days('7');
  expect(form()).toMatchObject({ destructive: true, confirmDisabled: true });
  days('60');
  expect(form()).toMatchObject({ destructive: false, confirmDisabled: false });
  toggle(false);
  expect(form()).toMatchObject({ destructive: false, confirmDisabled: false });
  await form().onConfirm();
  expect(updateRetention).toHaveBeenCalledWith({ days: null });
});
