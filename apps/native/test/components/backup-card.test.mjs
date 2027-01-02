import { act, createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pressable } from 'react-native-web';
import { beforeEach, expect, it, vi } from 'vitest';
import { backupSettings } from '@repo/shared/common';
import { shortDateTimeFormatter } from '@/utils/dates';
import { createTestRoot, trackComponent, trackControls, trackText } from '../fixtures/react-root.mjs';
import { t } from '../fixtures/i18n';

const openModal = vi.fn();
const closeModal = vi.fn();
const invalidateQueries = vi.fn();
const useQuery = vi.hoisted(() => vi.fn());
const error = vi.hoisted(() => vi.fn());
const controls = trackControls();
const { Control, press } = controls;
const { Text, labels } = trackText();
let servers, data, errors;
const StyledView = trackComponent(({ children }) => children);

vi.mock('expo-router', () => ({ useIsFocused: () => true }));
vi.mock('react-i18next', () => import('../fixtures/i18n'));
vi.mock('@tanstack/react-query', () => ({ useQuery, useQueryClient: () => ({ invalidateQueries }) }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ filteredServers: servers }) }));
vi.mock('@/hooks/useServerQueries', () => ({ useServerQueries: () => ({ data, errors }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error } }));
vi.mock('@/components/page-header', () => ({ AddButton: () => null }));
vi.mock('@/components/ServerErrors', () => ({ ServerErrors: () => null }));
vi.mock('@/components/base-layout', () => ({ BaseLayout: ({ children }) => children }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: ({ children }) => children }));
vi.mock('../../../shared/src/components/input', () => ({ getFieldA11y: () => ({}), FieldLabel: () => null }));
vi.mock('styled-components/native', async () => {
  const { default: styled } = await import('../../__mocks__/styled-components/native.mjs');
  styled.View = styled(StyledView);
  styled.Pressable = styled(Control);
  return { default: styled };
});
vi.mock('@repo/shared/native', async () => {
  const { useToggleField } = await import('../../../shared/src/components/use-toggle-field');
  const theme = await import('../fixtures/theme.mjs');
  return {
    ...theme,
    useModal: () => ({ openModal, closeModal }),
    Modal: ({ children }) => children,
    ModalButtons: ({ children }) => children,
    Text,
    Badge: Text,
    Button: Control,
    IconButton: Control,
    Input: Control,
    InputInfo: Text,
    ListRow: Control,
    ErrorMessage: Text,
    Select: Control,
    Checkbox: Control,
    Switch: (props) => {
      const { controlProps } = useToggleField('switch', props);
      return createElement(Fragment, null, createElement(Control, controlProps), props.children);
    },
  };
});

const { default: BackupsPage } = await import('@/app/(tabs)/backups');
const { BackupFormModal } = await import('@/components/modals/BackupForm.modal');

const source = 'Home'.repeat(12);
const destination = 'Archive'.repeat(8);
const route = `${source} to ${destination}`;
const edit = `Edit backup · ${route}`;
const schedule = `Run on schedule · ${route}`;

beforeEach(() => {
  vi.resetAllMocks();
  useQuery.mockReturnValue({ isPending: true });
  servers = ['home', 'archive'].map((id) => ({
    id,
    label: id,
    baseUrl: `https://${id}.example.test`,
    client: { account: { role: 'admin' }, backups: { update: vi.fn(), trigger: vi.fn(), updateReserve: vi.fn() } },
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
    holdDays: 0,
    runCount: 1,
  }));
  errors = [];
});

function mount() {
  const root = createTestRoot();
  const render = (element = createElement(BackupsPage)) => root.render(element);
  render();
  return render;
}

async function openDialog(name) {
  openModal.mockClear();
  await press(name);
  expect(openModal).toHaveBeenCalledOnce();
  return openModal.mock.lastCall[0];
}

it('approves just the selected retained point on the two signed-in servers and keeps staged work private', async () => {
  const [target, archive] = servers;
  target.client.account.role = 'owner';
  data.shift();
  data[0].unlinked = true;
  const selection = { backupId: data[0].id, snapshot: 'date', revision: 'complete' };
  const draft = { ...selection, id: 'one', replacement: 'New server', publicKey: 'replacement-key' };
  target.client.recovery = {
    prepare: vi.fn(async () => ({ job: draft })),
    start: vi.fn(),
    importLibrary: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
  };
  archive.client.recovery = { approve: vi.fn(async () => ({ publicKey: 'archive-key' })) };
  const counts = { count: 1, sizeBytes: 100 };
  const point = {
    ...selection,
    source: 'Original',
    capturedAt: '2026-03-01T10:00:00Z',
    publishedAt: '2026-03-02T10:00:00Z',
    stats: { files: counts, photos: counts, notes: counts, totalSizeBytes: 300 },
    manifest: { size: 100 },
    recovery: { size: 100 },
    users: 1,
    shelves: 1,
    albums: 2,
    albumMembers: 1,
  };
  const status = {
    replacement: draft.replacement,
    job: null,
    volumes: [
      { categories: ['files', 'notes'], availableBytes: 800 },
      { categories: ['photos'], availableBytes: 900 },
    ],
  };
  const dates = [
    point,
    ...['partial', 'legacy', 'damaged', 'unavailable'].map((reason) => ({ snapshot: reason, reason })),
  ];
  const responses = {
    recovery: status,
    'recovery-dates': dates,
    'recovery-details': { users: ['Taylor'], shelves: ['Personal'] },
  };
  useQuery.mockImplementation(({ queryKey }) => ({
    data: responses[queryKey[0]],
    refetch: vi.fn(),
  }));
  const render = mount();
  const modal = await openDialog(t('backups.recovery.title'));
  render(modal);
  const picker = controls.get(t('backups.recovery.date'));
  expect(picker.options.map((item) => item.value)).toEqual(['complete']);
  await act(async () => picker.onValueChange('complete'));
  expect(labels()).toContain('Original to New server');
  expect(labels().join(' ')).toContain('400.0 B needed');
  await press(t('backups.recovery.review'));
  expect(labels().join(' ')).toContain('Users · Taylor');
  expect(labels().join(' ')).toContain('Shelves · Personal');
  await press(t('backups.recovery.approve'));
  expect(target.client.recovery.prepare).toHaveBeenCalledExactlyOnceWith({ ...selection, serverUrl: archive.baseUrl });
  expect(archive.client.recovery.approve).toHaveBeenCalledExactlyOnceWith(draft);
  expect(target.client.recovery.start).toHaveBeenCalledExactlyOnceWith('one', { publicKey: 'archive-key' });
  const review = {
    originalOwner: 'former@example.test',
    setupOwner: 'setup@example.test',
    admins: ['admin@example.test'],
    conflicts: ['taken@example.test'],
    grants: 2,
    removedAuthors: 1,
    disabled: 1,
  };
  status.job = { ...draft, serverUrl: archive.baseUrl, phase: 'staged', point, bytes: 500, verified: 5, review };
  render(createElement(modal.type, modal.props));
  expect(labels().join(' ')).toContain(t('backups.recovery.staged'));
  expect(controls.has(t('backups.recovery.approve'))).toBe(false);
  for (const address of [review.originalOwner, review.setupOwner, ...review.admins, ...review.conflicts])
    expect(labels().join(' ')).toContain(address);
  expect(labels()).toContain(t('backups.recovery.sync'));
  expect(labels()).toContain(t('backups.recovery.omissions'));
  expect(target.client.recovery.importLibrary).not.toHaveBeenCalled();
  await press(t('backups.recovery.import'));
  expect(target.client.recovery.importLibrary).toHaveBeenCalledExactlyOnceWith('one');
  Object.assign(status.job, {
    phase: 'indexing',
    imported: 3,
    gallery: { processed: 1, items: 1, duplicates: 0, unsupported: 0, orphaned: 0 },
    derivatives: { ready: 0, pending: 1, failed: 0 },
  });
  render(createElement(modal.type, modal.props));
  expect(labels().join(' ')).toContain('Files checked 1 of 1 · Items 1');
  expect(labels().join(' ')).toContain('1 pending');
  status.job.phase = 'albums';
  Object.assign(status.job.gallery, { albums: 2, albumMembers: 0 });
  render(createElement(modal.type, modal.props));
  expect(labels().join(' ')).toContain('Albums 2 of 2 · Entries 0 of 1');
  expect(labels()).toContain(t('backups.recovery.private'));
  await press(t('backups.recovery.cancel'));
  expect(target.client.recovery.cancel).not.toHaveBeenCalled();
  await press(t('backups.recovery.cancel'));
  expect(target.client.recovery.cancel).toHaveBeenCalledExactlyOnceWith('one');
  await press(t('backups.recovery.cancel'));
  status.job.gallery.albumMembers = 1;
  status.job.phase = 'releasing';
  status.job.error = 'api.backup.peer';
  render(createElement(modal.type, modal.props));
  expect(labels().join(' ')).toContain(t('backups.recovery.releasing'));
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['albums', target.id] });
  expect(labels()).not.toContain(t('backups.recovery.cancelHelp'));
  expect(controls.has(t('backups.recovery.cancel'))).toBe(false);
  expect(controls.has(t('retry'))).toBe(true);
  Object.assign(status.job, { phase: 'complete', error: null, derivatives: { ready: 0, pending: 0, failed: 1 } });
  render(createElement(modal.type, modal.props));
  expect(controls.has(t('backups.recovery.import'))).toBe(false);
  expect(controls.has(t('backups.recovery.cancel'))).toBe(false);
  expect(labels().join(' ')).toContain(t('backups.recovery.complete'));
  expect(labels()).not.toContain(t('backups.recovery.private'));
  expect(labels()).toContain(t('backups.recovery.afterImport'));
  await press(t('backups.recovery.retryDerivatives'));
  expect(target.client.recovery.retry).toHaveBeenCalledExactlyOnceWith('one');
});

it('shows server and schedule errors together on submit and clears each as it is corrected', async () => {
  servers.push({ id: 'local', label: 'Local', baseUrl: 'http://localhost' });
  await createTestRoot().render(createElement(BackupFormModal, { servers }));
  const destination = () => controls.get(t('backups.destination'));
  const schedule = () => controls.get(t('schedule'));
  await act(async () => destination().onValueChange('local'));
  await act(async () => schedule().onChangeText(''));
  expect(destination().error).toBeUndefined();
  await press(t('backups.create'));
  expect(destination().error).toBe(t('api.backup.https'));
  expect(schedule().error).toBe(t('api.backup.schedule'));
  await act(async () => destination().onValueChange('archive'));
  expect(destination().error).toBeUndefined();
  expect(schedule().error).toBe(t('api.backup.schedule'));
  await act(async () => schedule().onChangeText('0 2 * * *'));
  expect(schedule().error).toBeUndefined();
});

it('requires explicit approval even with every category selected and submits it to both servers', async () => {
  for (const backup of data) backup.copyFiles = true;
  const render = mount();
  render(await openDialog(edit));
  const option = () => controls.get(t('backups.entireLibrary'));
  expect(option().checked).toBe(false);
  expect(labels()).toContain(t('backups.partialHelp'));
  await act(async () => option().onValueChange(true));
  for (const field of ['copyPhotos', 'copyFiles', 'copyNotes'])
    expect(controls.get(t(`backups.media.${field}`))).toMatchObject({ checked: true, disabled: true });
  await press(t('save'));
  for (const [index, server] of servers.entries())
    expect(server.client.backups.update).toHaveBeenCalledExactlyOnceWith(data[index].id, {
      ...backupSettings(data[0]),
      entireLibrary: true,
    });
});

it('keeps incident actions local during a transfer and after revocation', async () => {
  const [sender, receiver] = servers.map((server) => server.client.backups);
  sender.stop = vi.fn();
  receiver.freeze = vi.fn();
  data[0].running = true;
  errors = [{ serverId: 'archive' }];
  const render = mount();
  const stop = await openDialog(t('backups.stop'));
  expect(stop.props.message).toContain(route);
  expect(sender.stop).not.toHaveBeenCalled();
  await act(stop.props.onConfirm);
  expect(sender.stop).toHaveBeenCalledExactlyOnceWith(data[0].id);
  expect(receiver.freeze).not.toHaveBeenCalled();
  expect(invalidateQueries.mock.calls.map(([filter]) => filter.queryKey[1])).toEqual(['home', 'home']);

  errors = [{ serverId: 'home' }];
  invalidateQueries.mockClear();
  render();
  await act((await openDialog(t('backups.freeze'))).props.onConfirm);
  expect(receiver.freeze).toHaveBeenCalledExactlyOnceWith(data[1].id, { frozen: true });
  expect(invalidateQueries.mock.calls.map(([filter]) => filter.queryKey[1])).toEqual(['archive', 'archive']);
  data.shift();
  Object.assign(data[0], { unlinked: true, frozen: true, holdDays: 5, cleanupPending: true });
  render();
  expect(labels()).toContain(t('api.backup.frozen'));
  expect(labels()).not.toContain(t('backups.cleanupWarning'));
  expect(controls.has(t('backups.clear'))).toBe(false);
  expect(controls.has(t('backups.snapshots.title'))).toBe(true);
  await act((await openDialog(t('backups.lift'))).props.onConfirm);
  expect(receiver.freeze).toHaveBeenLastCalledWith(data[0].id, { frozen: false });
  expect(error).not.toHaveBeenCalled();
  render(await openDialog(t('backups.hold.title')));
  const field = () => controls.get(t('backups.hold.label'));
  await act(async () => field().onChangeText('1'));
  await press(t('save'));
  expect(field().error).toBe(t('api.backup.frozen'));
});

it('reviews the affected publication dates before shortening a retained backup hold locally', async () => {
  data.shift();
  Object.assign(data[0], { unlinked: true, holdDays: 7 });
  const api = servers[1].client.backups;
  api.previewHold = vi.fn(async () => ({
    currentDays: 7,
    revision: 'reviewed',
    affected: [{ publishedAt: '2026-03-02T10:00:00Z' }],
  }));
  api.updateHold = vi.fn();
  const render = mount();
  expect(labels()).toContain('7 days');
  render(await openDialog(t('backups.hold.title')));
  const field = () => controls.get(t('backups.hold.label'));
  await act(async () => field().onChangeText('366'));
  await press(t('save'));
  expect(field().error).toBeTruthy();
  await act(async () => field().onChangeText('0'));
  await press(t('backups.review'));
  expect(api.previewHold).toHaveBeenCalledWith(data[0].id, 0);
  expect(labels().join(' ')).toContain(t('backups.hold.released'));
  await press(t('cancel'));
  expect(api.updateHold).not.toHaveBeenCalled();
  await press(t('backups.review'));
  await press(t('backups.hold.shorten'));
  expect(api.updateHold).toHaveBeenCalledExactlyOnceWith(data[0].id, { holdDays: 0, revision: 'reviewed' });
  expect(servers[0].client.backups.update).not.toHaveBeenCalled();
});

it('hides held deletion and requires explicit confirmation to clear the last complete point', async () => {
  data.shift();
  data[0].unlinked = true;
  const api = servers[1].client.backups;
  api.clearRetained = vi.fn();
  const snapshot = {
    id: 'full',
    coverage: 'complete',
    createdAt: '2026-03-02T10:00:00Z',
    holdUntil: '2026-03-09T10:00:00Z',
  };
  useQuery.mockReturnValue({ data: { revision: 'current', snapshots: [snapshot] } });
  const render = mount();
  const clear = await openDialog(t('backups.clear'));
  render(await openDialog(t('backups.snapshots.title')));
  expect(controls.labels().some((name) => name?.startsWith('Delete snapshot'))).toBe(false);
  render(clear);
  expect(labels()).toContain(t('api.backup.held'));
  expect(controls.has(t('backups.clear'))).toBe(false);
  delete snapshot.holdUntil;
  render(createElement(clear.type, clear.props));
  await press(t('backups.clear'));
  expect(api.clearRetained).not.toHaveBeenCalled();
  const confirm = controls.get(t('backups.snapshots.confirmLastComplete'));
  expect(confirm.error).toBeTruthy();
  await act(async () => confirm.onValueChange(true));
  await press(t('backups.clear'));
  expect(api.clearRetained).toHaveBeenCalledWith(data[0].id, { revision: 'current', confirmLastComplete: true });
});

it('shows destination capacity and last success, and edits the shared reserve only on the destination', async () => {
  data[0].overdue = true;
  data[1].recoveryWarning = 'stale';
  data[1].lastSuccessAt = new Date('2026-03-02T10:00:00Z');
  data[1].space = { status: 'low', availableBytes: 1024, reserveMiB: 1024 };
  const render = mount();
  expect(labels()).toContain('1.0 KB free on destination');
  expect(labels()).toContain(t('api.backup.lowSpace'));
  expect(labels()).toContain(t('backups.overdue'));
  expect(labels()).toContain(t('backups.stale'));
  expect(labels().join(' ')).toContain(
    `Last successful backup ${shortDateTimeFormatter('en').format(data[1].lastSuccessAt)}`
  );
  render(await openDialog(t('backups.reserve')));
  const field = () => controls.get(t('backups.reserveLabel'));
  expect(field().value).toBe('1024');
  await act(async () => field().onChangeText('-1'));
  await press(t('save'));
  expect(field().error).toBeTruthy();
  expect(servers[1].client.backups.updateReserve).not.toHaveBeenCalled();
  await act(async () => field().onChangeText('0'));
  expect(field().error).toBeUndefined();
  await act(async () => field().onSubmitEditing());
  expect(servers[1].client.backups.updateReserve).toHaveBeenCalledExactlyOnceWith({ reserveMiB: 0 });
  expect(servers[0].client.backups.updateReserve).not.toHaveBeenCalled();
  expect(closeModal).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
  expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['backups', 'archive'] });
});

it('previews usable and promised space, validates shortfall and edits only the receiver allowance', async () => {
  const space = {
    reserveMiB: 1,
    status: 'ok',
    availableBytes: 19 * 1048576,
    allowanceMiB: 6,
    usableBytes: 6 * 1048576,
    committedBytes: 1048576,
    temporaryBytes: 524288,
    reservedBytes: 0,
    otherCommitmentsBytes: 8 * 1048576,
    remainingBytes: 4.5 * 1048576,
  };
  data[1].space = space;
  const api = servers[1].client.backups;
  api.allowance = vi.fn();
  const render = mount();
  expect(labels()).toContain('4.5 MB available to this source');
  expect(labels()).toContain('1.0 MB stored · 512.0 KB temporary · 0 B in progress');
  const dialog = await openDialog(t('backups.allowance.title'));
  useQuery.mockReturnValue({ data: space, refetch: vi.fn() });
  render(dialog);
  expect(labels().join(' ')).toContain('8.0 MB set aside for other sources');
  const field = () => controls.get(t('backups.allowance.label'));
  expect(field().value).toBe('6');
  await act(async () => field().onChangeText('8'));
  await press(t('save'));
  expect(field().error).toContain('512.0 KB more needed');
  expect(api.allowance).not.toHaveBeenCalled();
  await act(async () => field().onChangeText('7'));
  await press(t('save'));
  expect(api.allowance).toHaveBeenCalledExactlyOnceWith(data[1].id, { allowanceMiB: 7 });
  expect(servers[0].client.backups.update).not.toHaveBeenCalled();
});

it('lets Save explain missing confirmation before reducing retention', async () => {
  data[0].daily = data[1].daily = 7;
  const render = mount();
  render(await openDialog(edit));
  const confirm = () => controls.get(t('backups.retention.confirm'));
  await act(async () => controls.get('Daily').onChangeText('2'));
  expect(confirm().error).toBeUndefined();
  await press(t('save'));
  expect(confirm().error).toBeTruthy();
  expect(servers[0].client.backups.update).not.toHaveBeenCalled();
  await act(async () => confirm().onValueChange(true));
  expect(confirm().error).toBeUndefined();
  await act(async () => controls.get('Daily').onChangeText('1'));
  expect(confirm().checked).toBe(false);
  await act(async () => controls.get('Daily').onSubmitEditing());
  expect(confirm().error).toBeTruthy();
  expect(servers[0].client.backups.update).not.toHaveBeenCalled();
});

it('shows retention errors on the affected period when submitting by keyboard', async () => {
  await createTestRoot().render(createElement(BackupFormModal, { servers }));
  await act(async () => controls.get('Weekly').onChangeText('1.5'));
  expect(controls.get('Weekly').error).toBeUndefined();
  await act(async () => controls.get('Weekly').onSubmitEditing());
  expect(controls.get('Weekly').error).toBe(t('api.backup.invalidRetention'));
  expect(controls.get('Daily').error).toBeUndefined();
  await act(async () => controls.get('Weekly').onChangeText('1'));
  expect(controls.get('Weekly').error).toBeUndefined();
});

it('names the direction and keeps editing, details, snapshots, unlink and a paused manual run independent', async () => {
  data[0].active = data[1].active = false;
  mount();
  // On web, styled views serialize box-none as invalid CSS.
  expect(StyledView.all().map((view) => view.pointerEvents)).not.toContain('box-none');
  expect(labels().join(' ')).toContain(`Source ${source} Destination ${destination}`);
  expect(labels()).toContain('Gallery');
  expect(labels()).not.toContain('Backup ID · approved');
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
  expect((await openDialog(edit)).props.pair.outgoing).toBe(data[0]);
  expect((await openDialog('Latest snapshot · Details')).props.title).toBe('Latest snapshot');
  expect((await openDialog('Snapshots')).props.backup).toBe(data[1]);
  expect(controls.get('Unlink').accessibilityLabel).toBe('Unlink');
  expect((await openDialog('Unlink')).props.title).toBe(t('backups.confirmUnlink'));
  openModal.mockClear();
  await press('Run now');
  expect(servers[0].client.backups.trigger).toHaveBeenCalledExactlyOnceWith(data[0].id);
  expect(openModal).not.toHaveBeenCalled();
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
  data[1].cleanupPending = true;
  const render = mount();
  expect(labels()).toContain(t('backups.cleanupWarning'));
  expect(labels()).not.toContain(t('backups.cleanupPending'));
  expect(labels()).not.toContain(t('backups.lastError'));
  expect(labels()).toContain('2 items · 512.0 B');
  render(await openDialog('Latest snapshot · Details'));
  expect(labels()).toContain('Gallery · 2 · 512.0 B');
  expect(labels()).toContain('Backup ID · approved');
  render(createElement(BackupFormModal, { servers }));
  expect(labels()).not.toContain('Backup ID · approved');
  expect(controls.get('Gallery')).toMatchObject({ checked: false, info: 'Includes originals and related files.' });
  render();
  render(await openDialog(edit));
  expect(labels()).toContain('Backup ID · approved');
  expect(controls.get('Gallery')).toMatchObject({ checked: true, info: 'Includes originals and related files.' });
});

it('handles Space once and keeps controls disabled until both servers refresh', async () => {
  const refresh = Promise.withResolvers();
  invalidateQueries.mockReturnValueOnce(refresh.promise);
  data[0].lastRunAt = new Date('2026-03-01T10:00:00Z');
  data[0].nextRunAt = new Date('2026-03-02T10:00:00Z');
  const render = mount();
  expect(labels().join(' ')).toContain(`Last run ${shortDateTimeFormatter('en').format(data[0].lastRunAt)}`);
  expect(labels().join(' ')).toContain('Schedule Enabled');
  const nextRun = shortDateTimeFormatter('en').format(data[0].nextRunAt);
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
  for (const [index, server] of servers.entries()) {
    expect(server.client.backups.update).toHaveBeenCalledExactlyOnceWith(data[index].id, {
      ...backupSettings(data[0]),
      active: false,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['backups', server.id] });
  }
  data[1] = { ...data[1], active: false };
  render();
  expect(labels()).toContain('Enabled');
  expect(labels().join(' ')).toContain(`Next run ${nextRun}`);
  expect(controls.get(edit).disabled).toBe(true);
  expect(controls.get(schedule)).toMatchObject({ disabled: true, 'aria-checked': true });
  data[0] = { ...data[0], active: false, nextRunAt: null };
  await act(async () => refresh.resolve());
  expect(controls.get(schedule)).toMatchObject({ disabled: false, 'aria-checked': false });
  expect(labels()).toContain('Paused');
  expect(labels()).not.toContain('Enabled');
  expect(labels().join(' ')).toContain('Next run —');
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
  const review = await openDialog(`Review changes · ${route}`);
  expect(review.props.pair.incoming.pending).toBe(true);
});

it('shows checked bytes, missed coverage and retry time and allows restores during a transfer', async () => {
  Object.assign(data[0], {
    running: true,
    waiting: true,
    totalBytes: 2048,
    processedBytes: 1024,
    missedSince: new Date(),
  });
  const render = mount();
  expect(labels()).toContain(t('backups.transfer.waiting'));
  expect(labels()).toContain(t('backups.transfer.progress'));
  expect(labels().join(' ')).toContain('First missed backup');
  expect((await openDialog('Snapshots')).props.restoreFrom.id).toBe(data[0].id);
  Object.assign(data[0], {
    running: false,
    waiting: false,
    retryCount: 1,
    nextRunAt: new Date(),
    lastError: 'api.backup.timeout',
  });
  render();
  expect(labels()).toContain(t('backups.transfer.stalled'));
  expect(labels()).toContain(t('backups.transfer.retry'));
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
  expect(controls.labels()).toContain('Retry pairing');
  expect(controls.has(edit) || controls.has(schedule)).toBe(false);
  data.shift();
  render();
  expect(labels()).toContain('Incoming');
  expect(controls.has(edit) || controls.has(schedule) || controls.has('Run now')).toBe(false);
  data[0].unlinked = true;
  render();
  expect(labels()).toContain('Retained');
  expect(controls.labels()).toEqual(expect.arrayContaining(['Snapshots', 'Clear retained backup']));
  expect(controls.has(edit) || controls.has(schedule) || controls.has('Unlink')).toBe(false);
});
