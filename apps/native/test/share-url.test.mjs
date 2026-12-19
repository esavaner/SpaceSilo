import { afterEach, expect, it, vi } from 'vitest';
import { guestApiBase, shareUrl } from '../src/lib/share-url';

vi.mock('expo-constants', () => ({ default: { expoConfig: { hostUri: '192.168.1.5:8081' } } }));

const web = 'http://localhost:8081';
const core = 'http://localhost:3100';
const path = '/share#id.secret';
const guest = '/api/guest/id';

afterEach(() => vi.unstubAllGlobals());

it('copies an Expo Web link and opens it against core without a signed-in server', () => {
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('window', { location: { origin: web } });
  expect(shareUrl(core, path)).toBe(web + path);
  expect(shareUrl('http://127.0.0.1:3100', path)).toBe(web + path);
  expect(guestApiBase('id', '')).toBe(core + guest);
});

it('preserves the port of a second local server across the copied link', () => {
  const local = 'http://localhost:3101';
  const link = new URL(shareUrl(local, path, web));
  expect(link.origin).toBe(web);
  expect(link.hash).toBe('#id.secret');
  expect(guestApiBase('id', link.search, web)).toBe(local + guest);
});

it('uses the Expo host on native development builds connected to the same computer', () => {
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('window', undefined);
  expect(shareUrl('http://192.168.1.5:3100', path)).toBe('http://192.168.1.5:8081' + path);
});

it('never takes a guest API hostname from the link', () => {
  expect(guestApiBase('id', '?corePort=3100@other.example', web)).toBeNull();
  expect(guestApiBase('id', '?corePort=65536', web)).toBeNull();
  expect(guestApiBase('id', '?host=other.example', web)).toBe(core + guest);
  expect(shareUrl('https://other.example:3100', path, web)).toBe('https://other.example:3100' + path);
});

it('keeps bundled guest pages on their source server even with a port in the query', () => {
  vi.stubGlobal('__DEV__', false);
  vi.stubGlobal('window', { location: { origin: web } });
  expect(shareUrl(core, path)).toBe(core + path);
  expect(guestApiBase('id', '?corePort=3101')).toBe(guest);
});
