import {
  NavigationContainer,
  createNavigationContainerRef,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { useState } from 'react';
import { Button, StyleSheet, Text, View } from 'react-native';
import {
  PerformanceAnalytics,
  reactNavigationIntegration,
} from 'margelo-analytics-sdk';

type RootStackParamList = {
  Home: undefined;
  SessionDetails: {
    sessionId: string;
    sampleCount: number;
  };
  Settings: undefined;
  FlushHistory: {
    totalFlushes: number;
  };
};

const Stack = createNativeStackNavigator<RootStackParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();
const navigationIntegration = reactNavigationIntegration();

type HomeScreenProps = NativeStackScreenProps<RootStackParamList, 'Home'>;
type SessionDetailsScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'SessionDetails'
>;
type SettingsScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'Settings'
>;
type FlushHistoryScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'FlushHistory'
>;

function HomeScreen({ navigation }: HomeScreenProps) {
  const [flushCount, setFlushCount] = useState(0);
  const [screenTransitions, setScreenTransitions] = useState(0);

  const nextSessionIndex = flushCount + screenTransitions + 1;
  const sessionId = `session-${nextSessionIndex}`;

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Margelo Analytics SDK</Text>
      <Text style={styles.body}>Navigation Playground</Text>
      <Button
        title="Flush Now"
        onPress={() => {
          PerformanceAnalytics.flushNow();
          setFlushCount((value) => value + 1);
        }}
      />
      <Button
        title="Go to Session Details"
        onPress={() => {
          setScreenTransitions((value) => value + 1);
          navigation.push('SessionDetails', {
            sessionId,
            sampleCount: flushCount * 4 + 10,
          });
        }}
      />
      <Button
        title="Open Settings"
        onPress={() => {
          setScreenTransitions((value) => value + 1);
          navigation.navigate('Settings');
        }}
      />
      <Button
        title="View Flush History"
        onPress={() =>
          navigation.navigate('FlushHistory', { totalFlushes: flushCount })
        }
      />
      <Text style={styles.body}>flushNow() calls: {flushCount}</Text>
      <Text style={styles.body}>screen transitions: {screenTransitions}</Text>
    </View>
  );
}

function SessionDetailsScreen({
  navigation,
  route,
}: SessionDetailsScreenProps) {
  const { sessionId, sampleCount } = route.params;

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Session Details</Text>
      <Text style={styles.body}>sessionId: {sessionId}</Text>
      <Text style={styles.body}>sampleCount: {sampleCount}</Text>
      <Button
        title="Open Settings"
        onPress={() => navigation.navigate('Settings')}
      />
      <Button
        title="Push Another Session"
        onPress={() => {
          navigation.push('SessionDetails', {
            sessionId: `${sessionId}-next`,
            sampleCount: sampleCount + 8,
          });
        }}
      />
      <Button title="Go Home" onPress={() => navigation.popToTop()} />
    </View>
  );
}

function SettingsScreen({ navigation }: SettingsScreenProps) {
  const [backgroundSamplingEnabled, setBackgroundSamplingEnabled] =
    useState(false);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Settings</Text>
      <Text style={styles.body}>
        background sampling:{' '}
        {backgroundSamplingEnabled ? 'enabled' : 'disabled'}
      </Text>
      <Button
        title="Toggle Background Sampling"
        onPress={() => setBackgroundSamplingEnabled((value) => !value)}
      />
      <Button title="Back" onPress={() => navigation.goBack()} />
      <Button title="Go Home" onPress={() => navigation.popToTop()} />
    </View>
  );
}

function FlushHistoryScreen({ navigation, route }: FlushHistoryScreenProps) {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Flush History</Text>
      <Text style={styles.body}>
        Total flushes this run: {route.params.totalFlushes}
      </Text>
      <Button title="Go Home" onPress={() => navigation.popToTop()} />
    </View>
  );
}

export default function App() {
  return (
    <NavigationContainer
      ref={navigationRef}
      onReady={() =>
        navigationIntegration.registerNavigationContainer(navigationRef)
      }
    >
      <Stack.Navigator initialRouteName="Home">
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="SessionDetails" component={SessionDetailsScreen} />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen name="FlushHistory" component={FlushHistoryScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    gap: 10,
  },
  title: {
    fontSize: 20,
    fontWeight: '600',
  },
  body: {
    fontSize: 14,
  },
});
