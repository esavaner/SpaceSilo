import { act, createElement, useImperativeHandle } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { useInputSequence } from '@/components/FormInput';
import { OnboardingAuthForm } from '@/components/onboarding/auth-form';
import { FullScreenPage } from '@/components/full-screen-page';

const input = vi.hoisted(() => vi.fn(() => null));
const image = vi.hoisted(() => vi.fn(() => null));
const dimensions = vi.hoisted(() => ({ width: 390, height: 844 }));
const keyboard = vi.hoisted(() => ({ metrics: vi.fn(), addListener: vi.fn(() => ({ remove: vi.fn() })) }));
const platform = vi.hoisted(() => ({ OS: 'web' }));
const button = vi.hoisted(() => vi.fn(() => null));
const keyboardView = vi.hoisted(() => vi.fn(({ children }) => children));
const scrollView = vi.hoisted(() => vi.fn(() => null));
vi.mock('react-native', () => ({
  Platform: platform,
  KeyboardAvoidingView: keyboardView,
  ScrollView: scrollView,
  View: ({ children }) => children,
  Keyboard: keyboard,
  useWindowDimensions: () => dimensions,
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24 }) }));
vi.mock('react-i18next');
vi.mock('styled-components/native');
vi.mock('@repo/shared/native', async () => ({
  BrandMark: image,
  Input: input,
  PasswordInput: input,
  SetPasswordInput: (props) => createElement(input, { ...props, newPassword: true }),
  Button: button,
  Text: { H1: () => null },
  ...(await import('../fixtures/theme.mjs')),
}));

async function mountAuth({ OS = 'web', height = 844, ...props } = {}) {
  vi.stubGlobal('__DEV__', false);
  platform.OS = OS;
  dimensions.height = height;
  image.mockClear();
  keyboard.addListener.mockClear();
  keyboard.metrics.mockReset();
  const root = createTestRoot(() => input.mockReset());
  const fields = {};
  const focus = vi.fn();
  const onSubmit = vi.fn();
  input.mockImplementation(({ ref, label, ...rest }) => {
    fields[label] = rest;
    useImperativeHandle(ref, () => ({ focus: () => focus(label) }));
    return null;
  });
  await root.render(createElement(OnboardingAuthForm, { submitting: false, ...props, onSubmit }));
  const edit = (name, value) => act(async () => fields['form.' + name].onChangeText(value));
  const enter = (name) => act(async () => fields['form.' + name].onSubmitEditing());
  return { fields, focus, onSubmit, edit, enter, submit: button.mock.lastCall[0] };
}

it('makes room for the keyboard and restores the welcome image after dismissal', async () => {
  await mountAuth({ OS: 'android', height: 600 });
  expect(image).toHaveBeenCalled();
  const listeners = Object.fromEntries(keyboard.addListener.mock.calls);
  image.mockClear();
  keyboard.metrics.mockReturnValue({ screenY: 460 });
  await act(async () => listeners.keyboardDidShow());
  expect(image).not.toHaveBeenCalled();
  keyboard.metrics.mockReturnValue(undefined);
  await act(async () => listeners.keyboardDidHide());
  expect(image).toHaveBeenCalled();
});

it('validates every visible login field, focuses the first error and submits corrected values with Enter', async () => {
  const { fields, focus, onSubmit, edit, enter, submit } = await mountAuth({ includeServerUrl: true });
  expect(fields['form.password']).toMatchObject({
    required: true,
    showPasswordLabel: 'password.show',
    hidePasswordLabel: 'password.hide',
  });
  expect(fields['form.password'].newPassword).toBeUndefined();
  expect(submit.disabled).toBeFalsy();
  await act(async () => submit.onPress());
  expect(onSubmit).not.toHaveBeenCalled();
  expect(fields['form.url'].error).toBe('form.urlRequired');
  expect(fields['form.email'].error).toBe('form.emailRequired');
  expect(fields['form.password'].error).toBe('form.passwordRequired');
  expect(focus).toHaveBeenCalledWith('form.url');
  await edit('url', 'ftp://example.com');
  await edit('email', 'user@local');
  await enter('url');
  expect(fields['form.url'].error).toBe('form.urlInvalid');
  expect(fields['form.email'].error).toBe('form.emailInvalid');
  expect(onSubmit).not.toHaveBeenCalled();
  await edit('email', 'user@example.com');
  await edit('password', ' secret ');
  expect(fields['form.email'].error).toBeUndefined();
  await enter('password');
  expect(onSubmit).not.toHaveBeenCalled();
  await edit('url', ' localhost:3100/home/ ');
  await enter('email');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      serverUrl: 'https://localhost:3100/home',
      email: 'user@example.com',
      password: ' secret ',
    })
  );
});

it('submits the hosted setup form from the optional name and validates only rendered fields', async () => {
  const { fields, edit, enter, onSubmit } = await mountAuth({ setup: true, height: 600 });
  expect(fields['form.password']).toMatchObject({
    newPassword: true,
    requirementsLabel: 'password.rules',
    requirements: expect.arrayContaining([expect.objectContaining({ label: 'password.rule.length' })]),
  });
  expect(fields['form.name'].required).toBeFalsy();
  expect(fields['form.server'].required).toBe(true);
  expect(image).not.toHaveBeenCalled();
  await edit('server', '   ');
  await enter('name');
  expect(fields['form.server'].error).toBe('api.server.name');
  expect(fields['form.name'].error).toBeUndefined();
  expect(fields['form.url']).toBeUndefined();
  expect(onSubmit).not.toHaveBeenCalled();
  await edit('server', ' Home ');
  await edit('email', 'owner@example.test');
  await edit('password', 'secret');
  await enter('name');
  expect(fields['form.password'].error).toBe('password.rule.length');
  await edit('password', 'MyPassword1');
  await enter('name');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serverName: 'Home' }));
});

it('advances through native login fields without blurring and submits on Done', async () => {
  const { fields, focus, edit, enter, onSubmit } = await mountAuth({ OS: 'android', includeServerUrl: true });
  await edit('url', 'example.com');
  await enter('url');
  await vi.waitFor(() => expect(focus).toHaveBeenCalledWith('form.email'));
  await edit('email', 'user@example.com');
  await enter('email');
  expect(fields['form.url']).toMatchObject({ returnKeyType: 'next', submitBehavior: 'submit' });
  expect(fields['form.email']).toMatchObject({ returnKeyType: 'next', submitBehavior: 'submit' });
  await vi.waitFor(() => expect(focus.mock.calls).toEqual([['form.email'], ['form.password']]));
  expect(onSubmit).not.toHaveBeenCalled();
  await edit('password', 'secret');
  expect(fields['form.password'].returnKeyType).toBe('done');
  await enter('password');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serverUrl: 'https://example.com' }));
});

it('advances grouped number fields on native and submits only the last one', async () => {
  platform.OS = 'android';
  const save = vi.fn();
  const focus = vi.fn();
  let input;
  await createTestRoot().renderHook(() => {
    input = useInputSequence(save, 2);
  })();
  input(1).ref({ focus });
  input(0).onSubmitEditing();
  expect(focus).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  input(1).onSubmitEditing();
  expect(save).toHaveBeenCalledOnce();
});

it('ignores Enter while a login request is pending', async () => {
  const { fields, edit, enter, onSubmit } = await mountAuth({ submitting: true, includeServerUrl: true });
  expect(Object.values(fields).every((field) => field.disabled)).toBe(true);
  await edit('url', 'example.com');
  await edit('email', 'user@example.com');
  await edit('password', 'secret');
  await enter('password');
  expect(onSubmit).not.toHaveBeenCalled();
});

it.each(['android', 'ios'])('keeps login scrollable with the keyboard open on %s', async (OS) => {
  platform.OS = OS;
  keyboardView.mockClear();
  await createTestRoot().render(createElement(FullScreenPage));
  expect(scrollView.mock.lastCall[0]).toMatchObject({
    keyboardShouldPersistTaps: 'handled',
    contentContainerStyle: { flexGrow: 1 },
  });
  if (OS === 'android') {
    expect(keyboardView.mock.lastCall[0]).toMatchObject({ behavior: 'padding', keyboardVerticalOffset: 24 });
  } else {
    expect(keyboardView).not.toHaveBeenCalled();
    expect(scrollView.mock.lastCall[0].automaticallyAdjustKeyboardInsets).toBe(true);
  }
});
