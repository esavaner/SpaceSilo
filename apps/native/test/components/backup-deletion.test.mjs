import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { t } from '../fixtures/i18n';
import { useThemeColors } from '../fixtures/theme.mjs';

async function setup({ clearRetained = false, direction = 'incoming', restoreFrom } = {}) {
  const root = createTestRoot(() => vi.resetModules());
  const closeModal = vi.fn();
  const invalidateQueries = vi.fn();
  const api = { deleteSnapshot: vi.fn(), clearRetained: vi.fn() };
  const server = { id: 'archive', client: { backups: api } };
  const backup = {
    id: 'receiver',
    direction,
    unlinked: clearRetained,
    pairId: 'approved',
    sourceServerLabel: 'Home',
    destinationServerLabel: 'Archive',
  };
  const snapshots = [
    { id: 'second', createdAt: '2026-03-02T03:04:05.000Z' },
    { id: 'first', createdAt: '2026-03-01T03:04:05.000Z' },
  ];
  const data = { snapshots, entries: [], revision: 'confirmed' };
  const text = [];
  const buttons = new Map();
  const rows = [];
  const container = ({ children }) => children;
  const label = ({ children }) => {
    text.push(children);
    return null;
  };
  const modal = ({ children }) => {
    buttons.clear();
    text.length = 0;
    rows.length = 0;
    return children;
  };
  vi.doMock('react-i18next', () => import('../fixtures/i18n'));
  vi.doMock('@/components/layout', () => ({
    CompactStack: container,
    ItemDetails: container,
    Row: container,
    SecondaryText: label,
    WrappingRow: container,
  }));
  const Button = (props) => {
    const name = props.accessibilityLabel ?? [props.children].flat().find((child) => typeof child === 'string');
    buttons.set(name, props);
    return null;
  };
  vi.doMock('@repo/shared/native', () => ({
    useThemeColors,
    Modal: modal,
    ModalButtons: container,
    Text: { M: label },
    ListRow: (props) => {
      rows.push(props);
      return null;
    },
    EmptyState: () => null,
    Icon: { DatabaseBackup: () => null, ChevronLeft: () => null, ChevronRight: () => null, Trash: () => null },
    useModal: () => ({ closeModal }),
    Button,
    IconButton: Button,
  }));
  vi.doMock('@/utils/common', () => ({ fileSize: vi.fn() }));
  vi.doMock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
  vi.doMock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries }),
    useQuery: () => ({ data }),
  }));
  const { BackupSnapshotsModal } = await import('@/components/modals/BackupSnapshots.modal');
  root.render(createElement(BackupSnapshotsModal, { server, backup, clearRetained, restoreFrom }));
  const press = async (name) => {
    const button = buttons.get(name);
    expect(button, name).toBeDefined();
    expect(button.disabled).toBeFalsy();
    await act(async () => button.onPress());
  };
  const dates = snapshots.map(({ createdAt }) => {
    const date = new Date(createdAt);
    return `${date.toLocaleDateString('en-GB', { dateStyle: 'medium' })} · ${date.toLocaleTimeString('en-GB')}`;
  });
  return { api, text, buttons, rows, press, dates, closeModal, invalidateQueries };
}

it('keeps deletion unavailable in a source-only session', async () => {
  const { buttons } = await setup({ direction: 'outgoing' });
  expect([...buttons.keys()]).toEqual([t('close')]);
});

it('returns from restore confirmation to the same snapshot and locks both actions while restoring', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const restore = vi.fn(() => promise);
  const restoreFrom = { id: 'sender', server: { id: 'home', client: { backups: { restore } } } };
  const { buttons, rows, press, closeModal } = await setup({ restoreFrom });
  await act(async () => rows[0].onPress());
  await press(t('backups.snapshots.restoreAll'));
  await press(t('cancel'));
  expect(closeModal).not.toHaveBeenCalled();
  expect(restore).not.toHaveBeenCalled();
  await press(t('backups.snapshots.restoreAll'));
  const label = t('backups.snapshots.restore');
  await act(async () => {
    buttons.get(label).onPress();
  });
  expect(buttons.get(label).loading).toBe(true);
  expect(buttons.get(t('cancel')).disabled).toBe(true);
  expect(restore).toHaveBeenCalledExactlyOnceWith('sender', { snapshot: 'second', path: '', notes: 'merge' });
  await act(async () => resolve({ restored: 1, skipped: 0 }));
  expect(closeModal).toHaveBeenCalledOnce();
});

it('keeps each dated delete action separate from browsing its snapshot', async () => {
  const { api, buttons, rows, press, dates, text } = await setup();
  expect(rows.map(({ title, description }) => `${title} · ${description}`)).toEqual(dates);
  const remove = t('backups.snapshots.deleteLabel', { date: dates[1] });
  expect(buttons.get(remove)).toMatchObject({ icon: expect.any(Function), center: true, tone: 'error' });
  await press(remove);
  expect(text).toContain(dates[1]);
  expect(text).not.toContain(dates[0]);
  await press(t('cancel'));
  await act(async () => rows[1].onPress());
  expect(text).toContain(dates[1]);
  expect(buttons.has(t('back'))).toBe(true);
  expect(buttons.has(t('backups.snapshots.delete'))).toBe(false);
  expect(api.deleteSnapshot).not.toHaveBeenCalled();
});

it('confirms one dated snapshot, cancels safely and refreshes the destination after deletion', async () => {
  const { api, text, dates, press, invalidateQueries } = await setup();
  const remove = t('backups.snapshots.deleteLabel', { date: dates[0] });
  await press(remove);
  expect(text).toEqual(expect.arrayContaining(['Home to Archive', dates[0], t('backups.snapshots.newest')]));
  await press(t('cancel'));
  expect(api.deleteSnapshot).not.toHaveBeenCalled();
  await press(remove);
  await press(t('backups.snapshots.delete'));
  expect(api.deleteSnapshot).toHaveBeenCalledExactlyOnceWith('receiver', 'second', { revision: 'confirmed' });
  expect(api.clearRetained).not.toHaveBeenCalled();
  for (const resource of ['backups', 'backup-snapshots', 'server-file-storage'])
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: [resource, 'archive'] });
});

it('names every retained copy and the pair before clearing, and leaves cancellation harmless', async () => {
  const { api, text, dates, press, closeModal } = await setup({ clearRetained: true });
  expect(text).toEqual(expect.arrayContaining(['Home to Archive', 'Backup ID · approved', ...dates]));
  await press(t('cancel'));
  expect(closeModal).toHaveBeenCalledOnce();
  expect(api.clearRetained).not.toHaveBeenCalled();
  await press(t('backups.clear'));
  expect(api.clearRetained).toHaveBeenCalledExactlyOnceWith('receiver', { revision: 'confirmed' });
  expect(api.deleteSnapshot).not.toHaveBeenCalled();
});
