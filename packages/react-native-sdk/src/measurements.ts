import type { ProfilerOnRenderCallback } from 'react';
import type { Spec } from './NativeMargeloAnalyticsSdk';

export type MetricValue = {
  value: number;
  unit: string;
};

export type Measurement = {
  metrics: Record<string, MetricValue>;
  dimensions?: Record<string, string>;
  outcome?: 'success' | 'failure';
};

function hasText(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function createMeasurements(
  sdk: Pick<Spec, 'recordMetric'>,
  isEnabled: () => boolean
) {
  /** Queue one event. An invalid field rejects the entire event. */
  function record(name: string, event: Measurement): boolean {
    if (!isEnabled()) return false;
    if (!hasText(name) || !event?.metrics) return false;
    const fields = Object.keys(event.metrics);
    if (fields.length === 0) return false;

    const labels = { ...event.dimensions };
    for (const key in labels) {
      if (
        !hasText(key) ||
        key === 'entryName' ||
        key === 'entryType' ||
        key === 'outcome' ||
        key.startsWith('unit.') ||
        typeof labels[key] !== 'string'
      ) {
        return false;
      }
    }

    const values: Record<string, number> = Object.create(null);
    for (const key of fields) {
      const metric = event.metrics[key];
      if (
        !hasText(key) ||
        key === 'performanceStartTimeMs' ||
        key === 'performanceDurationMs' ||
        !metric ||
        !Number.isFinite(metric.value) ||
        !hasText(metric.unit)
      ) {
        return false;
      }
      values[key] = metric.value;
      labels[`unit.${key}`] = metric.unit;
    }
    const { outcome } = event;
    if (outcome !== undefined) {
      if (outcome !== 'success' && outcome !== 'failure') return false;
      labels.outcome = outcome;
    }

    const timestampMs = Date.now();
    sdk.recordMetric(name, timestampMs, values, labels);
    return true;
  }

  const onRender: ProfilerOnRenderCallback = (
    component,
    phase,
    actualDuration,
    baseDuration
  ) => {
    record('react.render', {
      metrics: {
        actualDurationMs: { value: actualDuration, unit: 'ms' },
        baseDurationMs: { value: baseDuration, unit: 'ms' },
      },
      dimensions: { component, phase },
    });
  };
  return { record, onRender };
}
