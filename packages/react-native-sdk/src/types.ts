export type AnalyticsConfig = {
  apiToken: string;
  sampleIntervalMs?: number;
  enableBackgroundSampling?: boolean;
  autoInjectTTI?: boolean;
  enableTouchTracking?: boolean;
};

export type DebugPayloadFile = {
  fileName: string;
  content: string;
};

export type DebugStoredPayloadFiles = {
  current: DebugPayloadFile[];
  pending: DebugPayloadFile[];
};
