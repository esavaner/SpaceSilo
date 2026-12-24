import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

const navigate = vi.fn();
const closeModal = vi.fn();
const allServers = [{ id: 'home' }];
const platform = { isTV: false };
vi.mock('expo-router', () => ({ useRouter: () => ({ navigate }) }));
vi.mock('react-i18next');
vi.mock('react-native', () => ({ Platform: platform, View: () => null }));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ allServers }) }));
vi.mock('@repo/shared/native', () => ({ useModal: () => ({ closeModal }) }));
vi.mock('../../shared/src/assets/icons', () => {
  const icons = new Proxy({}, { get: () => () => null });
  return { Icon: icons, toastIcons: icons };
});
vi.mock('../../shared/src/config/theme', async () => {
  const { theme, useThemeColors } = await import('./theme.mjs');
  return { theme: { ...theme, family: {} }, useThemeColors, useThemeMode: () => ({ scheme: 'light' }) };
});

it('opens Activity from a phone toast, keeping the original gesture and no extra action', async () => {
  const dismiss = vi.fn();
  const renderToast = vi.fn(() => null);
  vi.doMock('../../shared/node_modules/sonner-native', () => ({
    toast: { dismiss },
    Toaster: ({ ToastWrapper }) =>
      createElement(ToastWrapper, { toastId: 7 }, createElement(renderToast, { variant: 'info', title: 'Invitation' })),
  }));
  vi.doMock('@repo/shared/native/toast', () => import('../../shared/src/components/toast.native'));
  const { ActivityToaster } = await import('../src/components/ActivityToaster');
  const root = createTestRoot();
  const render = () => act(async () => root.render(createElement(ActivityToaster)));
  await render();
  const [props] = renderToast.mock.lastCall;
  expect(props.action).toBeUndefined();
  expect(props.icon.props.accessibilityHint).toBe('notifications.open');
  props.onPress();
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(7);
  expect(closeModal).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledExactlyOnceWith('/notifications');
  platform.isTV = true;
  await render();
  expect(renderToast.mock.lastCall[0].onPress).toBeUndefined();
  platform.isTV = false;
  allServers.length = 0;
  await render();
  expect(renderToast.mock.lastCall[0].onPress).toBeUndefined();
  vi.doUnmock('@repo/shared/native/toast');
});

it('uses the entire web toast for click, Enter and Space, ignoring drag, dismissal and nested controls', async () => {
  const root = createTestRoot();
  const dismiss = vi.fn();
  const onPress = vi.fn();
  const info = vi.fn(() => 'batch');
  const item = Object.assign(new EventTarget(), {
    dataset: {},
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    closest: vi.fn(),
  });
  vi.stubGlobal('Element', EventTarget);
  let titleRef;
  vi.doMock('../../shared/node_modules/sonner/dist/index.mjs', () => ({
    toast: Object.assign(vi.fn(), { info, dismiss }),
    Toaster: () => {
      const [title] = info.mock.lastCall;
      titleRef = title.type(title.props).props.ref;
      return null;
    },
  }));
  const { toast, Toaster } = await import('../../shared/src/components/toast.web');
  expect(toast.info('Starting', { id: 'batch' })).toBe('batch');
  await act(async () => root.render(createElement(Toaster, { onPress, pressLabel: 'Open Activity' })));
  const cleanup = titleRef({ closest: (selector) => selector === '[data-sonner-toast]' && item });
  expect(item.setAttribute).toHaveBeenCalledWith('role', 'button');
  expect(item.setAttribute).toHaveBeenCalledWith('aria-description', 'Open Activity');
  const fire = (type, props) => item.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), props));
  fire('pointerdown', { clientX: 5, clientY: 10 });
  fire('click', { detail: 1, clientX: 5, clientY: 50 });
  fire('keydown', { key: 'Escape' });
  item.closest.mockReturnValueOnce({});
  fire('click');
  item.dataset.swipeOut = 'true';
  fire('click');
  expect(onPress).not.toHaveBeenCalled();
  item.dataset.swipeOut = 'false';
  fire('click', { detail: 1, clientX: 5, clientY: 10 });
  expect(fire('keydown', { key: 'Enter' })).toBe(false);
  expect(fire('keydown', { key: ' ' })).toBe(false);
  expect(dismiss).toHaveBeenCalledWith('batch');
  cleanup();
  fire('click');
  expect(onPress).toHaveBeenCalledTimes(3);
});
