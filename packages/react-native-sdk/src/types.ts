export type DebugPayloadFile = {
  fileName: string;
  content: string;
};

export type DebugStoredPayloadFiles = {
  current: DebugPayloadFile[];
  pending: DebugPayloadFile[];
};
