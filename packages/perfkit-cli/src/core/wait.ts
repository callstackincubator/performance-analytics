/**
 * How much longer to wait so that `budgetMs` has passed since `since` (all `performance.now()` values); never negative.
 * The e2e runner (`settled()` in @e2e-dev/mobile's surface.js) will not act on a control that appeared with the last action
 * until its `transition` budget (default 500 ms) has passed. After `reset` presses back the next `run`'s first control has
 * just reappeared, so without this floor the runner sleeps the remainder inside `run` and inflates it.
 */
export function remainingMs(since: number, budgetMs: number, now: number): number {
  return Math.max(0, since + budgetMs - now);
}
