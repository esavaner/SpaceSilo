import { groupBy, type NotificationEvent, type NotificationResponse } from '@repo/shared/common';
import type { TFunction } from 'i18next';
import { translateDescriptor } from '../i18n/translate';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';
import { getUploadOutcome, uploadSourceLabel } from './upload-summary';
import { fileSize } from './common';

type Entry = NotificationResponse & { serverId: string };

export function groupNotifications(servers: ServerConnectionWithClient[], data: Entry[]) {
  const byServer = groupBy(data, (item) => item.serverId);
  return servers.flatMap(({ id, client, label, baseUrl }) => {
    // Each source already returns its activity in newest-first order.
    const entries = byServer.get(id);
    if (!entries) return [];
    const duplicate = servers.some((other) => other.id !== id && other.label === label);
    const url = duplicate ? new URL(baseUrl) : null;
    const address = url && url.origin + (url.pathname === '/' ? '' : url.pathname);
    const account = [client.account?.email, address].filter(Boolean).join(' · ');
    return [{ id, label, account, entries }];
  });
}

type Summary = { title: string; details: string; tone: 'info' | 'success' | 'warning' | 'error' };

export function notificationSummary(t: TFunction, event: NotificationEvent): Summary {
  switch (event.kind) {
    case 'invite': {
      const { shelf, access, inviter } = event.invite;
      return {
        title: t('notifications.invitation', { name: inviter.name || inviter.email, shelf: shelf.name }),
        details: t(`files.access.${access}`),
        tone: 'info',
      };
    }
    case 'upload': {
      const source = uploadSourceLabel(t, event.source);
      const { title, tone, details } = getUploadOutcome(t, event);
      return { title: `${source} · ${title}`, details, tone };
    }
    case 'scan': {
      const issues = event.failed || event.unrecognized;
      const result = event.error ? 'scan.failed' : issues ? 'scan.issues' : 'scan.completed';
      const details = [
        t(event.mode === 'index' ? 'notifications.index' : 'notifications.organize'),
        `${event.processed} ${t('notifications.processed')}`,
      ];
      if (event.indexed) details.push(`${event.indexed} ${t('notifications.indexed')}`);
      if (event.moved) details.push(`${event.moved} ${t('notifications.moved')}`);
      if (event.skipped) details.push(`${event.skipped} ${t('uploads.result.skipped')}`);
      if (event.failed) details.push(`${event.failed} ${t('uploads.result.failed')}`);
      if (event.unrecognized) {
        details.push(`${event.unrecognized} ${t('notifications.unrecognized', { count: event.unrecognized })}`);
      }
      return {
        title: `${t('nav.gallery')} · ${t(result)}`,
        details: details.join(' · '),
        tone: event.error ? 'error' : issues ? 'warning' : 'success',
      };
    }
    case 'backupWarning': {
      if ('source' in event)
        return {
          title: t('backups.route', { source: event.source, destination: event.destination }),
          details: t(`backups.${event.reason}`),
          tone: 'warning',
        };
      return {
        title: t('nav.backups'),
        details: t(event.reason === 'low' ? 'api.backup.lowSpace' : 'api.backup.spaceUnavailable'),
        tone: 'warning',
      };
    }
    case 'backup': {
      const details = [event.destination, `${Math.round(event.durationMs / 1000)} ${t('notifications.seconds')}`];
      if (event.count !== undefined) details.push(`${event.count} ${t('count.item', { count: event.count })}`);
      if (event.error) details.push(translateDescriptor(t, event.error));
      else if (event.cleanupPending) details.push(t('backups.cleanupWarning'));
      if (event.shortfallBytes)
        details.push(t('backups.allowance.shortfall', { size: fileSize(event.shortfallBytes) }));
      return {
        title: t(
          event.error
            ? 'notifications.backupFailed'
            : event.cleanupPending
              ? 'notifications.backupWarning'
              : 'notifications.backupComplete'
        ),
        details: details.join(' · '),
        tone: event.error ? 'error' : event.cleanupPending ? 'warning' : 'success',
      };
    }
  }
}
