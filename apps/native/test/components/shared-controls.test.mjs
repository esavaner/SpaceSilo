import { act, createElement } from 'react';
import { renderToStaticMarkup as markup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useWebTitle } from '../../../shared/src/components/component-utils';
import * as controls from '../../../shared/src/components/button';
import { Disclosure } from '../../../shared/src/components/info-note';
import { ListRow } from '../../../shared/src/components/list-row';
import { ErrorMessage } from '../../../shared/src/components/text';
import { Input, SearchInput } from '../../../shared/src/components/input';
import { useToggleField } from '../../../shared/src/components/use-toggle-field';
import { Checkbox } from '../../../shared/src/components/checkbox';
import { Switch } from '../../../shared/src/components/switch';
import { Dropzone } from '../../../shared/src/components/dropzone';
import { ColorPicker } from '../../../shared/src/components/color-picker';
import { createTestRoot } from '../fixtures/react-root.mjs';

vi.mock('react-native', () => import('react-native-web'));
vi.mock('react-native-reanimated', async () => ({
  default: { View: (await import('react-native-web')).View },
  useAnimatedStyle: (read) => read(),
  withTiming: (value) => value,
}));
vi.mock('../../../shared/node_modules/reanimated-color-picker', () => ({}));
vi.mock('../../../shared/src/components/dropdown', () => ({ DropdownMenu: () => null }));
// Render the controls against RN Web without a browser stylesheet.
vi.mock('styled-components/native', async (importOriginal) => {
  const { css, createTheme } = await importOriginal();
  const { Pressable, Text, TextInput, View } = await import('react-native-web');
  const styled = (component) => () => component;
  styled.Pressable = styled(Pressable);
  styled.Text = styled(Text);
  styled.View = styled(View);
  styled.View.attrs = () => styled.View;
  styled.TextInput = styled(TextInput);
  return { default: styled, css, createTheme };
});
vi.mock('../../../shared/src/assets/icons', async () => ({
  ...(await import('../fixtures/theme.mjs')),
  IconProvider: ({ children }) => children,
}));

it('keeps required markers out of field names and connects help and errors to the input', () => {
  const html = markup(
    createElement(Input, {
      id: 'email',
      label: 'Email',
      required: true,
      info: 'Account email',
      error: 'Check the address',
    })
  );
  expect(html).toContain('aria-labelledby="email-label"');
  expect(html).toMatch(/id="email-label"[^>]*>Email<\//);
  expect(html).toContain('aria-required="true"');
  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain('aria-describedby="email-info email-error"');
  expect(html).toContain('role="alert"');
});

it.each([
  ['input', Input],
  ['checkbox', Checkbox],
  ['switch', Switch],
])('keeps disabled %s help available without announcing stale errors', (_, Control) => {
  const html = markup(
    createElement(Control, {
      id: 'field',
      label: 'Field',
      disabled: true,
      info: 'Locked',
      error: 'Invalid',
    })
  );
  expect(html).toContain('aria-describedby="field-info"');
  expect(html).toContain('Locked');
  expect(html).not.toContain('aria-invalid="true"');
  expect(html).not.toContain('role="alert"');
});

it('preserves controlled and uncontrolled toggle presses and labeling', async () => {
  const onValueChange = vi.fn();
  const onPress = vi.fn();
  let control;
  const render = createTestRoot().renderHook((props) => {
    const field = { id: 'field', label: 'Label', onValueChange, onPress, ...props };
    control = useToggleField('checkbox', field).controlProps;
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

it('offers a clear action only for editable, nonempty searches', () => {
  const props = { label: 'Search', value: 'flower', onChangeText: vi.fn(), clearLabel: 'Clear' };
  const search = (overrides) => markup(createElement(SearchInput, { ...props, ...overrides }));
  expect(search()).toContain('aria-label="Clear"');
  expect(search({ value: '' })).not.toContain('aria-label="Clear"');
  expect(search({ disabled: true })).not.toContain('aria-label="Clear"');
  expect(search({ readOnly: true })).not.toContain('aria-label="Clear"');
});

it('connects web file selection to the dropzone with the same filter and disabled state', () => {
  const props = { accessibilityLabel: 'Upload', accept: 'image/*,video/*', onWebFiles: vi.fn() };
  const render = (disabled) => markup(createElement(Dropzone, { ...props, disabled }, 'Pick files'));
  const html = render(false);
  expect(html).toContain('role="button"');
  expect(html).toMatch(/<input[^>]*type="file"[^>]*accept="image\/\*,video\/\*"[^>]*multiple/);
  expect(render(true)).toMatch(/<input[^>]*disabled/);
});

it('disables the submit button automatically while loading', () => {
  const render = (loading) => markup(createElement(controls.Button, { loading, onPress: vi.fn() }, 'Save'));
  expect(render(false)).not.toContain('aria-disabled="true"');
  const pending = render(true);
  expect(pending).toContain('aria-busy="true"');
  expect(pending).toContain('aria-disabled="true"');
  expect(pending).toContain('tabindex="-1"');
});

it('labels the icon button once and keeps disabled actions out of the tab order', () => {
  const icon = vi.fn(() => null);
  const props = { icon, accessibilityLabel: 'Move', onPress: vi.fn(), tone: 'secondary' };
  const html = markup(createElement(controls.IconButton, props));
  expect(html).toContain('role="button"');
  expect(html).toContain('aria-label="Move"');
  expect(icon.mock.lastCall[0]['aria-hidden']).toBe(true);
  expect(icon.mock.lastCall[0].color).toBeTruthy();
  const disabled = markup(createElement(controls.IconButton, { ...props, disabled: true }));
  expect(disabled).toContain('aria-disabled="true"');
  expect(disabled).toContain('tabindex="-1"');
  expect(icon.mock.lastCall[0].color).toBeUndefined();
});

it('updates the web tooltip when an action changes or its label goes away', async () => {
  const element = { removeAttribute: vi.fn() };
  let attach;
  const render = createTestRoot().renderHook(({ title }) => {
    attach = useWebTitle(title);
  });
  await render({ title: 'Play' });
  attach(element);
  expect(element.title).toBe('Play');
  await render({ title: 'Pause' });
  attach(element);
  expect(element.title).toBe('Pause');
  await render({});
  attach(element);
  expect(element.removeAttribute).toHaveBeenCalledWith('title');
});

it('mounts details only while the disclosure is expanded', async () => {
  using press = vi.spyOn(controls, 'Button').mockImplementation(() => null);
  const details = vi.fn(() => null);
  const root = createTestRoot();
  await root.render(createElement(Disclosure, { label: 'Details' }, createElement(details)));
  expect(press.mock.lastCall[0].accessibilityState.expanded).toBe(false);
  expect(details).not.toHaveBeenCalled();
  await act(async () => press.mock.lastCall[0].onPress());
  expect(press.mock.lastCall[0].accessibilityState.expanded).toBe(true);
  expect(details).toHaveBeenCalledOnce();
  await act(async () => press.mock.lastCall[0].onPress());
  expect(press.mock.lastCall[0].accessibilityState.expanded).toBe(false);
});

it('gives selectable search results a button role and leaves passive file details out of the tab order', () => {
  const onPress = vi.fn();
  const result = markup(createElement(ListRow, { title: 'Album', onPress }));
  expect(result).toContain('role="button"');
  expect(result).toContain('tabindex="0"');
  const details = markup(createElement(ListRow, { title: 'File' }));
  expect(details).not.toContain('role="button"');
  expect(details).not.toContain('tabindex="0"');
});

it('announces errors outside dialogs as alerts', () => {
  expect(markup(createElement(ErrorMessage, null, 'Failed'))).toContain('role="alert"');
});

it('keeps the saved color until randomize is pressed and disables randomizing while saving', () => {
  using button = vi.spyOn(controls, 'IconButton').mockImplementation(() => null);
  const props = {
    label: 'Color',
    closeLabel: 'Close',
    randomizeLabel: 'Randomize color',
    value: '#AABBCC',
    onValueChange: vi.fn(),
  };
  markup(createElement(ColorPicker, props));
  expect(props.onValueChange).not.toHaveBeenCalled();
  const [randomize] = button.mock.lastCall;
  expect(randomize.accessibilityLabel).toBe(props.randomizeLabel);
  expect(randomize.style.backgroundColor).toBe(props.value);
  using random = vi.spyOn(Math, 'random').mockReturnValue(0x001234 / 0x1000000);
  randomize.onPress();
  expect(props.onValueChange).toHaveBeenCalledExactlyOnceWith('#001234');
  markup(createElement(ColorPicker, { ...props, disabled: true }));
  expect(button.mock.lastCall[0].disabled).toBe(true);
});
