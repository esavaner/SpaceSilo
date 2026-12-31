import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { ClientStatus } from '@/api/_client';
import { ConnectionList } from '@/components/ConnectionList';

const context = { allServers: [] };
vi.mock('@/providers/ServerProvider', () => ({ useServerContext: () => context }));
vi.mock('react-i18next');
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-router', () => ({
  Link: ({ href, children }) =>
    createElement('a', { href: href.params.serverId, 'aria-label': children.props.accessibilityLabel }, children),
}));
vi.mock('styled-components/native');
vi.mock('@repo/shared/native/toast', () => ({}));
vi.mock('@repo/shared/native', async () => {
  const content = ({ children }) => children;
  return {
    ...(await import('../fixtures/theme.mjs')),
    useModal: () => ({}),
    Text: { S: content, L: content, H3: ({ children }) => createElement('h3', null, children) },
    Badge: ({ children }) => createElement('span', null, children),
    Button: content,
    IconButton: ({ accessibilityLabel }) => accessibilityLabel,
  };
});

const server = (id, status, serverDisabled = false) => ({
  id,
  label: id,
  baseUrl: 'https://' + id,
  client: { status, serverDisabled },
});

it('sorts each group with its default first and keeps controls outside the card link', () => {
  context.allServers = [
    server('home', ClientStatus.ERROR),
    server('work', ClientStatus.LOGGED_IN),
    server('family', ClientStatus.LOGGED_OUT),
    server('archive', ClientStatus.LOGGED_IN, true),
    server('studio', ClientStatus.LOGGED_IN),
    server('backup', ClientStatus.LOGGED_IN),
  ];
  context.defaultServer = context.allServers[0];
  const render = () => renderToStaticMarkup(createElement(ConnectionList));
  const online = '<h3>connections.onlineServers</h3>';
  const others = '<h3>connections.otherServers</h3>';
  const card = (id, status) => {
    const isDefault = id === context.defaultServer?.id;
    const label = isDefault ? 'nav.defaultServer' : id;
    return (
      `<a href="${id}" aria-label="${label}, connections.status.${status}, https://${id}"></a>` +
      `${id}<span>connections.status.${status}</span>https://${id}` +
      (isDefault ? '' : 'connections.setDefault') +
      'remove'
    );
  };
  expect(render()).toBe(
    online +
      card('backup', 'online') +
      card('studio', 'online') +
      card('work', 'online') +
      others +
      card('home', 'offline') +
      card('archive', 'disabled') +
      card('family', 'signedOut')
  );

  context.defaultServer = context.allServers[1];
  expect(render()).toBe(
    online +
      card('work', 'online') +
      card('backup', 'online') +
      card('studio', 'online') +
      others +
      card('archive', 'disabled') +
      card('family', 'signedOut') +
      card('home', 'offline')
  );

  context.allServers = [context.defaultServer];
  expect(render()).toBe(online + card('work', 'online'));
});

it('groups static TV cards by availability and offers the appropriate session action before Remove', () => {
  context.allServers = [
    server('home', ClientStatus.LOGGED_IN),
    server('family', ClientStatus.LOGGED_OUT),
    server('work', ClientStatus.ERROR),
  ];
  context.defaultServer = context.allServers[2];
  const cards = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(ConnectionList, { onTvSignIn: vi.fn() })
    )
  );
  expect(cards).not.toContain('href');
  expect(cards).not.toContain('connections.setDefault');
  expect(cards).toBe(
    '<h3>connections.onlineServers</h3>' +
      'home<span>connections.status.online</span>https://homeconnections.logoutremove' +
      '<h3>connections.otherServers</h3>' +
      'work<span>connections.status.offline</span>https://workconnections.retryremove' +
      'family<span>connections.status.signedOut</span>https://familyconnections.loginremove'
  );
});
