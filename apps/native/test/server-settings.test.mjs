import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';
import { ServerSettings } from '../src/components/server-settings';

const input = vi.hoisted(() => vi.fn(() => null));
const toggle = vi.hoisted(() => vi.fn(() => null));
let settings;

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: settings }),
  useQueryClient: () => ({}),
  useMutation: () => ({}),
}));
vi.mock('@repo/shared/native', () => ({
  Input: input,
  Switch: toggle,
  Button: () => null,
  LoadingState: () => null,
  Icon: {},
}));
vi.mock('@repo/shared/native/toast', () => ({}));
vi.mock('@/i18n/translate', () => ({}));
vi.mock('styled-components/native', () => ({
  default: {
    View:
      () =>
      ({ children }) =>
        children,
  },
}));
vi.mock('../src/components/layout', () => {
  const Stack = ({ children }) => children;
  return { CompactStack: Stack, Section: Stack, WrappingGrid: Stack, SecondaryText: () => null };
});
vi.mock('../src/components/settings-layout', () => ({ SettingsHeading: () => null }));
vi.mock('../src/components/server-media-settings', () => ({
  useMediaJob: () => ({ busy: false }),
  MediaJobControls: () => null,
}));

it('keeps server fields controlled on every render when settings arrive after mount', async () => {
  const root = createTestRoot();
  const server = { id: 'home', client: { settings: {} } };
  const render = () => act(async () => root.render(createElement(ServerSettings, { server, visible: true })));
  await render();
  expect(input).not.toHaveBeenCalled();

  settings = {
    serverName: 'Home',
    maxUploadSize: 10485760,
    previewsEnabled: true,
    thumbnailMaxSize: 300,
    previewMaxSize: 1920,
  };
  await render();

  const fields = {};
  for (const [{ label, value }] of input.mock.calls) {
    expect(value, label).toBeTypeOf('string');
    fields[label] = value;
  }
  expect(fields).toEqual({
    'form.server': 'Home',
    'limits.upload': '10',
    'mediaSettings.thumbnailSize': '300',
    'mediaSettings.previewSize': '1920',
  });
  for (const [{ checked }] of toggle.mock.calls) expect(checked).toBeTypeOf('boolean');
  expect(toggle.mock.lastCall[0].checked).toBe(true);
});
