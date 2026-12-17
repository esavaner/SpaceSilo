import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ClientStatus } from '../src/api/_client';
import { ConnectionList } from '../src/components/ConnectionList';

const context = { allServers: [] };
vi.mock('@/api/_client', () => vi.importActual('../src/api/_client'));
vi.mock('@/components/layout', () => vi.importActual('../src/components/layout'));
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => context }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('expo-router', () => ({
  Link: ({ href, children }) => createElement('a', { href: href.params.serverId }, children),
}));
vi.mock('styled-components/native', () => {
  const styled = (component) => () => component;
  styled.View = styled.Pressable = styled(({ children }) => children);
  return { default: styled };
});
vi.mock('@repo/shared/native/toast', () => ({}));
vi.mock('@repo/shared/native', () => {
  const content = ({ children }) => children;
  return {
    theme: {
      breakpointNumbers: {},
      spacing: {},
      radius: {},
      colors: { surface: {}, text: {}, neutral: {} },
      borderWeight: {},
    },
    useThemeColors: () => ({ surface: {}, text: {}, primary: {} }),
    Icon: new Proxy({}, { get: () => () => null }),
    Text: { S: content, L: content, H3: ({ children }) => createElement('h3', null, children) },
    Badge: ({ children }) => createElement('span', null, children),
    Button: ({ children, accessibilityLabel, isIcon }) => (isIcon ? accessibilityLabel : children),
  };
});

it('links the entire summary in both groups and keeps card controls outside the link', () => {
  const server = (id, status, serverDisabled = false) => ({
    id,
    label: id,
    baseUrl: 'https://' + id,
    client: { status, serverDisabled },
  });
  context.allServers = [
    server('home', ClientStatus.ERROR),
    server('work', ClientStatus.LOGGED_IN),
    server('family', ClientStatus.LOGGED_OUT),
    server('archive', ClientStatus.LOGGED_IN, true),
  ];
  const render = () => renderToStaticMarkup(createElement(ConnectionList, { busyServerId: null, onRemove: vi.fn() }));
  const html = render();
  const [online, others] = html.split('<h3>connections.otherServers</h3>');
  expect(online).toContain('<h3>connections.onlineServers</h3>');
  const card = (id, status) =>
    `<a href="${id}">${id}<span>connections.status.${status}</span>https://${id}</a>removeconnections.setDefault`;
  expect(online).toContain(card('work', 'online'));
  expect(others).toContain(card('home', 'offline'));
  expect(others).toContain(card('family', 'signedOut'));
  expect(others).toContain(card('archive', 'disabled'));
  expect(html.match(/<a /g)).toHaveLength(4);

  context.allServers = [server('home', ClientStatus.LOGGED_IN)];
  const recovered = render();
  expect(recovered).toContain('<a href="home">home');
  expect(recovered).not.toContain('connections.otherServers');
});
