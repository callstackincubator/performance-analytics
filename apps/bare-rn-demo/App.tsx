import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { RootStackParamList } from './src/navigation';
import { screenOptions } from './src/headerBack';
import { AlbumsScreen } from './src/screens/AlbumsScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { PostCommentsScreen } from './src/screens/PostCommentsScreen';
import { PostsScreen } from './src/screens/PostsScreen';

const Stack = createNativeStackNavigator<RootStackParamList>();

function App() {
  return (
    <NavigationContainer>
      <Stack.Navigator initialRouteName="Home" screenOptions={screenOptions}>
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="Posts" component={PostsScreen} />
        <Stack.Screen name="Albums" component={AlbumsScreen} />
        <Stack.Screen
          name="PostComments"
          component={PostCommentsScreen}
          options={{ title: 'Comments' }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

export default App;
