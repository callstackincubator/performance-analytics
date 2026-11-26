import { useMemo } from 'react';
import { useRouter } from 'expo-router';
import { Button, StyleSheet } from 'react-native';
import {
  PerformanceAnalytics,
  type ExpoRouterLogger,
  type ExpoRouterSanitizeContext,
  wrapExpoRouter,
} from 'margelo-analytics-sdk';

import { Text, View } from '@/components/Themed';

function sanitizePrefetchDetail(
  context: ExpoRouterSanitizeContext
): Record<string, unknown> {
  return {
    sanitized_route_name: context.routeName,
    prefetch_duration_ms: Math.round(context.durationMs * 100) / 100,
  };
}

const expoRouterLogger: ExpoRouterLogger = (message, context) => {
  console.log(`[margelo.expoRouter] ${message}`, context ?? {});
};

export default function TabOneScreen() {
  const rawRouter = useRouter();
  const router = useMemo(
    () =>
      wrapExpoRouter(rawRouter, {
        sanitizeDetail: sanitizePrefetchDetail,
        logger: expoRouterLogger,
      }),
    [rawRouter]
  );

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Margelo Analytics SDK</Text>
      <Text style={styles.subtitle}>Expo Router integration demo</Text>
      <Button
        title="Prefetch /modal"
        onPress={() => {
          void router.prefetch?.('/modal');
        }}
      />
      <Button title="Open Modal" onPress={() => router.push('/modal')} />
      <Button testID="go-to-posts" title="Go To Posts" onPress={() => router.push('/posts')} />
      <Button title="Open Tab Two" onPress={() => router.push('/two')} />
      <Button
        title="Flush Now"
        onPress={() => {
          PerformanceAnalytics.flushNow();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    gap: 10,
  },
  title: {
    fontSize: 20,
    fontWeight: '600',
  },
  subtitle: {
    fontSize: 14,
  },
});
