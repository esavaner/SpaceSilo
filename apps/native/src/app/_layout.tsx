import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { useRouter, useSegments } from 'expo-router';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import 'react-native-reanimated';

import '@/i18n';
import { QueryProvider } from '@/providers/QueryProvider';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { FilesProvider } from '@/providers/FilesProvider';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ServerProvider, useServerContext } from '@/providers/ServerProvider';
import { LoadingState, ModalProvider, ThemeModeProvider, useThemeColors, type ThemeMode } from '@repo/shared/native';
import { toast, Toaster } from '@repo/shared/native/toast';
import { storage } from '@/utils/storage';
import { SETUP_COMPLETE_KEY, useBundledHome } from '@/lib/home';
import { useStartupPermissions } from '@/hooks/useStartupPermissions';
import { FileUploadProvider } from '@/providers/FileUploadProvider';
import { UploadCollisionHost, UploadStatusBanner } from '@/components/UploadOverlays';
import { DeviceMediaUploadProvider } from '@/providers/DeviceMediaUploadProvider';
import { DeviceMediaSyncProvider } from '@/providers/DeviceMediaSyncProvider';

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

const THEME_MODE_KEY = 'themeMode';
const savedThemeMode = storage.getSync(THEME_MODE_KEY);
const initialThemeMode: ThemeMode = savedThemeMode === 'light' || savedThemeMode === 'dark' ? savedThemeMode : 'system';

function BundledHomeGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const router = useRouter();
  const segments = useSegments();
  const home = useBundledHome();
  const { isLoading, allServers } = useServerContext();
  const route = `/${segments.join('/')}`;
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
        toast.success(t('auth.setupComplete'));
      }
    } catch {
      // Session storage is optional for setup feedback.
    }
  }, [destination, home, isLoading, t]);

  if (home === undefined || isLoading) {
    return <LoadingState label={t('loading')} style={{ marginVertical: 'auto', alignSelf: 'center', maxWidth: 520 }} />;
  }
  if (route === destination || !destination) return children;
  return null;
}

function AppLayout() {
  const colors = useThemeColors();
  const backgroundColor = colors.surface.default;

  return (
    <QueryProvider>
      <SafeAreaProvider>
        <SafeAreaView style={{ flex: 1, backgroundColor }}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <ServerProvider>
              <BundledHomeGate>
                <FilesProvider>
                  <FileUploadProvider>
                    <DeviceMediaUploadProvider>
                      <DeviceMediaSyncProvider>
                        <ModalProvider>
                          <Stack screenOptions={{ contentStyle: { backgroundColor } }}>
                            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                            <Stack.Screen name="setup" options={{ headerShown: false }} />
                            <Stack.Screen name="login" options={{ headerShown: false }} />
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
                          <UploadStatusBanner />
                          <UploadCollisionHost />
                          <Toaster />
                        </ModalProvider>
                      </DeviceMediaSyncProvider>
                    </DeviceMediaUploadProvider>
                  </FileUploadProvider>
                </FilesProvider>
              </BundledHomeGate>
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

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <ThemeModeProvider initialMode={initialThemeMode} onModeChange={(mode) => storage.set(THEME_MODE_KEY, mode)}>
      <AppLayout />
    </ThemeModeProvider>
  );
}
