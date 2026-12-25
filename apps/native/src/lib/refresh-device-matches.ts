import type { TFunction } from 'i18next';
import { publishDeviceMediaStatuses } from './device-media-refresh';
import { invalidateDeviceMediaMatches } from './device-media-store';
import { toast } from './toast';

export function refreshDeviceMatches(
  t: TFunction,
  serverId: string,
  accountId: string | undefined,
  ids: string[] | 'trash'
) {
  if (!accountId) return;
  void invalidateDeviceMediaMatches(serverId, accountId, ids)
    .then((changed) => publishDeviceMediaStatuses({ serverId, accountId }, changed))
    .catch(() => toast.error('phoneCheckFailed', t('phone.checkFailed')));
}
