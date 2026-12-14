import { act, createElement } from 'react';
import { useForm } from 'react-hook-form';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { FormInput } from '../src/components/FormInput';

const input = vi.hoisted(() => vi.fn(() => null));
vi.mock('@repo/shared/native', () => ({ Input: input }));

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
