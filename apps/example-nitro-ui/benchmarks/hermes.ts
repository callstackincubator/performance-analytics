import { runChecksumBenchmark } from '../src/runChecksumBenchmark';

declare global {
  var performanceAnalyticsBenchmarkReport: string;
}

// Instrumentation reads the bytecode's completion value through JSRuntime.
const measurement = runChecksumBenchmark();
globalThis.performanceAnalyticsBenchmarkReport = JSON.stringify(measurement);
