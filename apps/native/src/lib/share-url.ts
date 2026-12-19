import { API_PREFIX_PATH, CORE_PORT } from '@repo/shared/common';
import Constants from 'expo-constants';

const defaultCorePort = String(CORE_PORT);
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function expoOrigin() {
  if (!__DEV__) return;
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
  const host = Constants.expoConfig?.hostUri;
  return host ? 'http://' + host : undefined;
}

// Only the port changes in local development. A link must never choose a host
// that receives a guest's password. Bundled sites always use the source origin.
export function shareUrl(core: string, path: string, web = expoOrigin()) {
  if (!web) return core + path;
  const server = new URL(core);
  const app = new URL(web);
  const local = loopback.has(server.hostname) && loopback.has(app.hostname);
  if ((!local && server.hostname !== app.hostname) || server.protocol !== app.protocol || !server.port) {
    return core + path;
  }
  const link = new URL(path, app);
  if (server.port !== defaultCorePort) link.searchParams.set('corePort', server.port);
  return link.href;
}

export function guestApiBase(id: string, search: string, web = expoOrigin()) {
  const path = API_PREFIX_PATH + '/guest/' + id;
  if (!web) return path;
  const server = new URL(web);
  const port = new URLSearchParams(search).get('corePort') ?? defaultCorePort;
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return null;
  server.port = port;
  return server.origin + path;
}
