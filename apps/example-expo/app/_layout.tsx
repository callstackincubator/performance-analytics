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
} from '@callstack/react-native-performance-analytics';

import { navigationIntegration } from '@/integrations/navigation';
import { useColorScheme } from '@/components/useColorScheme';

const globalWithAnalyticsInit = globalThis as {
  __margeloExpoExampleInitialized?: boolean;
};

if (!globalWithAnalyticsInit.__margeloExpoExampleInitialized) {
  PerformanceAnalytics.init({
    host: process.env.EXPO_PUBLIC_PERFORMANCE_ANALYTICS_HOST!,
    apiKey: process.env.EXPO_PUBLIC_PERFORMANCE_ANALYTICS_API_KEY!,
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
      <Stack screenListeners={navigationIntegration.screenListeners}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="modal" options={{ presentation: 'modal' }} />
      </Stack>
    </ThemeProvider>
  );
}
