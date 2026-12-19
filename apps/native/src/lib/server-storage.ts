import { parseServerBaseUrl } from '@repo/shared/common';
import { z } from 'zod';
import { storage } from '../utils/storage';

export const SERVER_LIST_KEY = 'servers';
const tokenKey = (serverId: string) => `spacesilo-server-${serverId}-refresh-token`;

const connection = z.strictObject({
  id: z.string().regex(/^[\w.-]+$/), // Part of the SecureStore token key.
  type: z.literal('core'),
  baseUrl: z.string().refine((value) => !!parseServerBaseUrl(value)),
  label: z.string().regex(/\S/),
  hidden: z.boolean(),
});
export type ServerConnection = z.infer<typeof connection>;
const connections = z.array(connection).refine((items) => new Set(items.map(({ id }) => id)).size === items.length);

// Reject the whole list before sending a refresh token or overwriting saved connections.
export function parseServerList(raw: string | null): ServerConnection[] {
  if (raw === null) return [];
  try {
    return connections.parse(JSON.parse(raw));
  } catch {
    throw new Error('Stored server connections are invalid');
  }
}

export const readRefreshToken = async (serverId: string) => (await storage.get(tokenKey(serverId))) ?? undefined;

export const writeRefreshToken = (serverId: string, token?: string) =>
  token ? storage.set(tokenKey(serverId), token) : storage.delete(tokenKey(serverId));
