import { runChecksumBenchmark } from '../src/runChecksumBenchmark';

declare global {
  var perfKitBenchmarkReport: string;
}

// Instrumentation reads the bytecode's completion value through JSRuntime.
const measurement = runChecksumBenchmark();
globalThis.perfKitBenchmarkReport = JSON.stringify(measurement);
