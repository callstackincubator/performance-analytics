export type NavigationRoute = {
  name?: string;
  key?: string;
  params?: unknown;
  state?: NavigationState;
};

export type NavigationState = {
  index?: number;
  routes?: NavigationRoute[];
};

export type NavigationContainerRef = {
  addListener(event: 'state', listener: () => void): () => void;
  getCurrentRoute(): NavigationRoute | undefined;
  getState(): NavigationState | undefined;
  getRootState?(): NavigationState | undefined;
};
