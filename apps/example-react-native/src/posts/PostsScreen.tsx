import {
  MeasurementView,
  type FirstDrawnFinishedEvent,
} from 'margelo-analytics-sdk';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { fetchPosts } from './client';
import type { Post } from './types';

export function PostsScreen() {
  const openedAt = useRef(performance.now()).current;
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchPosts()
      .then(setPosts)
      .catch((e) => setError(String(e)));
  }, []);

  if (error) {
    return (
      <View style={styles.center}>
        <Text>Failed to load: {error}</Text>
      </View>
    );
  }

  if (!posts) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      {/* Only mounted once the data is in, so its draw is the screen's real end mark (LCP recipe). */}
      <MeasurementView
        onFirstDrawnFinished={({ uptimeMs }: FirstDrawnFinishedEvent) =>
          performance.measure('posts.lcp', { start: openedAt, end: uptimeMs })
        }
      />
      <FlatList
        data={posts}
        keyExtractor={(post) => String(post.id)}
        contentContainerStyle={styles.list}
        ListHeaderComponent={<Text>Loaded {posts.length} posts</Text>}
        renderItem={({ item }) => (
          <View testID={`post-${item.id}`} style={styles.item}>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.body}>{item.body}</Text>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 12 },
  item: { padding: 12, borderRadius: 8, backgroundColor: '#f2f2f2', gap: 4 },
  title: { fontSize: 16, fontWeight: '700' },
  body: { fontSize: 14, color: '#444' },
});
