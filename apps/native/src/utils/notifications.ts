import type { NotificationEvent, NotificationResponse } from '@repo/shared/common';
import type { TFunction } from 'i18next';
import { translateDescriptor } from '../i18n/translate';
import type { ServerConnectionWithClient } from '../providers/ServerProvider';
import { getUploadOutcome } from './upload-summary';

type Entry = NotificationResponse & { serverId: string };

export function groupNotifications(servers: ServerConnectionWithClient[], data: Entry[]) {
  return servers.flatMap(({ id, client, label, baseUrl }) => {
    // Each source already returns its activity in newest-first order.
    const entries = data.filter((item) => item.serverId === id);
    if (!entries.length) return [];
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
      const { group, access, inviter } = event.invite;
      const by = t('invites.by', { name: inviter.name || inviter.email });
      return {
        title: t('notifications.invitation'),
        details: [group.name, t(`files.access.${access}`), by].join(' · '),
        tone: 'info',
      };
    }
    case 'upload': {
      const source = t(event.source === 'phone' ? 'uploads.phone' : `nav.${event.source}`);
      const { title, tone, message, metrics } = getUploadOutcome(t, event);
      const details =
        event.canceled && metrics.length === 1 ? `${event.canceled} ${t('uploads.result.canceled')}` : message;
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
    case 'backup': {
      const details = [event.destination, `${Math.round(event.durationMs / 1000)} ${t('notifications.seconds')}`];
      if (event.count !== undefined) details.push(`${event.count} ${t('count.items', { count: event.count })}`);
      if (event.error) details.push(translateDescriptor(t, event.error));
      return {
        title: t(event.error ? 'notifications.backupFailed' : 'notifications.backupComplete'),
        details: details.join(' · '),
        tone: event.error ? 'error' : 'success',
      };
    }
  }
}
