import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { ShelfOptionsDropdown } from '@/components/dropdowns/ShelfOptions.dropdown';
import { advance } from '../fixtures/react-root.mjs';
import { createQueryRoot } from '../fixtures/query-root.mjs';

const { menu, open, invite, transfer, findOne } = vi.hoisted(() => ({
  menu: vi.fn(() => null),
  open: vi.fn(),
  invite: vi.fn(() => null),
  transfer: vi.fn(() => null),
  findOne: vi.fn(),
}));
vi.mock('@/providers/ServerProvider', () => ({
  useServerContext: () => ({ allServers: [{ id: 'home', client: { shelves: { findOne } } }] }),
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
vi.mock('@/components/modals/ShelfAddMembers.modal', () => ({ ShelfAddMembersModal: invite }));
vi.mock('@/components/modals/ShelfTransferOwnership.modal', () => ({ ShelfTransferOwnershipModal: transfer }));
vi.mock('@/components/modals/ShelfForm.modal', () => ({ ShelfFormModal: () => null }));
vi.mock('@/components/modals/ShelfExit.modal', () => ({ ShelfExitModal: () => null }));

it('loads shelf members only for membership actions and shares the cached detail across actions', async () => {
  const { render } = createQueryRoot({ fakeTimers: true, staleTime: 30_000 });
  const shelf = { id: 'g', name: 'Shelf', serverId: 'home', memberCount: 1 };
  const members = [{ userId: 'friend' }];
  findOne.mockResolvedValue({ id: shelf.id, members });
  await render(createElement(ShelfOptionsDropdown, { shelf }));
  const press = (label) => {
    menu.mock.lastCall[0].items.find((item) => item.label === label).onPress();
    return render(open.mock.lastCall[0]);
  };
  await press('shelves.edit');
  expect(findOne).not.toHaveBeenCalled();
  await press('invites.add');
  await advance(1);
  expect(invite.mock.lastCall[0].shelf).toMatchObject({ serverId: 'home', members });
  await press('shelves.transfer');
  expect(transfer.mock.lastCall[0].shelf).toMatchObject({ serverId: 'home', members });
  expect(findOne).toHaveBeenCalledExactlyOnceWith('g');
});
