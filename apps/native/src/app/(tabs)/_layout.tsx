import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigation, NavigationToggleContext } from '@/components/navigation';
import {
  BackHandler,
  Platform,
  TVFocusGuideView,
  useTVEventHandler,
  useWindowDimensions,
  View,
  type ViewInstance,
} from 'react-native';
import { Redirect, Tabs, useIsFocused, usePathname, useRouter } from 'expo-router';
import { SideDrawer, theme } from '@repo/shared/native';
import { useServerContext } from '@/providers/ServerProvider';
import { isTvRoute, routeHref, routes } from '@/constants/routes';
import { webDrawerNavigation } from '@/utils/drawer-navigation';

export const unstable_settings = { anchor: routes.gallery };

// Expo Router 58 renders only explicitly declared tabs, including routes reached outside the drawer.
const tabScreens = [...Object.values(routes), 'index', 'group/[groupId]', 'connections/[serverId]'].map((name) => (
  <Tabs.Screen key={name} name={name} />
));

function WebTabScreen({
  children,
  contentRef,
  drawerRef,
  open,
}: {
  children: ReactNode;
  contentRef: RefObject<ViewInstance | null>;
  drawerRef: RefObject<ViewInstance | null>;
  open: boolean;
}) {
  const focused = useIsFocused();
  // The router keeps visited tabs mounted. aria-hidden alone still allows Tab into them.
  return (
    <View
      style={{ flex: 1 }}
      ref={focused ? contentRef : undefined}
      {...(focused ? webDrawerNavigation('content', open, drawerRef) : { inert: true })}
    >
      {children}
    </View>
  );
}

function RegularTabLayout() {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const wide = width > theme.breakpointNumbers.md;
  const [wideOpen, setWideOpen] = useState(true);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const open = wide ? wideOpen : narrowOpen;
  const drawerRef = useRef<ViewInstance>(null);
  const contentRef = useRef<ViewInstance>(null);

  const closeNarrowDrawer = useCallback(() => setNarrowOpen(false), []);
  // The overlay covers its trigger. A queued press should only open it.
  const toggle = () => (wide ? setWideOpen(!wideOpen) : setNarrowOpen(true));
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
      <NavigationToggleContext.Provider value={{ open, toggle }}>{tabs}</NavigationToggleContext.Provider>
    </SideDrawer>
  );
}

function TvTabLayout() {
  const { t } = useTranslation();
  const pathname = usePathname();
  const router = useRouter();
  const { allServers, servers } = useServerContext();
  const [navigationOpen, setNavigationOpen] = useState(true);
  const galleryHref = routeHref(routes.gallery);
  const connectionsHref = routeHref(routes.connections);
  const needsConnection = allServers.length > 0 && servers.length === 0 && !pathname.startsWith(connectionsHref);
  const destination =
    allServers.length === 0
      ? '/login'
      : needsConnection
        ? connectionsHref
        : !isTvRoute(pathname)
          ? galleryHref
          : undefined;
  const closeNavigation = useCallback(() => setNavigationOpen(false), []);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (navigationOpen) {
        closeNavigation();
        return true;
      }
      if (router.canGoBack()) {
        router.back();
        return true;
      }
      if (pathname !== galleryHref && servers.length > 0) {
        router.replace(galleryHref);
        return true;
      }
      return false;
    });

    return () => subscription.remove();
  }, [closeNavigation, galleryHref, navigationOpen, pathname, router, servers.length]);

  useTVEventHandler((event) => {
    if (navigationOpen && event.eventType === 'right' && Number(event.eventKeyAction) !== 1) {
      closeNavigation();
    }
  });

  if (destination) return <Redirect href={destination} />;

  return (
    <SideDrawer
      accessibilityLabel={t('nav.title')}
      open={navigationOpen}
      mode="overlay"
      width={320}
      onClose={closeNavigation}
      panel={
        <TVFocusGuideView autoFocus style={{ flex: 1 }}>
          <Navigation tv onClose={closeNavigation} />
        </TVFocusGuideView>
      }
    >
      <NavigationToggleContext.Provider
        value={{ open: navigationOpen, toggle: () => setNavigationOpen(!navigationOpen) }}
      >
        <Tabs backBehavior="initialRoute" screenOptions={{ headerShown: false }} tabBar={() => null}>
          {tabScreens}
        </Tabs>
      </NavigationToggleContext.Provider>
    </SideDrawer>
  );
}

export default function TabLayout() {
  return Platform.isTV ? <TvTabLayout /> : <RegularTabLayout />;
}
