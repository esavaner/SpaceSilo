import type { NoteResponse } from '@repo/shared/common';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';

export function sortServers(servers: readonly ServerConnectionWithClient[], defaultServerId?: string) {
  return [...servers].sort(
    (a, b) => Number(b.id === defaultServerId) - Number(a.id === defaultServerId) || a.label.localeCompare(b.label)
  );
}

// A saved connection can be reused by a different account while queued work is pending.
export function findAccountServer(
  servers: ServerConnectionWithClient[],
  { serverId, accountId }: { serverId: string; accountId: string }
) {
  return servers.find((server) => server.id === serverId && server.client.account?.id === accountId);
}

export const formatDuration = (duration: number) => {
  const totalSeconds = Math.max(0, Math.round(duration));
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
};

export const fileSize = (bytes = 0) => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return (bytes / Math.pow(k, i)).toFixed(1) + ' ' + sizes[i];
};

export const formatMediaLocation = (latitude?: number | null, longitude?: number | null) => {
  if (latitude == null || longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
};

export const createId = () =>
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

function truncate(preview: string, limit: number) {
  return preview.length > limit ? `${preview.slice(0, limit).trimEnd()}...` : preview;
}

export const notePreview = (content: string, limit: number) => truncate(content.replace(/\s+/g, ' ').trim(), limit);

export function noteTitle(note: Pick<NoteResponse, 'title' | 'content'>, fallback: string, limit: number) {
  const title = note.title?.trim();
  if (title) return title;
  return truncate(note.content.split(/\r?\n/, 1)[0].trim() || fallback, limit);
}
