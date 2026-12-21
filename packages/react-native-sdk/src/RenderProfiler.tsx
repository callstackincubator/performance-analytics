import { Profiler, type ReactNode } from 'react';
import { onRender } from './PerformanceAnalytics';

export type RenderProfilerProps = {
  /** A stable component or screen name shared across visits. */
  id: string;
  children: ReactNode;
};

/** Record each committed render in a development or profiling-enabled React build. */
export function RenderProfiler({ id, children }: RenderProfilerProps) {
  return (
    <Profiler id={id} onRender={onRender}>
      {children}
    </Profiler>
  );
}
