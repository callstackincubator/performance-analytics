import FontAwesome from '@expo/vector-icons/FontAwesome';
import {
  DarkTheme,
  DefaultTheme,
  ThemeProvider,
} from '@react-navigation/native';
import { useFonts } from 'expo-font';
import {
  Stack,
  useNavigationContainerRef,
  useRootNavigationState,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import 'react-native-reanimated';
import {
  PerformanceAnalytics,
  reactNavigationIntegration,
  type ReactNavigationLogger,
} from 'margelo-analytics-sdk';

import { useColorScheme } from '@/components/useColorScheme';

const globalWithAnalyticsInit = globalThis as {
  __margeloExpoExampleInitialized?: boolean;
};

const reactNavigationLogger: ReactNavigationLogger = (message, context) => {
  console.log(`[margelo.reactNavigation] ${message}`, context ?? {});
};

const navigationIntegration = reactNavigationIntegration({
  logger: reactNavigationLogger,
});

if (!globalWithAnalyticsInit.__margeloExpoExampleInitialized) {
  PerformanceAnalytics.init({
    host: process.env.EXPO_PUBLIC_PERFKIT_HOST!,
    apiKey: process.env.EXPO_PUBLIC_PERFKIT_API_KEY!,
    enableBackgroundSampling: false,
  });
  globalWithAnalyticsInit.__margeloExpoExampleInitialized = true;
}

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  // Ensure that reloading on `/modal` keeps a back button present.
  anchor: '(tabs)',
};

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
    ...FontAwesome.font,
  });
  const navigationRef = useNavigationContainerRef();
  const rootNavigationState = useRootNavigationState();

  // Expo Router uses Error Boundaries to catch errors in the navigation tree.
  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  useEffect(() => {
    if (!rootNavigationState?.key || navigationRef.current == null) {
      return;
    }

    navigationIntegration.registerNavigationContainer(navigationRef.current);
  }, [navigationRef, rootNavigationState?.key]);

  if (!loaded) {
    return null;
  }

  return <RootLayoutNav />;
}

function RootLayoutNav() {
  const colorScheme = useColorScheme();

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="modal" options={{ presentation: 'modal' }} />
      </Stack>
    </ThemeProvider>
  );
}
