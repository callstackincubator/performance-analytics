import type { Spec } from './NativeMargeloAnalyticsSdk';

export type ScreenPhase = 'unknown' | 'steady';
type TransitionOutcome = 'completed' | 'cancelled' | 'interrupted';

type FrameSink = Pick<Spec, 'markFrameScope' | 'finishFrameTransition'>;

let sequence = 0;
let activeId: string | undefined;
export let navigationSession: { sdk: FrameSink; epoch: string } | undefined;

export function configureNavigation(sdk: FrameSink | undefined): void {
  if (sdk === undefined) {
    navigationSession = undefined;
    activeId = undefined;
    return;
  }
  if (navigationSession) return;
  const now = Date.now();
  navigationSession = { sdk, epoch: now.toString(36) };
}

export type ScreenTransition = {
  settle(screen?: string): void;
  cancel(): void;
  interrupt(): void;
};

function ignoreTransition(): void {}

const inactiveTransition: ScreenTransition = {
  settle: ignoreTransition,
  cancel: ignoreTransition,
  interrupt: ignoreTransition,
};

/** Screen boundaries for custom navigators. Use the same instance as the React Navigation integration. */
export const screenNavigation = {
  screen(name: string, phase: ScreenPhase = 'steady'): void {
    if (!navigationSession) return;
    const { sdk } = navigationSession;
    if (activeId !== undefined) {
      sdk.finishFrameTransition(activeId, 'interrupted');
      activeId = undefined;
    }
    sdk.markFrameScope(name, phase, '', '');
  },

  beginTransition(from: string, to: string): ScreenTransition {
    if (!navigationSession) return inactiveTransition;
    const { sdk, epoch } = navigationSession;
    if (activeId !== undefined)
      sdk.finishFrameTransition(activeId, 'interrupted');
    sequence += 1;
    const id = `${epoch}-${sequence}`;
    activeId = id;
    sdk.markFrameScope(to, 'transition', from, id);

    const finish = (
      outcome: TransitionOutcome,
      screen: string,
      phase: ScreenPhase
    ): void => {
      if (activeId !== id) return;
      activeId = undefined;
      sdk.finishFrameTransition(id, outcome);
      sdk.markFrameScope(screen, phase, '', '');
    };
    return {
      settle: (screen = to) => finish('completed', screen, 'steady'),
      cancel: () => finish('cancelled', from, 'steady'),
      interrupt: () => finish('interrupted', '', 'unknown'),
    };
  },
};
