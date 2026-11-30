import Native, {
  type ThreadBenchmarkResult,
} from './NativeMargeloAnalyticsSdk';

export type { ThreadBenchmarkResult };

export class ThreadBenchmark {
  private readonly handle: number;
  private ended = false;

  constructor(name: string) {
    this.handle = Native.beginThreadBenchmark(name);
  }

  end(): ThreadBenchmarkResult {
    if (this.ended) throw new Error('The benchmark window has ended.');
    const result = Native.endThreadBenchmark(this.handle);
    this.ended = true;
    return result;
  }
}
