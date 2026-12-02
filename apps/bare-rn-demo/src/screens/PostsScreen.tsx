import { Pressable, Text } from 'react-native';
import { fetchPosts } from '../data/client';
import type { ScreenProps } from '../navigation';
import { ListScreen, itemStyles } from './ListScreen';
import { useFetch } from './useFetch';

export function PostsScreen({ navigation }: ScreenProps<'Posts'>) {
  const { data, error } = useFetch(fetchPosts);
  return (
    <ListScreen
      data={data}
      error={error}
      label="posts"
      renderItem={post => (
        <Pressable
          testID={`post-${post.id}`}
          style={itemStyles.item}
          onPress={() =>
            navigation.navigate('PostComments', { postId: post.id })
          }
        >
          <Text style={itemStyles.title}>{post.title}</Text>
          <Text style={itemStyles.body}>{post.body}</Text>
        </Pressable>
      )}
    />
  );
}
