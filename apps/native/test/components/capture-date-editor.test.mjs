import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { t } from '../fixtures/i18n';
import { CaptureDateEditor } from '@/components/gallery/CaptureDateEditor';
import { Button, Input, Tabs } from '@repo/shared/native';

vi.mock('react-i18next', () => import('../fixtures/i18n'));
vi.mock('styled-components/native');
vi.mock('@repo/shared/native', async () => ({
  ...(await import('../fixtures/theme.mjs')),
  Text: { S: () => null },
  Input: vi.fn(() => null),
  Tabs: vi.fn(() => null),
  Button: vi.fn(() => null),
  Modal: ({ children }) => children,
  ModalButtons: ({ children }) => children,
  useModal: () => ({}),
}));

it('keeps inline capture date submissions locked during an update', async () => {
  const { render } = createTestRoot();
  const onSave = vi.fn();
  const onCancel = vi.fn();
  await render(
    createElement(CaptureDateEditor, { initialDate: '2025-01-02T03:04:05Z', pending: true, onSave, onCancel })
  );
  await act(async () => Input.mock.lastCall[0].onSubmitEditing());
  expect(onSave).not.toHaveBeenCalled();
  expect(Button.mock.lastCall[0].loading).toBe(true);
});

it('starts on Later and saves a negative offset after selecting Earlier', async () => {
  const { render } = createTestRoot();
  const onSave = vi.fn();
  const onCancel = vi.fn();
  await render(createElement(CaptureDateEditor, { modalTitle: 'Shift', onSave, onCancel }));
  expect(Tabs.mock.lastCall?.[0].value).toBe('later');
  await act(async () => Tabs.mock.lastCall[0].onValueChange('earlier'));
  const minutes = Input.mock.calls.findLast(([input]) => input.label === t('gallery.capture.minutes'))[0];
  await act(async () => minutes.onChangeText('30'));
  await act(async () => Button.mock.lastCall[0].onPress());
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ offsetMinutes: -30 });
});
