import { router, usePathname } from 'expo-router';
import { Platform, ScrollView } from 'react-native';
import styled from 'styled-components/native';
import { Icon, Switch, Text, outlineOffset, theme, useThemeColors } from '@repo/shared/native';
import { routeHref, routeIcons, routeLabels, routes, visibleRoutes, type AppRoute } from '@/constants/routes';
import { useServerContext } from '@/providers/ServerProvider';
import { serverIcons } from '@/constants/server-icons';
import { useTranslation } from 'react-i18next';
import { createContext, useState } from 'react';
import { ClientStatus, ConnectionStatus, getConnectionStatus } from '@/api/_client';
import { ItemBadge } from '@/components/ServerBadge';
import { toast } from '@repo/shared/native/toast';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';

export const NavigationToggleContext = createContext<{ open: boolean; toggle: () => void } | null>(null);

const AppTitle = styled(Text)`
  align-self: center;
  margin: ${theme.spacing[600]} 0;
`;

const MenuItem = styled.Pressable<{ $active?: boolean; $focused?: boolean; $tv?: boolean }>`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  margin: 0 ${theme.spacing[200]} ${theme.spacing[200]};
  padding: ${({ $tv }) => ($tv ? theme.spacing[400] : theme.spacing[200])};
  border-width: ${theme.borderWeight[50]};
  border-color: ${({ $focused }) => ($focused ? theme.colors.border.primary.default : 'transparent')};
  border-radius: ${theme.radius[150]};
  background-color: ${({ $active, $focused }) => ($focused || $active ? theme.colors.surface.medium : 'transparent')};

  &:hover {
    background-color: ${theme.colors.tertiary.hover};
  }
  &:focus-visible {
    outline: 2px solid ${theme.colors.border.input.active};
    ${outlineOffset('2px')}
  }
`;

const MenuLabel = styled(Text)`
  margin-bottom: ${theme.spacing[50]};
`;

const ConnectionsMenuItem = styled(MenuItem)`
  margin-top: ${({ $tv }) => ($tv ? '0px' : theme.spacing[600])};
`;

const ServerItem = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  margin: 0 ${theme.spacing[200]} ${theme.spacing[200]};
  padding: ${theme.spacing[200]};
  border-radius: ${theme.radius[150]};
`;

const ServerTarget = styled.Pressable`
  flex: 1;
  min-width: 0;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  border-radius: ${theme.radius[150]};
  cursor: pointer;

  &:hover {
    opacity: 0.8;
  }
`;

const ServerLabel = styled.View`
  flex: 1;
  min-width: 0;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
`;

const NavigationRoute = ({
  route,
  pathname,
  tv,
  onClose,
}: {
  route: AppRoute;
  pathname: string;
  tv: boolean;
  onClose?: () => void;
}) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const sync = useDeviceMediaSync();
  const [focused, setFocused] = useState(false);
  const RouteIcon = routeIcons[route];
  const href = routeHref(route);
  const active = pathname === href || (route === routes.connections && pathname.startsWith(`${href}/`));
  const Item = route === routes.connections ? ConnectionsMenuItem : MenuItem;
  const syncStatus =
    sync.profile.enabled &&
    sync.profile.nextRunAt !== null &&
    sync.profile.nextRunAt <= Date.now() &&
    sync.runtime.status === 'complete'
      ? 'delayed'
      : sync.runtime.status;

  return (
    <Item
      onPress={() => {
        if (route === routes.sync) router.navigate(href as Parameters<typeof router.navigate>[0]);
        else router.navigate(routeHref(route));
        onClose?.();
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      $active={active}
      $focused={focused}
      $tv={tv}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      focusable
      hasTVPreferredFocus={tv && active}
    >
      <RouteIcon color={active || focused ? colors.text.brand : colors.text.secondary} size={tv ? 22 : 18} />
      <MenuLabel>{t(routeLabels[route])}</MenuLabel>
      {route === routes.sync && syncStatus !== 'complete' ? (
        <ItemBadge
          accent={syncStatus === 'running' || syncStatus === 'waiting'}
          label={t(`deviceMedia.sync.navigation.${syncStatus}`)}
        />
      ) : null}
    </Item>
  );
};

export const Navigation = ({ onClose, tv = false }: { onClose?: () => void; tv?: boolean }) => {
  const { t } = useTranslation();
  const { allServers, defaultServer, setServerVisible } = useServerContext();
  const colors = useThemeColors();
  const pathname = usePathname();
  const [closeFocused, setCloseFocused] = useState(false);

  return (
    <>
      <AppTitle>{t('navigation.app')}</AppTitle>
      {onClose && (
        <MenuItem
          onPress={onClose}
          onFocus={() => setCloseFocused(true)}
          onBlur={() => setCloseFocused(false)}
          $focused={closeFocused}
          $tv={tv}
          accessibilityRole="button"
          focusable
        >
          <Icon.X color={colors.text.secondary} size={18} aria-hidden />
          <MenuLabel>{t('common.actions.close')}</MenuLabel>
        </MenuItem>
      )}
      <ScrollView>
        {visibleRoutes(tv, Platform.OS !== 'web').map((route) => (
          <NavigationRoute key={route} route={route} pathname={pathname} tv={tv} onClose={onClose} />
        ))}
        {!tv &&
          allServers.map((server) => {
            const loggedIn = server.client.status === ClientStatus.LOGGED_IN;
            const isDefault = defaultServer?.id === server.id;
            const status = getConnectionStatus(server.client.status, server.client.serverDisabled);

            return (
              <ServerItem key={server.id}>
                <ServerTarget
                  accessibilityRole="button"
                  accessibilityLabel={
                    isDefault ? t('navigation.defaultServerNamed', { server: server.label }) : server.label
                  }
                  onPress={() => {
                    router.push({ pathname: '/connections/[serverId]', params: { serverId: server.id } });
                    onClose?.();
                  }}
                >
                  {serverIcons[server.type]}
                  <ServerLabel>
                    <MenuLabel style={{ flexShrink: 1 }} numberOfLines={1}>
                      {server.label}
                    </MenuLabel>
                    {isDefault ? <Icon.Star size={15} color={colors.text.brand} aria-hidden /> : null}
                  </ServerLabel>
                </ServerTarget>
                {loggedIn ? (
                  <>
                    {status === ConnectionStatus.DISABLED ? (
                      <ItemBadge label={t(`connections.status.${status}`)} />
                    ) : null}
                    <Switch
                      hideLabel
                      label={t('navigation.serverVisibility', { server: server.label })}
                      checked={!server.hidden}
                      onValueChange={(visible) => {
                        void setServerVisible(server.id, visible).catch(() =>
                          toast.error(t('navigation.serverVisibilitySaveFailed'))
                        );
                      }}
                    />
                  </>
                ) : (
                  <ItemBadge label={t(`connections.status.${status}`)} />
                )}
              </ServerItem>
            );
          })}
      </ScrollView>
    </>
  );
};
