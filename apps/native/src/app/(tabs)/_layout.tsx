import { isTV } from '@/tv';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { BottomNavigation, Navigation, NavigationToggleContext, useNavigationSize } from '@/components/navigation';
import { Platform, View, type ViewInstance } from 'react-native';
import { Redirect, Tabs, useIsFocused, usePathname } from 'expo-router';
import { SideDrawer } from '@repo/shared/native';
import { useServerContext } from '@/providers/ServerProvider';
import { useStartupLoader } from '@/providers/StartupProvider';
import { isTvRoute, routeHref, routes } from '@/constants/routes';
import { webDrawerNavigation } from '@/utils/drawer-navigation';

export const unstable_settings = { anchor: 'gallery' };

// Expo Router 58 renders only explicitly declared tabs, including routes reached outside the drawer.
const tabScreens = [...routes, 'index', 'shelf/[shelfId]', 'connections/[serverId]'].map((name) => (
  <Tabs.Screen key={name} name={name} />
));

function WebTabScreen({
  children,
  contentRef,
  drawerRef,
  open,
}: {
  children: ReactNode;
  contentRef?: RefObject<ViewInstance | null>;
  drawerRef?: RefObject<ViewInstance | null>;
  open?: boolean;
}) {
  const focused = useIsFocused();
  const starting = useStartupLoader(false);
  const tvRef = useRef<ViewInstance>(null);
  useEffect(() => {
    const screen = tvRef.current as unknown as HTMLElement | null;
    if (!starting && focused && screen && !screen.contains(document.activeElement)) {
      const preferred = screen.querySelector<HTMLElement>('[data-tv-preferred]');
      (preferred ?? screen.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    }
  }, [focused, starting]);
  // The router keeps visited tabs mounted. aria-hidden alone still allows Tab into them.
  return (
    <View
      style={{ flex: 1 }}
      ref={focused ? (contentRef ?? tvRef) : undefined}
      {...(!focused
        ? { inert: true, 'aria-hidden': true }
        : drawerRef && webDrawerNavigation('content', !!open, drawerRef))}
    >
      {children}
    </View>
  );
}

function RegularTabLayout() {
  const { t } = useTranslation();
  const { wide } = useNavigationSize();
  const [wideOpen, setWideOpen] = useState(true);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const open = wide ? wideOpen : narrowOpen;
  const drawerRef = useRef<ViewInstance>(null);
  const contentRef = useRef<ViewInstance>(null);

  const closeNarrowDrawer = useCallback(() => setNarrowOpen(false), []);
  useEffect(() => {
    if (wide) closeNarrowDrawer();
  }, [wide, closeNarrowDrawer]);
  // Only the web push drawer changes keyboard navigation inside the tabs.
  const webPushOpen = Platform.OS === 'web' && wide && open;
  const tabs = useMemo(
    () => (
      <Tabs
        backBehavior="initialRoute"
        screenOptions={{ headerShown: false }}
        screenLayout={
          Platform.OS === 'web'
            ? ({ children }) => (
                <WebTabScreen contentRef={contentRef} drawerRef={drawerRef} open={webPushOpen}>
                  {children}
                </WebTabScreen>
              )
            : undefined
        }
        tabBar={() => null}
      >
        {tabScreens}
      </Tabs>
    ),
    [webPushOpen]
  );

  return (
    <SideDrawer
      accessibilityLabel={t('nav.title')}
      open={open}
      mode={wide ? 'push' : 'overlay'}
      side={wide ? 'left' : 'right'}
      width={wide ? 260 : 320}
      onClose={closeNarrowDrawer}
      panel={
        <View
          style={{ flex: 1 }}
          ref={drawerRef}
          {...webDrawerNavigation('drawer', open, contentRef, wide ? undefined : closeNarrowDrawer)}
        >
          <Navigation onClose={wide ? undefined : closeNarrowDrawer} />
        </View>
      }
    >
      <NavigationToggleContext.Provider value={wide ? { open, toggle: () => setWideOpen(!wideOpen) } : null}>
        {tabs}
      </NavigationToggleContext.Provider>
      {!wide && <BottomNavigation open={open} onOpen={() => setNarrowOpen(true)} />}
    </SideDrawer>
  );
}

function TvTabLayout() {
  const pathname = usePathname();
  const { allServers, servers } = useServerContext();
  const galleryHref = routeHref('gallery');
  const connectionsHref = routeHref('connections');
  const needsConnection = allServers.length > 0 && servers.length === 0 && !pathname.startsWith(connectionsHref);
  const destination =
    allServers.length === 0
      ? '/login'
      : needsConnection
        ? connectionsHref
        : !isTvRoute(pathname)
          ? galleryHref
          : undefined;

  if (destination) return <Redirect href={destination} />;

  return (
    <Tabs
      backBehavior="initialRoute"
      screenOptions={{ headerShown: false }}
      tabBar={() => null}
      screenLayout={Platform.OS === 'web' ? ({ children }) => <WebTabScreen>{children}</WebTabScreen> : undefined}
    >
      {tabScreens}
    </Tabs>
  );
}

export default function TabLayout() {
  return isTV() ? <TvTabLayout /> : <RegularTabLayout />;
}
