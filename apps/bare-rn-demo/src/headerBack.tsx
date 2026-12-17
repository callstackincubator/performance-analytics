import type { NativeStackNavigationOptions } from '@react-navigation/native-stack';
import { Pressable, StyleSheet, Text } from 'react-native';

/** Explicit back control with a testID, so tests can tap 'back' reliably on both platforms. */
export const screenOptions = ({
  navigation,
  route,
}: {
  route: { name: string };
  navigation: { canGoBack(): boolean; goBack(): void };
}): NativeStackNavigationOptions => ({
  headerLeft: () =>
    navigation.canGoBack() ? (
      <Pressable
        testID={`back-${route.name}`}
        accessibilityRole="button"
        accessibilityLabel="Back"
        onPress={() => navigation.goBack()}
        hitSlop={12}
      >
        <Text style={styles.back}>‹ Back</Text>
      </Pressable>
    ) : undefined,
});

const styles = StyleSheet.create({
  back: { fontSize: 17, color: '#007AFF' },
});
