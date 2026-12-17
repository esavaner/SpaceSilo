import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, EmptyState, Icon, LoadingState, Text, theme, useThemeColors } from '@repo/shared/native';
import { BaseLayout } from '@/components/base-layout';
import { ItemDetails, Row, Section, SecondaryText, WrappingRow } from '@/components/layout';
import { SettingsContent } from '@/components/settings-layout';
import { InviteActions } from '@/components/PendingGroupInvites';
import { ServerErrors } from '@/components/ServerErrors';
import { useGroupActions } from '@/hooks/useGroupActions';
import { useNotifications } from '@/hooks/useNotifications';
import type { ToastEntry } from '@/hooks/useToastHistory';
import { SwipeToRead } from '@/components/SwipeToRead';
import { useServerContext } from '@/providers/ServerProvider';
import { groupNotifications, notificationSummary } from '@/utils/notifications';

const List = styled.View`
  background-color: ${theme.colors.surface.default};
  border-radius: ${theme.radius[400]};
  padding: 0 ${theme.spacing[300]};
`;

const Entry = styled.View<{ $divider: boolean }>`
  flex-direction: row;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]} 0;
  border-top-width: ${({ $divider }) => ($divider ? theme.borderWeight[25] : '0px')};
  border-top-color: ${theme.colors.neutral.base};
`;

const icons = { invite: Icon.Users, scan: Icon.Image, backup: Icon.DatabaseBackup, upload: Icon.CloudUpload };
const toastIcons = {
  info: Icon.Info,
  success: Icon.CircleCheckBig,
  warning: Icon.TriangleExclamationPoint,
  error: Icon.OctagonExclamationPoint,
  loading: Icon.RefreshCw,
};

type ServerGroup = ReturnType<typeof groupNotifications>[number];
type DeviceGroup = { id: null; label: string; account?: string; entries: ToastEntry[] };

export default function NotificationsPage() {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const { filteredServers } = useServerContext();
  const { data, local, errors, isLoading, setRead } = useNotifications();
  const { invite } = useGroupActions();
  const groups: (ServerGroup | DeviceGroup)[] = groupNotifications(filteredServers, data);
  if (local.entries.length) {
    groups.push({ id: null, label: t('notifications.device'), entries: local.entries });
    groups.sort((a, b) => +new Date(b.entries[0].createdAt) - +new Date(a.entries[0].createdAt));
  }
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <BaseLayout title={t('nav.notifications')} refresh={{ page: 'notifications' }}>
      <SettingsContent>
        <ServerErrors
          disconnected="visible"
          errors={errors}
          fallback={
            !groups.length && !isLoading ? (
              <EmptyState title={t('notifications.empty')} description={t('notifications.emptyHelp')} />
            ) : null
          }
        />
        {isLoading && !groups.length && <LoadingState label={t('loading')} />}
        {groups.map(({ id: serverId, label, account, entries }) => {
          const mark = (read: boolean, id?: string) =>
            serverId === null ? local.setRead(read, id) : setRead(serverId, read, id);
          return (
            <Section key={serverId ?? 'device'}>
              <Row>
                <ItemDetails>
                  <Text.H3>{label}</Text.H3>
                  {account ? <SecondaryText>{account}</SecondaryText> : null}
                </ItemDetails>
                {entries.some((entry) => !entry.read) && (
                  <Button size="small" variant="tertiary" center onPress={() => mark(true)}>
                    {t('notifications.markAllRead')}
                  </Button>
                )}
              </Row>
              <List>
                {entries.map((item, index) => {
                  const { id, read, createdAt } = item;
                  const EventIcon = 'event' in item ? icons[item.event.kind] : toastIcons[item.tone];
                  const { title, details, tone } =
                    'event' in item
                      ? notificationSummary(t, item.event)
                      : { title: item.title, details: item.description, tone: item.tone };
                  const time = date.format(new Date(createdAt));
                  const color =
                    tone === 'error' || tone === 'warning'
                      ? colors[tone].default
                      : read
                        ? colors.text.secondary
                        : colors.primary.inverted;
                  return (
                    <SwipeToRead key={id} read={read} onRead={() => mark(true, id)}>
                      <Entry $divider={index > 0}>
                        <EventIcon size={20} color={color} aria-hidden />
                        <ItemDetails>
                          <Text.M weight={read ? 500 : 700}>{title}</Text.M>
                          {details ? <SecondaryText>{details}</SecondaryText> : null}
                          <WrappingRow style={{ justifyContent: 'space-between' }}>
                            <Text.Caption color={theme.colors.text.secondary}>
                              {'source' in item ? `${t(item.source)} · ${time}` : time}
                            </Text.Caption>
                            <Button size="small" variant="tertiary" onPress={() => mark(!read, id)}>
                              {t(read ? 'notifications.markUnread' : 'notifications.markRead')}
                            </Button>
                          </WrappingRow>
                          {'event' in item && item.event.kind === 'invite' && (
                            <InviteActions
                              id={item.event.invite.id}
                              serverId={item.serverId}
                              description={`${item.event.invite.group.name} · ${label}`}
                              response={invite}
                            />
                          )}
                        </ItemDetails>
                      </Entry>
                    </SwipeToRead>
                  );
                })}
              </List>
            </Section>
          );
        })}
      </SettingsContent>
    </BaseLayout>
  );
}
