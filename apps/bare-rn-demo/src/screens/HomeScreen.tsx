import { Button, StyleSheet, View } from 'react-native';
import type { ScreenProps } from '../navigation';

export function HomeScreen({ navigation }: ScreenProps<'Home'>) {
  return (
    <View style={styles.container}>
      <Button
        testID="go-to-posts"
        title="Show Posts"
        onPress={() => navigation.navigate('Posts')}
      />
      <Button
        testID="go-to-albums"
        title="Show Albums"
        onPress={() => navigation.navigate('Albums')}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
});
