import type { NativeStackNavigationOptions } from '@react-navigation/native-stack';
import { Pressable, Text } from 'react-native';

/**
 * Explicit back control for every screen but the first. A real testID makes `screen.getByTestId('back').tap()` reliable on iOS,
 * the iPhone and Android, where the edge swipe behind `app.back()` is not (it sometimes changes nothing on a physical phone).
 */
export const screenOptions = ({ navigation }: { navigation: { canGoBack(): boolean; goBack(): void } }): NativeStackNavigationOptions => ({
  headerLeft: () =>
    navigation.canGoBack() ? (
      <Pressable testID="back" accessibilityRole="button" accessibilityLabel="Back" onPress={() => navigation.goBack()} hitSlop={12}>
        <Text style={{ fontSize: 17, color: '#007AFF' }}>‹ Back</Text>
      </Pressable>
    ) : undefined,
});
