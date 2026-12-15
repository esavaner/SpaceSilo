import { act, createElement, useImperativeHandle } from 'react';
import { useForm } from 'react-hook-form';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { FormInput } from '../src/components/FormInput';
import { OnboardingAuthForm } from '../src/components/onboarding/auth-form';
import { FullScreenPage } from '../src/components/full-screen-page';
import { usePasswordRequirements } from '../src/hooks/usePasswordRequirements';

const input = vi.hoisted(() => vi.fn(() => null));
const platform = vi.hoisted(() => ({ OS: 'web', isTV: false }));
const button = vi.hoisted(() => vi.fn(() => null));
const keyboardView = vi.hoisted(() => vi.fn(({ children }) => children));
const scrollView = vi.hoisted(() => vi.fn(() => null));
vi.mock('react-native', () => ({ Platform: platform, KeyboardAvoidingView: keyboardView, ScrollView: scrollView }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24 }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('@/components/FormInput', () => vi.importActual('../src/components/FormInput'));
vi.mock('@/hooks/useValidators', () => vi.importActual('../src/hooks/useValidators'));
vi.mock('@/lib/server-url', () => vi.importActual('../src/lib/server-url'));
vi.mock('styled-components/native', () => ({
  default: {
    View:
      () =>
      ({ children }) =>
        children,
  },
}));
vi.mock('@repo/shared/native', async () => ({
  ...(await vi.importActual('../../shared/src/config/validators')),
  Input: input,
  Button: button,
  Text: { H1: () => null },
  theme: { spacing: {}, colors: { surface: {} } },
}));

it('forwards edits and shows validation errors on blur, clearing them after correction', async () => {
  const root = createTestRoot();
  const field = () => input.mock.lastCall[0];
  function Form() {
    const { control } = useForm({ mode: 'onBlur', defaultValues: { name: 'Home' } });
    return createElement(FormInput, { control, name: 'name', rules: { required: 'Required' } });
  }
  await act(async () => root.render(createElement(Form)));
  expect(field().value).toBe('Home');
  await act(async () => field().onChangeText(''));
  await act(async () => field().onBlur());
  expect(field().error).toBe('Required');
  await act(async () => field().onChangeText('Work'));
  await act(async () => field().onBlur());
  expect(field().value).toBe('Work');
  expect(field().error).toBeUndefined();
});

async function mountAuth({ OS = 'web', isTV = false, ...props } = {}) {
  Object.assign(platform, { OS, isTV });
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

it('validates every visible login field, focuses the first error and submits corrected values with Enter', async () => {
  const { fields, focus, onSubmit, edit, enter, submit } = await mountAuth({ includeServerUrl: true });
  expect(submit.disabled).toBeFalsy();
  await act(async () => submit.onPress());
  expect(onSubmit).not.toHaveBeenCalled();
  expect(fields['form.url'].error).toBe('form.urlRequired');
  expect(fields['form.email'].error).toBe('form.emailRequired');
  expect(fields['form.password'].error).toBe('form.passwordRequired');
  expect(focus).toHaveBeenCalledWith('form.url');
  await edit('url', 'example.com');
  await edit('email', 'invalid');
  await enter('url');
  expect(fields['form.email'].error).toBe('form.emailInvalid');
  expect(onSubmit).not.toHaveBeenCalled();
  await edit('email', 'user@example.com');
  await edit('password', 'secret');
  expect(fields['form.email'].error).toBeUndefined();
  await enter('email');
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ email: 'user@example.com', password: 'secret' })
  );
});

it('submits the hosted setup form from the optional name and validates only rendered fields', async () => {
  const { fields, enter, onSubmit } = await mountAuth({ includeName: true, includeServerName: true });
  await enter('name');
  expect(fields['form.server'].error).toBe('api.server.name');
  expect(fields['form.name'].error).toBeUndefined();
  expect(fields['form.url']).toBeUndefined();
  expect(onSubmit).not.toHaveBeenCalled();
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
  await expect(schema.validate('')).rejects.toThrow('form.passwordRequired');
  await expect(schema.validate('weak')).rejects.toThrow('password.rule.length');
  await expect(schema.validate('Password1')).resolves.toBe('Password1');
});
