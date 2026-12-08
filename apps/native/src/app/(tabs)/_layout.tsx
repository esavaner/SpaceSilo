import { useCallback, useEffect, useState } from 'react';
import { Navigation, NavigationToggleContext } from '@/components/navigation';
import { BackHandler, Platform, TVFocusGuideView, useWindowDimensions } from 'react-native';
import { Redirect, Tabs, usePathname, useRouter } from 'expo-router';
import { SideDrawer, theme } from '@repo/shared/native';
import styled from 'styled-components/native';
import { useServerContext } from '@/providers/ServerProvider';
import { isTvRoute, routeHref, routes } from '@/constants/routes';

const TvFrame = styled.View`
  flex: 1;
  flex-direction: row;
  background-color: ${theme.colors.surface.default};
`;

const TvRail = styled.View`
  width: 272px;
  flex-shrink: 0;
  border-right-width: ${theme.borderWeight[25]};
  border-right-color: ${theme.colors.border.default};
  background-color: ${theme.colors.surface.weak};
`;

function RegularTabLayout() {
  const { width } = useWindowDimensions();
  const wide = width > theme.breakpointNumbers.md;
  const [wideOpen, setWideOpen] = useState(true);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const open = wide ? wideOpen : narrowOpen;
  const setOpen = wide ? setWideOpen : setNarrowOpen;

  const closeNarrowDrawer = useCallback(() => setNarrowOpen(false), []);

  return (
    <SideDrawer
      open={open}
      mode={wide ? 'push' : 'overlay'}
      onClose={closeNarrowDrawer}
      panel={<Navigation onClose={wide ? undefined : closeNarrowDrawer} />}
    >
      <NavigationToggleContext.Provider value={{ open, toggle: () => setOpen(!open) }}>
        <Tabs backBehavior="firstRoute" screenOptions={{ headerShown: false }} tabBar={() => null} />
      </NavigationToggleContext.Provider>
    </SideDrawer>
  );
}

function TvTabLayout() {
  const pathname = usePathname();
  const router = useRouter();
  const { servers } = useServerContext();
  const galleryHref = routeHref(routes.gallery);
  const connectionsHref = routeHref(routes.connections);
  const needsConnection = servers.length === 0 && !pathname.startsWith(connectionsHref);
  const destination = needsConnection ? connectionsHref : !isTvRoute(pathname) ? galleryHref : undefined;

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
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
  }, [galleryHref, pathname, router, servers.length]);

  if (destination) return <Redirect href={destination} />;

  return (
    <TvFrame>
      <TvRail>
        <TVFocusGuideView style={{ flex: 1 }}>
          <Navigation tv />
        </TVFocusGuideView>
      </TvRail>
      <TVFocusGuideView autoFocus style={{ flex: 1 }}>
        <Tabs
          initialRouteName={routes.gallery}
          backBehavior="firstRoute"
          screenOptions={{ headerShown: false }}
          tabBar={() => null}
        />
      </TVFocusGuideView>
    </TvFrame>
  );
}

export default function TabLayout() {
  return Platform.isTV ? <TvTabLayout /> : <RegularTabLayout />;
}
