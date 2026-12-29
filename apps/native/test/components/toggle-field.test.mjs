import { act } from 'react';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { useToggleField } from '../../../shared/src/components/use-toggle-field';
import { expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('../../../shared/src/components/input', () => ({ getFieldA11y: () => ({}) }));

it.each(['checkbox', 'switch'])('preserves controlled and uncontrolled %s presses and labeling', async (role) => {
  const onValueChange = vi.fn();
  const onPress = vi.fn();
  let control;
  const render = createTestRoot().renderHook((props) => {
    control = useToggleField(role, { id: 'field', label: 'Label', onValueChange, onPress, ...props }).controlProps;
  });
  await render({ defaultChecked: true });
  expect(control['aria-labelledby']).toBe('field-label');
  await act(async () => control.onPress('press'));
  expect(control['aria-checked']).toBe(false);
  expect(onValueChange).toHaveBeenCalledWith(false);
  expect(onPress).toHaveBeenCalledWith('press');
  await render({ checked: true, hideLabel: true });
  await act(async () => control.onPress('press'));
  expect(control['aria-checked']).toBe(true);
  expect(control['aria-labelledby']).toBeUndefined();
  expect(control.accessibilityLabel).toBe('Label');
});
