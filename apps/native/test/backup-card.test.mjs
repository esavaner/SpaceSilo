import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pressable } from 'react-native-web';
import { beforeEach, expect, it, vi } from 'vitest';
import { backupSettings } from '@repo/shared/common';
import BackupsPage from '../src/app/(tabs)/backups';
import { BackupFormModal } from '../src/components/modals/BackupForm.modal';
import { createTestRoot } from './react-root.mjs';
import { i18n, t } from './i18n';

const openModal = vi.fn();
const invalidateQueries = vi.fn();
const error = vi.hoisted(() => vi.fn());
const controls = new Map();
const labels = [];
let servers, data, errors, onLayout;

vi.mock('expo-router', () => ({ useIsFocused: () => true }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n, t }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries }) }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ filteredServers: servers }) }));
vi.mock('@/hooks/useServerQueries', () => ({ useServerQueries: () => ({ data, errors }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error } }));
vi.mock('@/components/page-header', () => ({ AddButton: () => null }));
vi.mock('@/components/ServerErrors', () => ({ ServerErrors: () => null }));
vi.mock('@/components/modals/BackupSnapshots.modal', () => ({ BackupSnapshotsModal: () => null }));
vi.mock('@/components/modals/Confirm.modal', () => ({
  ConfirmModal: () => null,
  FormModal: ({ children }) => children,
}));
vi.mock('@/components/base-layout', () => ({
  BaseLayout: ({ children }) => {
    controls.clear();
    labels.length = 0;
    return children;
  },
}));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: ({ children }) => children }));
vi.mock('../../shared/src/components/input', () => ({ getFieldA11y: () => ({}) }));
vi.mock('styled-components/native', async () => {
  const { default: styled } = await import('../__mocks__/styled-components/native.mjs');
  styled.View = styled((props) => {
    if (props.onLayout) onLayout = props.onLayout;
    return props.children;
  });
  styled.Pressable = styled(recordControl);
  return { default: styled };
});
vi.mock('@repo/shared/native', async () => {
  const { useToggleField } = await import('../../shared/src/components/use-toggle-field');
  const theme = await import('./theme.mjs');
  const label = ({ children }) => {
    labels.push([children].flat().join(''));
    return null;
  };
  return {
    ...theme,
    Icon: new Proxy(theme.Icon, {
      get: (icons, name) =>
        name === 'ArrowDown' || name === 'ArrowRight'
          ? (props) => label({ children: props['aria-hidden'] && name })
          : icons[name],
    }),
    useModal: () => ({ openModal }),
    Modal: ({ children }) => children,
    ModalButtons: () => null,
    Text: { H3: label, L: label, M: label, S: label, Caption: label },
    Badge: label,
    Button: recordControl,
    Input: () => null,
    Select: () => null,
    Checkbox: (props) => {
      controls.set(props.label, props);
      return null;
    },
    Switch: (props) => recordControl(useToggleField('switch', props).controlProps),
  };
});

function recordControl(props) {
  const label = props.accessibilityLabel ?? [props.children].flat().find((child) => typeof child === 'string');
  controls.set(label, props);
  // An edit pressable that contains other controls would hide them from this probe.
  return null;
}

const source = 'Home'.repeat(12);
const destination = 'Archive'.repeat(8);
const route = `${source} to ${destination}`;
const edit = `Edit backup · ${route}`;
const schedule = `Run on schedule · ${route}`;

beforeEach(() => {
  vi.resetAllMocks();
  servers = ['home', 'archive'].map((id) => ({
    id,
    label: id,
    baseUrl: `https://${id}.example.test`,
    client: { account: { role: 'admin' }, backups: { update: vi.fn(), trigger: vi.fn() } },
  }));
  data = servers.map(({ id }, index) => ({
    ...backupSettings({ schedule: '0 2 * * *', copyPhotos: true, copyNotes: true }),
    sourceServerLabel: source,
    destinationServerLabel: destination,
    sourceServerBaseUrl: servers[0].baseUrl,
    destinationServerBaseUrl: servers[1].baseUrl,
    serverId: id,
    id: `${id}-record`,
    pairId: 'approved',
    direction: index ? 'incoming' : 'outgoing',
    pending: false,
    runCount: 1,
  }));
  errors = [];
});

function mount() {
  const root = createTestRoot();
  const render = (element = createElement(BackupsPage)) => act(() => root.render(element));
  render();
  return render;
}

async function press(name) {
  const control = controls.get(name);
  expect(control, name).toBeDefined();
  expect(control.disabled).toBeFalsy();
  await act(async () => control.onPress());
}

it('keeps long server names in reading order when the available width changes', () => {
  data[0].lastRunAt = new Date('2026-03-01T10:00:00Z');
  data[0].nextRunAt = new Date('2026-03-02T10:00:00Z');
  mount();
  for (const [width, arrow] of [
    [288, 'ArrowDown'],
    [400, 'ArrowRight'],
    [812, 'ArrowRight'],
    [358, 'ArrowDown'],
  ]) {
    act(() => onLayout({ nativeEvent: { layout: { width } } }));
    const start = labels.indexOf('Source server');
    expect(labels.slice(start, start + 5)).toEqual(['Source server', source, arrow, 'Destination server', destination]);
    expect(labels).toContain(`Last run · ${data[0].lastRunAt.toLocaleString('en')}`);
    expect(labels).toContain(`Next run · ${data[0].nextRunAt.toLocaleString('en')}`);
  }
});

it('names the direction and keeps editing, details, snapshots, unlink and a paused manual run independent', async () => {
  data[0].active = data[1].active = false;
  mount();
  expect(labels).toEqual(expect.arrayContaining([source, destination, 'Gallery', 'Backup ID · approved']));
  expect(controls.has('Edit')).toBe(false);
  const webControl = (name) => renderToStaticMarkup(createElement(Pressable, controls.get(name)));
  expect(webControl(edit)).toContain('<button ');
  expect(webControl(edit)).toContain('aria-haspopup="dialog"');
  expect(webControl(schedule)).toContain('role="switch"');
  expect(webControl(schedule)).toContain('aria-checked="false"');
  for (const name of [edit, schedule]) {
    expect(webControl(name)).toContain(`aria-label="${name}"`);
    expect(webControl(name)).toContain('tabindex="0"');
  }
  await press(edit);
  expect(openModal.mock.lastCall[0].props.pair.outgoing).toBe(data[0]);
  await press('Latest snapshot · Details');
  expect(openModal.mock.lastCall[0].props.title).toBe('Latest snapshot');
  await press('Snapshots');
  expect(openModal.mock.lastCall[0].props.backup).toBe(data[1]);
  await press('Unlink');
  expect(openModal.mock.lastCall[0].props.title).toBe(t('backups.confirmUnlink'));
  await press('Run now');
  expect(servers[0].client.backups.trigger).toHaveBeenCalledExactlyOnceWith(data[0].id);
  expect(openModal).toHaveBeenCalledTimes(4);
});

it('keeps Gallery scope in both forms and the category totals in the snapshot details', async () => {
  const empty = { count: 0, sizeBytes: 0 };
  data[1].stats = {
    totalCount: 2,
    totalSizeBytes: 512,
    photos: { count: 2, sizeBytes: 512 },
    files: empty,
    notes: empty,
  };
  const render = mount();
  await press('Latest snapshot · Details');
  render(openModal.mock.lastCall[0]);
  expect(labels).toContain('Gallery · 2 · 512.0 B');
  render(createElement(BackupFormModal, { servers }));
  expect(controls.get('Gallery')).toMatchObject({ checked: false, info: 'Includes originals and related files.' });
  render();
  await press(edit);
  render(openModal.mock.lastCall[0]);
  expect(controls.get('Gallery')).toMatchObject({ checked: true, info: 'Includes originals and related files.' });
});

it('handles Space once and keeps controls disabled until both servers refresh', async () => {
  const refresh = Promise.withResolvers();
  invalidateQueries.mockReturnValueOnce(refresh.promise);
  const render = mount();
  const control = controls.get(schedule);
  const target = {
    tagName: 'DIV',
    getAttribute: (key) => (key === 'role' ? 'switch' : null),
    click: vi.fn(control.onPress),
  };
  const event = { key: ' ', target, currentTarget: target, preventDefault: vi.fn() };
  await act(async () => {
    control.onKeyDown(event);
    control.onKeyDown({ ...event, repeat: true });
  });
  expect(event.preventDefault).toHaveBeenCalled();
  expect(target.click).toHaveBeenCalledOnce();
  for (const server of servers) expect(server.client.backups.update).toHaveBeenCalledOnce();
  expect(invalidateQueries).toHaveBeenCalledTimes(2);
  data[1] = { ...data[1], active: false };
  render();
  expect(labels).not.toContain('Pending approval');
  expect(controls.get(edit).disabled).toBe(true);
  expect(controls.get(schedule)).toMatchObject({ disabled: true, 'aria-checked': true });
  data[0] = { ...data[0], active: false };
  await act(async () => refresh.resolve());
  expect(controls.get(schedule)).toMatchObject({ disabled: false, 'aria-checked': false });
  expect(openModal).not.toHaveBeenCalled();
});

it('keeps the confirmed schedule after rejection and asks for review after partial approval', async () => {
  const sender = servers[0].client.backups.update;
  const receiver = servers[1].client.backups.update;
  const next = { ...backupSettings(data[0]), active: false };
  receiver.mockRejectedValueOnce(new Error('offline'));
  mount();
  await press(schedule);
  expect(receiver).toHaveBeenCalledExactlyOnceWith(data[1].id, next);
  expect(sender).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith('backupFailed', t('backups.saveFailed'));
  expect(controls.get(schedule)['aria-checked']).toBe(true);
  for (const { id } of servers) expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['backups', id] });

  receiver.mockImplementationOnce(() => Object.assign(data[1], next, { pending: true }));
  sender.mockRejectedValueOnce(new Error('offline'));
  await press(schedule);
  expect(sender).toHaveBeenCalledExactlyOnceWith(data[0].id, next);
  expect(controls.has(schedule)).toBe(false);
  expect(controls.has('Run now')).toBe(false);
  expect(openModal).not.toHaveBeenCalled();
  await press(`Review changes · ${route}`);
  expect(openModal.mock.lastCall[0].props.pair.incoming.pending).toBe(true);
});

it('keeps edits and scheduling unavailable during a run, pairing, incoming-only access and retention', () => {
  data[0].running = true;
  const render = mount();
  expect(controls.get(schedule).disabled).toBe(true);
  expect(controls.get(edit).disabled).toBe(true);
  expect(controls.get('Run now').disabled).toBe(true);
  data[0].running = false;
  errors = [{ serverId: servers[1].id }];
  render();
  expect(controls.get(schedule).disabled).toBe(true);
  expect(controls.get(edit).disabled).toBe(true);
  errors = [];
  data[0].pending = true;
  render();
  expect([...controls.keys()]).toContain('Retry pairing');
  expect(controls.has(edit) || controls.has(schedule)).toBe(false);
  data.shift();
  render();
  expect(labels).toContain('Incoming');
  expect(controls.has(edit) || controls.has(schedule) || controls.has('Run now')).toBe(false);
  data[0].unlinked = true;
  render();
  expect(labels).toContain('Retained');
  expect([...controls.keys()]).toEqual(expect.arrayContaining(['Snapshots', 'Clear retained backup']));
  expect(controls.has(edit) || controls.has(schedule) || controls.has('Unlink')).toBe(false);
});
