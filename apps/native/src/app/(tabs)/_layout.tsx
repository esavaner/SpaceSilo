import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigation, NavigationToggleContext } from '@/components/navigation';
import { BackHandler, Platform, TVFocusGuideView, useTVEventHandler, useWindowDimensions } from 'react-native';
import { Redirect, Tabs, usePathname, useRouter } from 'expo-router';
import { SideDrawer, theme } from '@repo/shared/native';
import { useServerContext } from '@/providers/ServerProvider';
import { isTvRoute, routeHref, routes } from '@/constants/routes';

function RegularTabLayout() {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const wide = width > theme.breakpointNumbers.md;
  const [wideOpen, setWideOpen] = useState(true);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const open = wide ? wideOpen : narrowOpen;
  const setOpen = wide ? setWideOpen : setNarrowOpen;

  const closeNarrowDrawer = useCallback(() => setNarrowOpen(false), []);

  return (
    <SideDrawer
      accessibilityLabel={t('navigation.title')}
      open={open}
      mode={wide ? 'push' : 'overlay'}
      onClose={closeNarrowDrawer}
      panel={<Navigation onClose={wide ? undefined : closeNarrowDrawer} />}
    >
      <NavigationToggleContext.Provider value={{ open, toggle: () => setOpen(!open) }}>
        <Tabs
          initialRouteName={routes.gallery}
          backBehavior="firstRoute"
          screenOptions={{ headerShown: false }}
          tabBar={() => null}
        />
      </NavigationToggleContext.Provider>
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
    if (navigationOpen && event.eventType === 'right' && event.eventKeyAction !== 1) {
      closeNavigation();
    }
  });

  if (destination) return <Redirect href={destination} />;

  return (
    <SideDrawer
      accessibilityLabel={t('navigation.title')}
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
        <Tabs
          initialRouteName={routes.gallery}
          backBehavior="firstRoute"
          screenOptions={{ headerShown: false }}
          tabBar={() => null}
        />
      </NavigationToggleContext.Provider>
    </SideDrawer>
  );
}

export default function TabLayout() {
  return Platform.isTV ? <TvTabLayout /> : <RegularTabLayout />;
}
