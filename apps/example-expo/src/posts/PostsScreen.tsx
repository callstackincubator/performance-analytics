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

  // Each MeasurementView reports its first draw: the one mounted with the screen ends 'posts.fcp' (whatever the first frame shows), the one mounted with the data ends 'posts.lcp'.
  const drawn =
    (name: string) =>
    ({ uptimeMs }: FirstDrawnFinishedEvent) =>
      performance.measure(name, { start: openedAt, end: uptimeMs });

  // mounted with the screen and kept across states, so it reports the screen's first frame even when the data arrives before that frame
  const fcp = <MeasurementView onFirstDrawnFinished={drawn('posts.fcp')} />;

  if (!posts) {
    return (
      <View style={styles.flex}>
        {fcp}
        <View style={styles.center}>
          <ActivityIndicator />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      {fcp}
      {/* Only mounted once the data is in, so its draw is the screen's real end mark (LCP recipe). */}
      <MeasurementView onFirstDrawnFinished={drawn('posts.lcp')} />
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
