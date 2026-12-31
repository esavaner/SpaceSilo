import { isTV } from '@/tv';
import { router, usePathname } from 'expo-router';
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import styled from 'styled-components/native';
import {
  SideDrawer,
  TVFocusGroup,
  preferredTVFocus,
  Badge,
  BrandMark,
  Icon,
  IconButton,
  Switch,
  Text,
  focusOutline,
  theme,
  useThemeColors,
} from '@repo/shared/native';
import {
  activeRoute,
  managementRoutes,
  primaryRoutes,
  routeHref,
  routeIcons,
  tvRoutes,
  type AppRoute,
} from '@/constants/routes';
import { useServerContext } from '@/providers/ServerProvider';
import { sortServers } from '@/utils/common';
import { useTranslation } from 'react-i18next';
import { createContext, useState, type ReactNode } from 'react';
import { ConnectionStatus, getConnectionStatus } from '@/api/_client';
import { toast } from '@/lib/toast';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { syncDeadlineReached } from '@/utils/device-media-sync-state';
import { useNotifications } from '@/hooks/useNotifications';
import { Row } from './layout';

export const NavigationToggleContext = createContext<{ open: boolean; toggle: () => void } | null>(null);

export function useNavigationSize() {
  const { width, height } = useWindowDimensions();
  const wide = width > theme.breakpointNumbers.md;
  const landscape = height < 450 && width >= 600;
  return { wide, landscape, barHeight: wide || isTV() ? 0 : landscape ? 48 : 68 };
}

const DrawerHead = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: 0 ${theme.spacing[400]};
  min-height: 64px;
`;

const SectionLabel = styled(Text.Label)`
  margin: ${theme.spacing[400]} ${theme.spacing[600]} ${theme.spacing[200]};
  color: ${theme.colors.text.secondary};
`;

const MenuItem = styled.Pressable<{ $active: boolean; $focused?: boolean }>`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  min-height: ${theme.spacing[1200]};
  border-radius: ${theme.radius[300]};
  cursor: pointer;
  margin: 0 ${theme.spacing[300]} ${theme.spacing[100]};
  padding: 0 ${theme.spacing[300]};
  background-color: ${({ $active }) => ($active ? theme.colors.primary.default : 'transparent')};
  ${({ $active }) =>
    !isTV() &&
    `
    &:hover {
      background-color: ${$active ? theme.colors.primary.hover : theme.colors.tertiary.hover};
    }
  `}
  ${focusOutline()}
  ${({ $focused }) => $focused && Platform.isTV && `box-shadow: 0 0 0 2px ${theme.colors.neutral.active};`}
`;

const BottomBar = styled.View`
  flex-direction: row;
  align-items: stretch;
  background-color: ${theme.colors.surface.default};
  padding: ${theme.spacing[100]};
`;

const BarItem = styled.Pressable<{ $landscape: boolean }>`
  flex: 1;
  min-width: 0;
  justify-content: center;
  align-items: center;
  flex-direction: ${({ $landscape }) => ($landscape ? 'row' : 'column')};
  gap: ${theme.spacing[50]};
  cursor: pointer;
  border-radius: ${theme.radius[200]};
  &:hover,
  &:active {
    background-color: ${theme.colors.tertiary.hover};
  }
  ${focusOutline()}
`;

const BarIcon = styled.View<{ $active: boolean }>`
  align-items: center;
  justify-content: center;
  width: ${theme.spacing[1200]};
  height: 30px;
  overflow: hidden;
  border-radius: ${theme.radius[400]};
  background-color: ${({ $active }) => ($active ? theme.colors.primary.default : 'transparent')};
`;

const UnreadDot = styled.View<{ $active: boolean }>`
  position: absolute;
  top: ${theme.spacing[100]};
  right: ${theme.spacing[150]};
  width: ${theme.spacing[200]};
  height: ${theme.spacing[200]};
  border-radius: ${theme.radius.full};
  background-color: ${({ $active }) => ($active ? theme.colors.text.light : theme.colors.primary.default)};
`;

const ServerItem = styled.View`
  flex-direction: row;
  align-items: center;
  margin: 0 ${theme.spacing[300]} ${theme.spacing[100]};
  gap: ${theme.spacing[300]};
`;

const ServerTarget = styled(MenuItem)`
  flex: 1;
  min-width: 0;
  margin: 0;
  gap: ${theme.spacing[200]};
`;

function NavigationBadge({ active, children }: { active: boolean; children: string | number }) {
  const colors = useThemeColors();
  return (
    <Badge
      style={{ marginLeft: 'auto', alignSelf: 'center' }}
      backgroundColor={active ? colors.activeBadge.background : undefined}
      textColor={active ? colors.activeBadge.text : undefined}
    >
      {children}
    </Badge>
  );
}

function SyncBadge({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const { profile, runtime } = useDeviceMediaSync();
  if (!profile.enabled) return null;
  const quiet = runtime.status === 'idle' || runtime.status === 'complete';
  if (quiet && !syncDeadlineReached(profile)) return null;
  const status = quiet ? 'delayed' : runtime.status;
  return <NavigationBadge active={active}>{t(`sync.nav.${status}`)}</NavigationBadge>;
}

type RailState = { expanded: boolean; onFocusChange: (focused: boolean) => void };
type DrawerMenuProps = {
  onClose?: () => void;
  unread?: number;
  rail?: RailState;
};
type NavigationRouteProps = DrawerMenuProps & { route: AppRoute; active: boolean };

function NavigationRoute({ route, active, onClose, unread, rail }: NavigationRouteProps) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const [focused, setFocused] = useState(false);
  const RouteIcon = routeIcons[route];
  const color = active ? colors.text.light : colors.text.default;
  const label = t(`nav.${route}`);
  return (
    <MenuItem
      onPress={() => {
        router.navigate(routeHref(route));
        onClose?.();
      }}
      onFocus={() => {
        setFocused(true);
        rail?.onFocusChange(true);
      }}
      onBlur={() => {
        setFocused(false);
        rail?.onFocusChange(false);
      }}
      $focused={focused}
      {...(rail && preferredTVFocus(active))}
      $active={active}
      accessibilityRole="button"
      accessibilityLabel={unread ? `${label}, ${unread} ${t('notifications.unread')}` : label}
      accessibilityState={{ selected: active }}
      aria-selected={active}
      focusable
    >
      <RouteIcon color={color} size={20} aria-hidden />
      {(!rail || rail.expanded) && (
        <Text numberOfLines={1} weight={active || focused ? 700 : 500} color={color}>
          {label}
        </Text>
      )}
      {unread ? <NavigationBadge active={active}>{unread}</NavigationBadge> : null}
      {route === 'sync' && <SyncBadge active={active} />}
    </MenuItem>
  );
}

export function TvNavigation({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const expanded = focused || hovered;
  return (
    <SideDrawer
      mode="rail"
      collapsedWidth={70}
      open={expanded}
      panel={
        <View
          style={{ flex: 1 }}
          role="navigation"
          accessibilityLabel={t('nav.title')}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => {
            setHovered(false);
            // A pointer click leaves DOM focus on the route even after the pointer has left.
            if (Platform.OS === 'web' && !document.activeElement?.matches(':focus-visible')) setFocused(false);
          }}
        >
          <DrawerMenu
            rail={{
              expanded,
              onFocusChange: (next) => {
                setFocused(next);
                if (!next) setHovered(false);
              },
            }}
          />
        </View>
      }
    >
      {children}
    </SideDrawer>
  );
}

export function BottomNavigation({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  const { unread } = useNotifications();
  const colors = useThemeColors();
  const active = activeRoute(usePathname());
  const { landscape, barHeight } = useNavigationSize();

  return (
    <BottomBar style={{ height: barHeight }} accessibilityLabel={t('nav.title')} role="navigation">
      {[...primaryRoutes, 'more' as const].map((route) => {
        const more = route === 'more';
        const selected = more ? !!active && !primaryRoutes.includes(active) : active === route;
        const RouteIcon = more ? Icon.Ellipsis : routeIcons[route];
        const label = t(`nav.${route}`);
        return (
          <BarItem
            key={route}
            $landscape={landscape}
            accessibilityRole="button"
            accessibilityLabel={more && unread ? `${label}, ${unread} ${t('notifications.unread')}` : label}
            accessibilityState={{ selected, expanded: more ? open : undefined }}
            aria-selected={selected}
            aria-expanded={more ? open : undefined}
            onPress={more ? onOpen : () => router.navigate(routeHref(route))}
          >
            <BarIcon $active={selected}>
              <RouteIcon color={selected ? colors.text.light : colors.text.secondary} size={21} aria-hidden />
              {more && unread > 0 && <UnreadDot $active={selected} />}
            </BarIcon>
            <Text.Caption
              weight={selected ? 700 : 500}
              color={selected ? colors.primary.inverted : colors.text.secondary}
              numberOfLines={1}
            >
              {label}
            </Text.Caption>
          </BarItem>
        );
      })}
    </BottomBar>
  );
}

export function Navigation({ onClose }: { onClose?: () => void }) {
  const { unread } = useNotifications();
  return <DrawerMenu unread={unread} onClose={onClose} />;
}

function DrawerMenu({ unread, onClose, rail }: DrawerMenuProps) {
  const { t } = useTranslation();
  const { servers } = useServerContext();
  const pathname = usePathname();
  const active = activeRoute(pathname);
  const activeServerId = active === 'connections' ? pathname.split('/')[2] : undefined;
  const renderRoute = (route: AppRoute) => (
    <NavigationRoute
      key={route}
      route={route}
      active={active === route && !activeServerId}
      rail={rail}
      onClose={onClose}
      unread={route === 'notifications' ? unread : undefined}
    />
  );

  return (
    <>
      <DrawerHead>
        {onClose ? (
          <>
            <Text.L weight={700} role="heading">
              {t('nav.more')}
            </Text.L>
            <IconButton
              icon={Icon.X}
              iconSize={20}
              center
              size="large"
              accessibilityLabel={t('close')}
              onPress={onClose}
            />
          </>
        ) : (
          <Row style={rail && { marginLeft: 4 }}>
            <BrandMark size={28} />
            {(!rail || rail.expanded) && (
              <Text.L numberOfLines={1} weight={700}>
                {t('nav.app')}
              </Text.L>
            )}
          </Row>
        )}
      </DrawerHead>
      {rail ? (
        <TVFocusGroup style={{ flex: 1, paddingTop: 16 }}>
          {tvRoutes.filter((route) => route !== 'gallery' || servers.length).map(renderRoute)}
        </TVFocusGroup>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 16 }}>
          {!onClose && (
            <>
              <SectionLabel>{t('nav.library')}</SectionLabel>
              {primaryRoutes.map(renderRoute)}
            </>
          )}
          <SectionLabel>{t('nav.manage')}</SectionLabel>
          {managementRoutes(Platform.OS !== 'web').map(renderRoute)}
          <SectionLabel>{t('nav.servers')}</SectionLabel>
          {renderRoute('connections')}
          <ServerRoutes activeServerId={activeServerId} onClose={onClose} />
        </ScrollView>
      )}
    </>
  );
}

function ServerRoutes({ activeServerId, onClose }: { activeServerId?: string; onClose?: () => void }) {
  const { t } = useTranslation();
  const { allServers, defaultServer, setServerVisible } = useServerContext();
  const colors = useThemeColors();
  return sortServers(allServers, defaultServer?.id).map((server) => {
    const selected = server.id === activeServerId;
    const isDefault = defaultServer?.id === server.id;
    const status = getConnectionStatus(server.client.status, server.client.serverDisabled);
    const statusColor = status === ConnectionStatus.SIGNED_OUT ? colors.text.warning : colors.error.default;
    const label = isDefault ? t('nav.defaultServer', { server: server.label }) : server.label;
    const StatusIcon = {
      [ConnectionStatus.ONLINE]: null,
      [ConnectionStatus.OFFLINE]: Icon.Unplug,
      [ConnectionStatus.DISABLED]: Icon.Ban,
      [ConnectionStatus.SIGNED_OUT]: Icon.LogIn,
    }[status];
    return (
      <ServerItem key={server.id}>
        <ServerTarget
          $active={selected}
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${t(`connections.status.${status}`)}`}
          accessibilityState={{ selected }}
          aria-selected={selected}
          onPress={() => {
            router.push({ pathname: '/connections/[serverId]', params: { serverId: server.id } });
            onClose?.();
          }}
        >
          <Text
            style={{ flexShrink: 1 }}
            numberOfLines={1}
            weight={selected ? 700 : 500}
            color={selected ? colors.text.light : colors.text.default}
          >
            {server.label}
          </Text>
          {isDefault && (
            <Icon.Star size={15} color={selected ? colors.text.light : colors.primary.inverted} aria-hidden />
          )}
          {StatusIcon && (
            <StatusIcon
              style={{ marginLeft: 'auto' }}
              size={20}
              color={selected ? colors.text.light : statusColor}
              aria-hidden
            />
          )}
        </ServerTarget>
        {status === ConnectionStatus.ONLINE && (
          <Switch
            label={t('nav.showServer', { server: server.label })}
            hideLabel
            hitSlop={8}
            checked={!server.hidden}
            onValueChange={(visible) => {
              void setServerVisible(server.id, visible).catch(() =>
                toast.error('visibilitySaveFailed', t('nav.saveFailed'))
              );
            }}
          />
        )}
      </ServerItem>
    );
  });
}
