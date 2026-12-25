import { act, createElement, useImperativeHandle } from 'react';
import { emailSchema, nonBlankString, requiredTrimmedString } from '@repo/shared/common';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { OnboardingAuthForm } from '../src/components/onboarding/auth-form';
import { FullScreenPage } from '../src/components/full-screen-page';
import { usePasswordRequirements } from '../src/hooks/usePasswordRequirements';

const input = vi.hoisted(() => vi.fn(() => null));
const image = vi.hoisted(() => vi.fn(() => null));
const dimensions = vi.hoisted(() => ({ width: 390, height: 844 }));
const keyboard = vi.hoisted(() => ({ metrics: vi.fn(), addListener: vi.fn(() => ({ remove: vi.fn() })) }));
const platform = vi.hoisted(() => ({ OS: 'web', isTV: false }));
const button = vi.hoisted(() => vi.fn(() => null));
const keyboardView = vi.hoisted(() => vi.fn(({ children }) => children));
const scrollView = vi.hoisted(() => vi.fn(() => null));
vi.mock('react-native', () => ({
  Platform: platform,
  KeyboardAvoidingView: keyboardView,
  ScrollView: scrollView,
  Image: image,
  Keyboard: keyboard,
  useWindowDimensions: () => dimensions,
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24 }) }));
vi.mock('react-i18next');
vi.mock('styled-components/native');
vi.mock('@repo/shared/native', async () => ({
  Input: input,
  PasswordInput: input,
  Button: button,
  Text: { H1: () => null },
  ...(await import('./theme.mjs')),
}));

async function mountAuth({ OS = 'web', isTV = false, height = 844, dev = false, ...props } = {}) {
  vi.stubGlobal('__DEV__', dev);
  Object.assign(platform, { OS, isTV });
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
  await act(async () => root.render(createElement(OnboardingAuthForm, { submitting: false, ...props, onSubmit })));
  const edit = (name, value) => act(async () => fields['form.' + name].onChangeText(value));
  const enter = (name) => act(async () => fields['form.' + name].onSubmitEditing());
  return { fields, focus, onSubmit, edit, enter, submit: button.mock.lastCall[0] };
}

it.each([false, true])('keeps the welcome image decorative on tall screens (setup %s)', async (setup) => {
  await mountAuth({ setup });
  expect(image.mock.lastCall[0]).toMatchObject({ alt: '', accessible: false, resizeMode: 'contain' });
});

it.each([false, true])('leaves room for form fields on short screens (setup %s)', async (setup) => {
  const { fields } = await mountAuth({ setup, height: 360 });
  expect(image).not.toHaveBeenCalled();
  expect(fields['form.password']).toBeDefined();
});

it('makes room for the keyboard and restores the welcome image after dismissal', async () => {
  await mountAuth({ OS: 'android' });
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
    showPasswordLabel: 'password.show',
    hidePasswordLabel: 'password.hide',
  });
  expect(submit.disabled).toBeFalsy();
  await act(async () => submit.onPress());
  expect(onSubmit).not.toHaveBeenCalled();
  expect(fields['form.url'].error).toBe('form.urlRequired');
  expect(fields['form.email'].error).toBe('form.emailRequired');
  expect(fields['form.password'].error).toBe('form.passwordRequired');
  expect(focus).toHaveBeenCalledWith('form.url');
  await edit('url', 'example.com');
  await edit('email', 'user@local');
  await enter('url');
  expect(fields['form.email'].error).toBe('form.emailInvalid');
  expect(onSubmit).not.toHaveBeenCalled();
  await edit('email', 'user@example.com');
  await edit('password', 'secret');
  expect(fields['form.email'].error).toBeUndefined();
  await enter('email');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ serverUrl: 'https://example.com', email: 'user@example.com', password: 'secret' })
  );
});

it('keeps HTML email validation for connections and distinguishes missing and invalid addresses', () => {
  const schema = emailSchema('required', 'invalid');
  expect(schema.safeParse('').error.issues[0].message).toBe('required');
  expect(schema.safeParse('user@').error.issues[0].message).toBe('invalid');
  expect(schema.parse('user@local')).toBe('user@local');
});

it('rejects blank names but preserves spaces in file names and group IDs', () => {
  const name = nonBlankString('required');
  const trimmed = requiredTrimmedString('required');
  for (const value of ['', ' \t ']) {
    expect(name.safeParse(value).success).toBe(false);
    expect(trimmed.safeParse(value).success).toBe(false);
  }
  expect(name.parse(' Vacation ')).toBe(' Vacation ');
  expect(trimmed.parse(' Vacation ')).toBe('Vacation');
});

it('rejects unsupported server URLs and normalizes a bare host with a port and path', async () => {
  const { fields, edit, enter, onSubmit } = await mountAuth({ includeServerUrl: true });
  await edit('email', 'user@example.com');
  await edit('password', ' secret ');
  await edit('url', '   ');
  await enter('password');
  expect(fields['form.url'].error).toBe('form.urlRequired');
  for (const url of [
    'ftp://example.com',
    'bad host',
    'https://name:pass@example.com',
    'host/path?key=value',
    'host/#key',
  ]) {
    await edit('url', url);
    expect(fields['form.url'].error).toBe('form.urlInvalid');
  }
  expect(onSubmit).not.toHaveBeenCalled();
  await edit('url', ' localhost:3100/home/ ');
  await enter('password');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ serverUrl: 'https://localhost:3100/home', password: ' secret ' })
  );
});

it.each([
  [true, 'localhost:3100', 'http://localhost:3100'],
  [true, '127.0.0.1:3100', 'http://127.0.0.1:3100'],
  [true, '[::1]:3100', 'http://[::1]:3100'],
  [true, '10.0.2.2:3100', 'http://10.0.2.2:3100'],
  [true, '172.31.0.1:3100', 'http://172.31.0.1:3100'],
  [true, '172.32.0.1:3100', 'https://172.32.0.1:3100'],
  [true, ' 192.168.1.10:3100/ ', 'http://192.168.1.10:3100'],
  [true, '192.168.1.10.example.com:3100', 'https://192.168.1.10.example.com:3100'],
  [true, 'https://localhost:3100', 'https://localhost:3100'],
  [true, 'localhost:3101', 'https://localhost:3101'],
  [true, 'example.com:3100', 'https://example.com:3100'],
  [false, 'localhost:3100', 'https://localhost:3100'],
  [false, '192.168.1.10:3100', 'https://192.168.1.10:3100'],
  [false, 'http://localhost:3100', 'http://localhost:3100'],
])('defaults to HTTP only for bare local Core addresses in development (dev %s, %s)', async (dev, address, expected) => {
  const { edit, enter, onSubmit } = await mountAuth({ includeServerUrl: true, dev });
  await edit('url', address);
  await edit('email', 'user@example.com');
  await edit('password', 'secret');
  await enter('password');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serverUrl: expected }));
});

it('submits the hosted setup form from the optional name and validates only rendered fields', async () => {
  const { fields, edit, enter, onSubmit } = await mountAuth({ setup: true });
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

it.each([
  ['android', true],
  ['android', false],
  ['ios', false],
])('advances through login fields without blurring on %s (TV %s) and submits on Done', async (OS, isTV) => {
  const { fields, focus, edit, enter, onSubmit } = await mountAuth({ OS, isTV, includeServerUrl: true });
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
  expect(onSubmit).toHaveBeenCalledOnce();
});

it('ignores Enter while a login request is pending', async () => {
  const { edit, enter, onSubmit } = await mountAuth({ submitting: true });
  await edit('email', 'user@example.com');
  await edit('password', 'secret');
  await enter('password');
  expect(onSubmit).not.toHaveBeenCalled();
});

it.each(['android', 'ios'])('keeps login scrollable with the keyboard open on %s', async (OS) => {
  platform.OS = OS;
  keyboardView.mockClear();
  const root = createTestRoot();
  await act(async () => root.render(createElement(FullScreenPage)));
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

it('enforces password requirements during validation even with an enabled submit button', async () => {
  const root = createTestRoot();
  let schema;
  function Form() {
    schema = usePasswordRequirements().passwordSchema;
    return null;
  }
  await act(async () => root.render(createElement(Form)));
  expect(schema.safeParse('').error.issues[0].message).toBe('form.passwordRequired');
  expect(schema.safeParse('weak').error.issues[0].message).toBe('password.rule.length');
  expect(schema.safeParse('password1').error.issues[0].message).toBe('password.rule.mixed-case');
  expect(schema.safeParse('Password').error.issues[0].message).toBe('password.rule.number');
  expect(schema.parse('Password1')).toBe('Password1');
  const limit = 'Aa1b' + 'é'.repeat(34);
  expect(schema.parse(limit)).toBe(limit);
  expect(schema.safeParse(limit + '1').error.issues[0].message).toBe('password.rule.bytes');
});
