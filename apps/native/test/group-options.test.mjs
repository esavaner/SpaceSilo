import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { GroupOptionsDropdown } from '../src/components/dropdowns/GroupOptions.dropdown';
import { advance } from './react-root.mjs';
import { createQueryRoot } from './query-root.mjs';

const { menu, open, invite, transfer, findOne } = vi.hoisted(() => ({
  menu: vi.fn(() => null),
  open: vi.fn(),
  invite: vi.fn(() => null),
  transfer: vi.fn(() => null),
  findOne: vi.fn(),
}));
vi.mock('@/providers/ServerProvider', () => ({
  useServerContext: () => ({ allServers: [{ id: 'home', client: { groups: { findOne } } }] }),
}));
vi.mock('react-i18next');
vi.mock('@repo/shared/native', () => ({
  Icon: { PenLine: () => null, Plus: () => null, Users: () => null, Trash: () => null },
  useModal: () => ({ openModal: open }),
  useThemeColors: () => ({ error: {} }),
  Modal: () => null,
  LoadingState: () => null,
}));
vi.mock('@/components/dropdowns/ItemActions.dropdown', () => ({ ItemActionsDropdown: menu }));
vi.mock('@/components/modals/GroupAddMembers.modal', () => ({ GroupAddMembersModal: invite }));
vi.mock('@/components/modals/GroupTransferOwnership.modal', () => ({ GroupTransferOwnershipModal: transfer }));
vi.mock('@/components/modals/GroupForm.modal', () => ({ GroupFormModal: () => null }));
vi.mock('@/components/modals/GroupExit.modal', () => ({ GroupExitModal: () => null }));

it('loads group members only for membership actions and shares the cached detail across actions', async () => {
  const { render } = createQueryRoot({ fakeTimers: true, staleTime: 30_000 });
  const group = { id: 'g', name: 'Group', serverId: 'home', memberCount: 1 };
  const members = [{ userId: 'friend' }];
  findOne.mockResolvedValue({ id: group.id, members });
  await render(createElement(GroupOptionsDropdown, { group }));
  const press = (label) => {
    menu.mock.lastCall[0].items.find((item) => item.label === label).onPress();
    return render(open.mock.lastCall[0]);
  };
  await press('groups.edit');
  expect(findOne).not.toHaveBeenCalled();
  await press('invites.add');
  await advance(1);
  expect(invite.mock.lastCall[0].group).toMatchObject({ serverId: 'home', members });
  await press('groups.transfer');
  expect(transfer.mock.lastCall[0].group).toMatchObject({ serverId: 'home', members });
  expect(findOne).toHaveBeenCalledExactlyOnceWith('g');
});
