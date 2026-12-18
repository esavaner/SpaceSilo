import { storage } from '../utils/storage';

export const SERVER_LIST_KEY = 'servers';
const tokenKey = (serverId: string) => `spacesilo-server-${serverId}-refresh-token`;

export function parseServerList(raw: string | null): unknown[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Stored server connections are invalid');
  return parsed;
}

export const readRefreshToken = async (serverId: string) => (await storage.get(tokenKey(serverId))) ?? undefined;

export const writeRefreshToken = (serverId: string, token?: string) =>
  token ? storage.set(tokenKey(serverId), token) : storage.delete(tokenKey(serverId));
