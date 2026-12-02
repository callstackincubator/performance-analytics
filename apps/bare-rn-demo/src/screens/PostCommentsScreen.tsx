import { Text, View } from 'react-native';
import { fetchPostComments } from '../data/client';
import type { ScreenProps } from '../navigation';
import { ListScreen, itemStyles } from './ListScreen';
import { useFetch } from './useFetch';

export function PostCommentsScreen({ route }: ScreenProps<'PostComments'>) {
  const { postId } = route.params;
  const { data, error } = useFetch(() => fetchPostComments(postId));
  return (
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
  );
}
