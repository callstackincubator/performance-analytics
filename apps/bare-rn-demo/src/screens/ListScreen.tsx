import type { ReactElement } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  View,
} from 'react-native';

type Props<T extends { id: number }> = {
  data: T[] | null;
  error: string | null;
  label: string;
  renderItem: (item: T) => ReactElement;
};

export function ListScreen<T extends { id: number }>({
  data,
  error,
  label,
  renderItem,
}: Props<T>) {
  if (error) {
    return (
      <View style={styles.center}>
        <Text>Failed to load: {error}</Text>
      </View>
    );
  }
  if (!data) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }
  return (
    <FlatList
      data={data}
      keyExtractor={item => String(item.id)}
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        <Text>
          Loaded {data.length} {label}
        </Text>
      }
      renderItem={({ item }) => renderItem(item)}
    />
  );
}

export const itemStyles = StyleSheet.create({
  item: { padding: 12, borderRadius: 8, backgroundColor: '#f2f2f2', gap: 4 },
  title: { fontSize: 16, fontWeight: '700' },
  body: { fontSize: 14, color: '#444' },
});

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 12 },
});
