import { MeasurementView, type FirstDrawnFinishedEvent } from 'margelo-analytics-sdk';
import { useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { fetchPostComments } from '../data/client';
import type { ScreenProps } from '../navigation';
import { ListScreen, itemStyles } from './ListScreen';
import { useFetch } from './useFetch';

export function PostCommentsScreen({ route }: ScreenProps<'PostComments'>) {
  const { postId } = route.params;
  const openedAt = useRef(performance.now()).current;
  const { data, error } = useFetch(() => fetchPostComments(postId));

  // Display marks for perf.display in performance/comments.perf.ts: each MeasurementView reports its first draw.
  const drawn =
    (name: string) =>
    ({ uptimeMs }: FirstDrawnFinishedEvent) =>
      performance.measure(name, { start: openedAt, end: uptimeMs });

  return (
    <View style={styles.flex}>
      {/* mounted with the screen and kept across states: ends 'comments.fcp' at the screen's first frame (the spinner) */}
      <MeasurementView onFirstDrawnFinished={drawn('comments.fcp')} />
      {/* mounted only once the comments are in: its first draw ends 'comments.lcp' */}
      {data ? <MeasurementView onFirstDrawnFinished={drawn('comments.lcp')} /> : null}
      <ListScreen
        data={data}
        error={error}
        label="comments"
        renderItem={comment => (
          <View testID={`comment-${comment.id}`} style={itemStyles.item}>
            <Text style={itemStyles.title}>{comment.name}</Text>
            <Text style={itemStyles.body}>{comment.email}</Text>
            <Text style={itemStyles.body}>{comment.body}</Text>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
