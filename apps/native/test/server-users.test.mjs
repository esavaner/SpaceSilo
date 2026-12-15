import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { ServerUsers } from '../src/components/server-users';

const owner = { id: '1', role: 'owner', email: 'owner@example.com' };
const admin = { id: '2', role: 'admin', email: 'admin@example.com' };
const user = { id: '3', role: 'user', email: 'user@example.com', disabledAt: '2026-01-01' };
const openModal = vi.fn();
const update = vi.fn();
let query;
let view;

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => query,
  useQueryClient: () => ({}),
  useMutation: () => ({ mutate: update }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('@/hooks/usePasswordRequirements', () => ({}));
vi.mock('@/hooks/useValidators', () => ({}));
vi.mock('@/components/FormInput', () => ({}));
vi.mock('@/i18n/translate', () => ({}));
vi.mock('@repo/shared/native/toast', () => ({}));
vi.mock('../src/components/dropdowns/ItemActions.dropdown', () => ({ ItemActionsDropdown: () => null }));
vi.mock('../src/components/layout', () => {
  const Stack = ({ children }) => children;
  return { Section: Stack, WrappingRow: Stack, Row: Stack };
});
vi.mock('@repo/shared/native', () => {
  const stub = () => null;
  return {
    useModal: () => ({ openModal }),
    useThemeColors: () => ({ primary: {}, error: {} }),
    theme: { colors: { error: {} } },
    Icon: { Plus: stub, User: stub, Trash: stub, CircleCheck: stub, Pause: stub },
    Avatar: stub,
    Badge: stub,
    Text: { H3: stub, M: stub, S: stub },
    Button: stub,
    LoadingState: stub,
    EmptyState: (props) => {
      view.empty = props;
      return null;
    },
    ListRow: (props) => {
      view.rows.push(props);
      return null;
    },
  };
});

async function renderUsers(result, account = owner) {
  query = result;
  view = { rows: [] };
  const server = { id: 'server', client: { status: 'logged_in', account } };
  const root = createTestRoot();
  await act(async () => root.render(createElement(ServerUsers, { server })));
  return view;
}

it('shows the owner above the empty state and offers account creation', async () => {
  const { empty, rows } = await renderUsers({ data: [owner] });
  expect(rows).toHaveLength(1);
  expect(rows[0].leading.props.alt).toBe(owner.email);
  expect(rows[0].trailing).toBeFalsy();
  expect(empty.title).toBe('users.empty');
  empty.action.props.onPress();
  expect(openModal).toHaveBeenCalledOnce();
});

it.each([{ isPending: true }, { isError: true }])(
  'keeps the owner visible during %o without an empty state',
  async (result) => {
    const { rows, empty } = await renderUsers(result);
    expect(rows.map((row) => row.leading.props.alt)).toEqual([owner.email]);
    expect(empty).toBeUndefined();
  }
);

it('counts disabled users and lets the owner restore access or change their role', async () => {
  const { rows, empty } = await renderUsers({ data: [user, owner] });
  expect(empty).toBeUndefined();
  expect(rows).toHaveLength(2);
  expect(rows[0].trailing).toBeFalsy();
  const actions = rows[1].trailing.props.items;
  actions.find(({ label }) => label === 'enable').onPress();
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, dto: { disabled: false } }));
  actions.find(({ label }) => label === 'users.makeAdmin').onPress();
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, dto: { role: 'admin' } }));
});

it('limits admins to access and deletion actions on regular users', async () => {
  const { rows } = await renderUsers({ data: [owner, admin, user] }, admin);
  expect(rows[0].trailing).toBeFalsy();
  expect(rows[1].trailing).toBeFalsy();
  expect(rows[2].trailing.props.items.map(({ label }) => label)).toEqual(['enable', 'users.delete']);
});
