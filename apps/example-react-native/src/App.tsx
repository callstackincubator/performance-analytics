import {
  NavigationContainer,
  createNavigationContainerRef,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { useCallback, useEffect, useState } from 'react';
import { Button, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PostsScreen } from './posts/PostsScreen';
import { screenOptions } from './posts/headerBack';
import {
  PerformanceAnalytics,
  reactNavigationIntegration,
  MeasurementView,
  type DebugStoredPayloadFiles,
  type FirstDrawnFinishedEvent,
} from 'margelo-analytics-sdk';

type RootStackParamList = {
  Home: undefined;
  SessionDetails: {
    sessionId: string;
    sampleCount: number;
  };
  Settings: undefined;
  Posts: undefined;
  FlushHistory: {
    totalFlushes: number;
  };
  StoredFilesDebug: undefined;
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
type StoredFilesDebugScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'StoredFilesDebug'
>;

function formatPayloadFilesForDisplay(data: DebugStoredPayloadFiles): string {
  type DisplayFile = {
    fileName: string;
    content: unknown;
    firstSampleTimestamp: number | null;
  };

  const getFirstSampleTimestamp = (content: unknown): number | null => {
    if (typeof content !== 'object' || content === null) {
      return null;
    }

    const maybeSamples = (content as { samples?: unknown }).samples;
    if (!Array.isArray(maybeSamples) || maybeSamples.length === 0) {
      return null;
    }

    const firstSample = maybeSamples[0];
    if (typeof firstSample !== 'object' || firstSample === null) {
      return null;
    }

    const maybeTimestamp = (firstSample as { timestamp?: unknown }).timestamp;
    return typeof maybeTimestamp === 'number' ? maybeTimestamp : null;
  };

  const toDisplayFile = (file: {
    fileName: string;
    content: string;
  }): DisplayFile => {
    try {
      const parsedContent = JSON.parse(file.content);
      return {
        fileName: file.fileName,
        content: parsedContent,
        firstSampleTimestamp: getFirstSampleTimestamp(parsedContent),
      };
    } catch {
      return {
        fileName: file.fileName,
        content: file.content,
        firstSampleTimestamp: null,
      };
    }
  };

  const sortDisplayFiles = (
    files: Array<{ fileName: string; content: string }>
  ) => {
    return files
      .map(toDisplayFile)
      .sort((left, right) => {
        if (
          left.firstSampleTimestamp !== null &&
          right.firstSampleTimestamp !== null
        ) {
          return right.firstSampleTimestamp - left.firstSampleTimestamp;
        }
        if (left.firstSampleTimestamp !== null) {
          return -1;
        }
        if (right.firstSampleTimestamp !== null) {
          return 1;
        }
        return left.fileName.localeCompare(right.fileName);
      })
      .map(({ firstSampleTimestamp: _ignored, ...file }) => file);
  };

  return JSON.stringify(
    {
      current: sortDisplayFiles(data.current),
      pending: sortDisplayFiles(data.pending),
    },
    null,
    2
  );
}

let recordedHomeLCP = false;

function recordHomeLCP({ uptimeMs }: FirstDrawnFinishedEvent) {
  if (recordedHomeLCP) return;
  const appStartType = PerformanceAnalytics.getAppStartType();
  if (appStartType === undefined) return;
  performance.measure('home.lcp', {
    start: 'app.launchStart',
    end: uptimeMs,
  });
  recordedHomeLCP = true;
}

function HomeScreen({ navigation }: HomeScreenProps) {
  const [flushCount, setFlushCount] = useState(0);
  const [screenTransitions, setScreenTransitions] = useState(0);

  const nextSessionIndex = flushCount + screenTransitions + 1;
  const sessionId = `session-${nextSessionIndex}`;

  return (
    <View
      style={styles.container}
      onLayout={() => {
        console.log('[HannoDebug] onLayout root!');
      }}
    >
      <Text style={styles.title}>Margelo Analytics SDK</Text>
      <MeasurementView onFirstDrawnFinished={recordHomeLCP} />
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
      <Button
        testID="go-to-posts"
        title="Go To Posts"
        onPress={() => navigation.navigate('Posts')}
      />
      <Button
        title="Test performance.mark()"
        onPress={() => {
          const markName = `test-mark-${Date.now()}`;
          performance.mark(markName);
          console.log(`Created performance.mark: ${markName}`);
        }}
      />
      <Button
        title="Test performance.measure()"
        onPress={() => {
          const startMark = `measure-start-${Date.now()}`;
          const endMark = `measure-end-${Date.now()}`;
          performance.mark(startMark);
          performance.mark(endMark);
          const measureName = `test-measure-${Date.now()}`;
          performance.measure(measureName, startMark, endMark);
          console.log(`Created performance.measure: ${measureName}`);
        }}
      />
      <Button
        title="Open Stored Files Debug"
        testID="btn-nav-open-stored-files-debug"
        onPress={() => navigation.navigate('StoredFilesDebug')}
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

function StoredFilesDebugScreen({ navigation }: StoredFilesDebugScreenProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formattedFiles, setFormattedFiles] = useState(
    formatPayloadFilesForDisplay({
      current: [],
      pending: [],
    })
  );

  const loadFiles = useCallback(() => {
    setIsLoading(true);
    setError(null);
    PerformanceAnalytics.readStoredPayloadFilesForDebug()
      .then((payloadFiles) => {
        setFormattedFiles(formatPayloadFilesForDisplay(payloadFiles));
      })
      .catch((loadError: unknown) => {
        const message =
          loadError instanceof Error
            ? loadError.message
            : 'Unknown error while reading stored files.';
        setError(message);
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, []);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  return (
    <View style={styles.debugContainer}>
      <Text style={styles.title}>Stored Files Debug</Text>
      <View style={styles.debugButtons}>
        <Button
          title={isLoading ? 'Reloading...' : 'Reload'}
          onPress={loadFiles}
        />
        <Button title="Go Home" onPress={() => navigation.popToTop()} />
      </View>
      {error ? <Text style={styles.errorText}>Error: {error}</Text> : null}
      <ScrollView
        style={styles.debugScrollView}
        contentContainerStyle={styles.debugScrollContent}
        nestedScrollEnabled
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          contentContainerStyle={styles.debugHorizontalScrollContent}
          nestedScrollEnabled
        >
          <Text style={styles.debugCode}>{formattedFiles}</Text>
        </ScrollView>
      </ScrollView>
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
      <Stack.Navigator initialRouteName="Home" screenOptions={screenOptions} screenListeners={navigationIntegration.screenListeners}>
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="SessionDetails" component={SessionDetailsScreen} />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen name="Posts" component={PostsScreen} />
        <Stack.Screen name="FlushHistory" component={FlushHistoryScreen} />
        <Stack.Screen
          name="StoredFilesDebug"
          component={StoredFilesDebugScreen}
        />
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
  debugContainer: {
    flex: 1,
    padding: 16,
    gap: 12,
  },
  debugButtons: {
    gap: 8,
  },
  debugScrollView: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    backgroundColor: '#f7f7f7',
  },
  debugScrollContent: {
    padding: 12,
  },
  debugHorizontalScrollContent: {
    alignItems: 'flex-start',
  },
  debugCode: {
    fontSize: 12,
    fontFamily: 'monospace',
  },
  errorText: {
    color: '#b00020',
  },
});
