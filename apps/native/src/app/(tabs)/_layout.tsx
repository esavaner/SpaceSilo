import { activeTVRouteButton, isTV, useNativeBack } from '@/tv';
import { AppleTVViewerHost } from '@/tv/apple';
import { memo, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BottomNavigation,
  Navigation,
  NavigationToggleContext,
  TvNavigation,
  useNavigationSize,
} from '@/components/navigation';
import { Platform, TVFocusGuideView, View, type ViewInstance } from 'react-native';
import { Redirect, router, Tabs, useIsFocused, usePathname } from 'expo-router';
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

type DrawerFocus = {
  contentRef?: RefObject<ViewInstance | null>;
  drawerRef?: RefObject<ViewInstance | null>;
  open?: boolean;
};

function WebTabScreen({ children, contentRef, drawerRef, open }: DrawerFocus & { children: ReactNode }) {
  const focused = useIsFocused();
  const starting = useStartupLoader(false);
  const tvRef = useRef<ViewInstance>(null);
  useEffect(() => {
    const screen = tvRef.current as unknown as HTMLElement | null;
    if (!starting && focused && screen && !screen.contains(document.activeElement)) {
      (screen.querySelector<HTMLElement>('[data-tv-preferred]') ?? activeTVRouteButton())?.focus();
    }
  }, [focused, starting]);
  // The router keeps visited tabs mounted. aria-hidden alone still allows Tab into them.
  return (
    <View
      style={{ flex: 1 }}
      ref={focused ? (contentRef ?? tvRef) : undefined}
      {...(focused && isTV() && { dataSet: { tvContent: 'true' } })}
      {...(!focused
        ? { inert: true, 'aria-hidden': true }
        : drawerRef && webDrawerNavigation('content', !!open, drawerRef))}
    >
      {children}
    </View>
  );
}

const AppTabs = memo(function AppTabs(drawer: DrawerFocus) {
  return (
    <Tabs
      backBehavior="initialRoute"
      screenOptions={{ headerShown: false }}
      tabBar={() => null}
      screenLayout={
        Platform.OS === 'web'
          ? ({ children }) => <WebTabScreen {...drawer}>{children}</WebTabScreen>
          : isTV()
            ? ({ children }) => (
                <TVFocusGuideView autoFocus style={{ flex: 1 }}>
                  {children}
                </TVFocusGuideView>
              )
            : undefined
      }
    >
      {tabScreens}
    </Tabs>
  );
});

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
  return (
    <SideDrawer
      accessibilityLabel={t('nav.title')}
      open={open}
      mode={wide ? 'push' : 'overlay'}
      side={wide ? 'left' : 'right'}
      width={wide ? undefined : 320}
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
        <AppTabs contentRef={contentRef} drawerRef={drawerRef} open={webPushOpen} />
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
  const root = servers.length ? galleryHref : connectionsHref;
  useNativeBack(Platform.OS === 'ios' && pathname !== root, () => router.replace(root));
  const needsConnection = !servers.length && pathname !== connectionsHref && pathname !== routeHref('settings');
  const destination =
    allServers.length === 0
      ? '/login'
      : needsConnection || pathname.startsWith(`${connectionsHref}/`)
        ? connectionsHref
        : !isTvRoute(pathname)
          ? galleryHref
          : undefined;

  if (destination) return <Redirect href={destination} />;

  const tabs = (
    <TvNavigation>
      <AppTabs />
    </TvNavigation>
  );
  return Platform.OS === 'ios' ? <AppleTVViewerHost>{tabs}</AppleTVViewerHost> : tabs;
}

export default function TabLayout() {
  return isTV() ? <TvTabLayout /> : <RegularTabLayout />;
}
