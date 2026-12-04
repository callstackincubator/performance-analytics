import { runChecksumBenchmark } from './runChecksumBenchmark';
import { useMemo, useRef, useState } from 'react';
import { PerformanceAnalytics } from '@callstack/nitro-performance-analytics';
import {
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  useColorScheme,
  useSafeAreaInsets,
  type TextInputRef,
} from 'nitro-ui-renderer';

export function App() {
  const scheme = useColorScheme();
  const dark = scheme === 'dark';
  const textColor = dark ? '#FFFFFF' : '#171717';
  const inputStyle = {
    background: dark ? '#28282B' : '#F0F0F3',
    cornerRadius: 6,
  };
  const insets = useSafeAreaInsets();
  const hostInput = useRef<TextInputRef>(null);
  const keyInput = useRef<TextInputRef>(null);
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState('');

  const benchmarkGesture = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      const result = runChecksumBenchmark();
      const report = JSON.stringify(result);
      setStatus(report);
    };
    return [tap];
  }, []);

  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (recording) {
        PerformanceAnalytics.flushNow();
        setStatus('Flush requested. The active session stays on this device.');
        return;
      }

      const host = hostInput.current?.text ?? '';
      const apiKey = keyInput.current?.text ?? '';
      try {
        PerformanceAnalytics.init({ host: host, apiKey: apiKey, autoInjectFCP: false });
        setRecording(true);
        setStatus('Recording this session.');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus(message);
      }
    };
    return [tap];
  }, [recording]);

  return (
    <View
      style={{ background: dark ? '#161618' : '#FFFFFF' }}
      layout={{ flex: 1, padding: 24, paddingTop: insets.top + 24, gap: 12 }}
    >
      <Text color={textColor} fontSize={26} fontWeight="bold">
        PerformanceAnalytics for Nitro UI
      </Text>
      {recording ? null : (
        <>
          <Text color={textColor}>Instance URL</Text>
          <TextInput
            ref={hostInput}
            placeholder="https://perf.example.com"
            style={inputStyle}
            layout={{ height: 44 }}
          />
          <Text color={textColor}>Project ingest key</Text>
          <TextInput
            ref={keyInput}
            placeholder="ps_…"
            style={inputStyle}
            layout={{ height: 44 }}
          />
        </>
      )}
      <Text
        color={dark ? '#8DB7FF' : '#195AC9'}
        fontWeight="bold"
        layout={{ height: 44 }}
        gestureRecognizers={gestures}
      >
        {recording ? 'Flush samples' : 'Start recording'}
      </Text>
      <Text color={textColor} layout={{ height: 44 }} gestureRecognizers={benchmarkGesture}>
        Run thread benchmark
      </Text>
      <Text color={textColor}>{status}</Text>
    </View>
  );
}
