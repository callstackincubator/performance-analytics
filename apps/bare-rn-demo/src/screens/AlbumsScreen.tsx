import { Text, View } from 'react-native';
import { fetchAlbums } from '../data/client';
import { ListScreen, itemStyles } from './ListScreen';
import { useFetch } from './useFetch';

export function AlbumsScreen() {
  const { data, error } = useFetch(fetchAlbums);
  return (
    <ListScreen
      data={data}
      error={error}
      label="albums"
      renderItem={album => (
        <View testID={`album-${album.id}`} style={itemStyles.item}>
          <Text style={itemStyles.title}>{album.title}</Text>
        </View>
      )}
    />
  );
}
