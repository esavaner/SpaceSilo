import { installTVNavigation, isTV } from '@/tv';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { useFonts } from 'expo-font';
import { Stack, usePathname, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { Fragment, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, StatusBar } from 'react-native';
import 'react-native-reanimated';

import '@/i18n';
import { QueryProvider } from '@/providers/QueryProvider';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ServerProvider, useServerContext } from '@/providers/ServerProvider';
import { StartupProvider, useStartupLoader } from '@/providers/StartupProvider';
import {
  Loader,
  ModalProvider,
  useModal,
  ModalSurface,
  ThemeModeProvider,
  useThemeMode,
  type ThemeMode,
} from '@repo/shared/native';
import { ActivityToaster } from '@/components/ActivityToaster';
import { toast } from '@/lib/toast';
import { storage } from '@/utils/storage';
import { SETUP_COMPLETE_KEY, useBundledHome } from '@/lib/home';
import { useNavigationSize } from '@/components/navigation';
import { useStartupPermissions } from '@/hooks/useStartupPermissions';
import { NotificationsProvider } from '@/hooks/useNotifications';
import { FileUploadProvider } from '@/providers/FileUploadProvider';
import { TransferProvider } from '@/providers/TransferProvider';
import { UploadCollisionHost, UploadStatusBanner } from '@/components/UploadOverlays';
import { DeviceMediaUploadProvider } from '@/providers/DeviceMediaUploadProvider';
import { DeviceMediaSyncProvider } from '@/providers/DeviceMediaSyncProvider';

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

const THEME_MODE_KEY = 'themeMode';
const savedThemeMode = storage.getSync(THEME_MODE_KEY);
const initialThemeMode: ThemeMode = savedThemeMode === 'light' || savedThemeMode === 'dark' ? savedThemeMode : 'system';

function WebTVNavigation() {
  const { t } = useTranslation();
  const router = useRouter();
  const route = usePathname();
  const { servers } = useServerContext();
  const { openModal } = useModal();
  const onBack = useEffectEvent((exit?: () => void) => {
    if (servers.length && (route === '/settings' || route === '/connections')) {
      router.replace('/gallery');
      return true;
    }
    if (!exit) return false;
    openModal(<ConfirmModal title={t('nav.exitTitle')} confirmLabel={t('nav.exit')} onConfirm={exit} />);
    return true;
  });
  useEffect(() => installTVNavigation(onBack), []);
  return null;
}

function BundledHomeGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const router = useRouter();
  const route = usePathname();
  const home = useBundledHome();
  const { isLoading, allServers } = useServerContext();

  let destination: '/setup' | '/login' | undefined;

  if (home?.state === 'unconfigured' && !isLoading) {
    destination = '/setup';
  } else if (allServers.length === 0 && !isLoading) {
    destination = '/login';
  }

  useEffect(() => {
    if (destination && route !== destination) router.replace(destination);
  }, [destination, route, router]);

  useEffect(() => {
    if (home?.state !== 'configured' || isLoading || destination) return;
    try {
      if (window.sessionStorage.getItem(SETUP_COMPLETE_KEY)) {
        window.sessionStorage.removeItem(SETUP_COMPLETE_KEY);
        toast.success('setupComplete', t('auth.setupComplete'));
      }
    } catch {
      // Session storage is optional for setup feedback.
    }
  }, [destination, home, isLoading, t]);

  // Saved connections are published before reconnect. Only authenticated clients
  // enter the server lists, so the phone can enumerate Camera Roll immediately.
  const phoneSession = Platform.OS !== 'web' && !Platform.isTV && allServers.length > 0;
  const ready = home !== undefined && (!isLoading || phoneSession) && (!destination || route === destination);
  // The index redirects to Gallery, which signals when its first results are ready.
  const starting = useStartupLoader(ready && route !== '/' && route !== '/gallery');
  if (ready) return children;
  return starting ? null : <Loader fullPage title={t('nav.app')} accessibilityLabel={t('loading')} />;
}

function AppOverlays() {
  const { barHeight } = useNavigationSize();
  const inset = useSegments()[0] === '(tabs)' ? barHeight : 0;
  const offset = inset ? inset + 12 : undefined;
  return (
    <>
      <UploadStatusBanner inset={inset} />
      <UploadCollisionHost />
      <ActivityToaster offset={offset} />
    </>
  );
}

function AppLayout() {
  const { colors, scheme } = useThemeMode();
  const backgroundColor = colors.surface.default;
  const Activity = isTV() ? Fragment : NotificationsProvider;
  const guest = usePathname() === '/share' && Platform.OS === 'web';
  useStartupLoader(guest);

  // A guest opens the bundled site without starting account sessions or background sync.
  if (guest)
    return (
      <SafeAreaProvider>
        <GestureHandlerRootView style={{ flex: 1 }}>
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor } }} />
        </GestureHandlerRootView>
      </SafeAreaProvider>
    );

  return (
    <QueryProvider>
      <SafeAreaProvider>
        <StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} />
        <SafeAreaView style={{ flex: 1, backgroundColor }}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <ServerProvider>
              <Activity>
                <BundledHomeGate>
                  <FileUploadProvider>
                    <DeviceMediaUploadProvider>
                      <DeviceMediaSyncProvider>
                        <TransferProvider>
                          <ModalProvider>
                            {Platform.OS === 'web' && isTV() && <WebTVNavigation />}
                            <Stack screenOptions={{ contentStyle: { backgroundColor } }}>
                              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                              <Stack.Screen name="setup" options={{ headerShown: false }} />
                              <Stack.Screen name="login" options={{ headerShown: false }} />
                              <Stack.Screen name="share" options={{ headerShown: false }} />
                              <Stack.Screen
                                name="view/index"
                                options={{
                                  headerTintColor: colors.text.default,
                                  headerStyle: { backgroundColor },
                                  navigationBarHidden: true,
                                }}
                              />
                              <Stack.Screen name="+not-found" options={{ headerShown: false }} />
                            </Stack>
                            <AppOverlays />
                          </ModalProvider>
                        </TransferProvider>
                      </DeviceMediaSyncProvider>
                    </DeviceMediaUploadProvider>
                  </FileUploadProvider>
                </BundledHomeGate>
              </Activity>
            </ServerProvider>
          </GestureHandlerRootView>
        </SafeAreaView>
      </SafeAreaProvider>
    </QueryProvider>
  );
}

export default function RootLayout() {
  const permissionsReady = useStartupPermissions();
  const [fontsLoaded] = useFonts({
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    InterVariable: require('../assets/fonts/Inter-Variable.ttf'),
  });
  const loaded = fontsLoaded && permissionsReady;
  const [webMounted, setWebMounted] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web') setWebMounted(true);
  }, []);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  // Expo registers fonts during export. The saved theme and loader's modal portal
  // need the browser, so mount them after the exported shell has hydrated.
  if (Platform.OS === 'web' ? !webMounted : !loaded) {
    return null;
  }

  return (
    <ThemeModeProvider initialMode={initialThemeMode} onModeChange={(mode) => storage.set(THEME_MODE_KEY, mode)}>
      <StartupProvider>
        <ModalSurface>{loaded && <AppLayout />}</ModalSurface>
      </StartupProvider>
    </ThemeModeProvider>
  );
}
