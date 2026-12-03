import React from 'react';
import { AppRegistry, Text } from 'react-native';
import { ThreadBenchmark } from '@callstack/react-native-performance-analytics';
import { name } from '../app.json';

const window = new ThreadBenchmark('hermes-checksum');
let checksum = 0;
for (let i = 0; i < 1_000_000; i++) checksum += i;
const result = window.end();
if (checksum !== 499999500000) throw new Error('Incorrect Hermes checksum');
const report = JSON.stringify(result);

function BenchmarkResult() {
  return React.createElement(Text, { accessibilityLabel: report }, report);
}

AppRegistry.registerComponent(name, () => BenchmarkResult);
