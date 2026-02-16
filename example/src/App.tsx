import { useEffect, useMemo, useState } from 'react';
import { Button, StyleSheet, Text, View } from 'react-native';
import { PerformanceAnalytics } from 'margelo-analytics-sdk';

export default function App() {
  const [flushCount, setFlushCount] = useState(0);
  const sampleIntervalMs = useMemo(() => 10_000, []);

  useEffect(() => {
    PerformanceAnalytics.init({
      apiToken: 'demo-token',
      sampleIntervalMs,
      enableBackgroundSampling: false,
    });
  }, [sampleIntervalMs]);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Margelo Analytics SDK</Text>
      <Text style={styles.body}>Initialized with {sampleIntervalMs}ms sampling.</Text>
      <Button
        title="Flush Now"
        onPress={() => {
          PerformanceAnalytics.flushNow();
          setFlushCount((value) => value + 1);
        }}
      />
      <Text style={styles.body}>flushNow() calls: {flushCount}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    gap: 12,
  },
  title: {
    fontSize: 20,
    fontWeight: '600',
  },
  body: {
    fontSize: 14,
  },
});
