import NativeSdk from './NativeMargeloAnalyticsSdk';

export type ScreenPhase = 'unknown' | 'steady';
type TransitionOutcome = 'completed' | 'cancelled' | 'interrupted';

const epoch = Date.now().toString(36);
let sequence = 0;
let activeId: string | undefined;

export type ScreenTransition = {
  settle(screen?: string): void;
  cancel(): void;
  interrupt(): void;
};

/** Screen boundaries for custom navigators. Use the same instance as the React Navigation integration. */
export const screenNavigation = {
  screen(name: string, phase: ScreenPhase = 'steady'): void {
    if (activeId !== undefined) {
      NativeSdk.finishFrameTransition(activeId, 'interrupted');
      activeId = undefined;
    }
    NativeSdk.markFrameScope(name, phase, '', '');
  },

  beginTransition(from: string, to: string): ScreenTransition {
    if (activeId !== undefined)
      NativeSdk.finishFrameTransition(activeId, 'interrupted');
    sequence += 1;
    const id = `${epoch}-${sequence}`;
    activeId = id;
    NativeSdk.markFrameScope(to, 'transition', from, id);

    const finish = (
      outcome: TransitionOutcome,
      screen: string,
      phase: ScreenPhase
    ): void => {
      if (activeId !== id) return;
      activeId = undefined;
      NativeSdk.finishFrameTransition(id, outcome);
      NativeSdk.markFrameScope(screen, phase, '', '');
    };
    return {
      settle: (screen = to) => finish('completed', screen, 'steady'),
      cancel: () => finish('cancelled', from, 'steady'),
      interrupt: () => finish('interrupted', '', 'unknown'),
    };
  },
};
