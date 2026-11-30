import { ThreadBenchmark } from '@callstack/performance-analytics-react-nitro';

export function runChecksumBenchmark() {
  const iterations = 1_000_000;
  const window = new ThreadBenchmark('hermes-checksum');
  let checksum = 0;
  for (let i = 0; i < iterations; ++i) {
    checksum += i;
  }
  const measurement = window.end();
  const expected = iterations * (iterations - 1) / 2;
  if (checksum !== expected) throw new Error('Incorrect Hermes checksum.');
  return measurement;
}
