import type { screenNavigation, ScreenTransition } from '../screenNavigation';
import type { NavigationRoute, NavigationState } from './types';

type Route = { name: string; key: string };
type TransitionEvent = { data?: { closing?: boolean } };

function pathToRoute(
  state: NavigationState | undefined,
  key: string
): NavigationRoute[] | undefined {
  for (const route of state?.routes ?? []) {
    if (route.key === key) return [route];
    const nested = pathToRoute(route.state, key);
    if (nested) return [route, ...nested];
  }
  return undefined;
}

function leafOf(route: NavigationRoute): NavigationRoute {
  let leaf = route;
  while (leaf.state?.routes?.length) {
    const index = leaf.state.index ?? 0;
    const next = leaf.state.routes[index];
    if (!next) break;
    leaf = next;
  }
  return leaf;
}

function closingDestination(
  state: NavigationState | undefined,
  route: Route
): Route | undefined {
  if (!state?.routes?.length) return;
  const selected = state.routes[state.index ?? 0];
  if (!selected) return;
  const path = pathToRoute(state, route.key);
  const departing = path?.[path.length - 1];
  const sourceLeaf = departing ? leafOf(departing) : route;
  let target = leafOf(selected);
  // A sheet or interactive pop can start before root state moves to the underlying route.
  if (target.key === sourceLeaf.key) {
    const parent = path?.[path.length - 2];
    const siblings = parent?.state?.routes ?? state.routes;
    const index = siblings.findIndex((entry) => entry.key === route.key);
    if (index < 1) return;
    const underlying = siblings[index - 1];
    if (!underlying) return;
    target = leafOf(underlying);
  }
  if (target.key && target.name) return { key: target.key, name: target.name };
  return undefined;
}

/** One transition may have both a parent and a nested screen appearing. Wait for both. */
export function navigationFrames(
  getState: () => NavigationState | undefined,
  markers: typeof screenNavigation,
  canTrack: () => boolean
) {
  let focused: Route | undefined;
  let previous: Route | undefined;
  let settledKey: string | undefined;
  let active:
    | {
        handle: ScreenTransition;
        source: string;
        destination: Route;
        appearing: Set<string>;
        path: Set<string>;
        returning: boolean;
        closing?: string;
      }
    | undefined;

  function routeChanged(route: Route) {
    if (route.key === focused?.key) return;
    previous = focused;
    focused = route;
    if (active) {
      if (route.key === active.source || route.key === active.destination.key)
        return;
      if (active.path.has(route.key)) return;
      const root = getState();
      const path = pathToRoute(root, route.key);
      const insideDestination = path?.some(
        (entry) => entry.key === active?.destination.key
      );
      if (insideDestination) {
        active.destination = route;
        return;
      }
      active.handle.interrupt();
      active = undefined;
    }
    if (route.key === settledKey) return;
    settledKey = undefined;
    markers.screen(route.name, 'unknown');
  }

  function screenListeners({ route }: { route: Route }) {
    function start(event: TransitionEvent) {
      if (!canTrack()) return;
      const root = getState();
      if (event.data?.closing) {
        if (active) return;
        const target = closingDestination(root, route);
        if (!target) return;
        const source = focused?.key === target.key ? previous : focused;
        const from = source ?? route;
        const handle = markers.beginTransition(from.name, target.name);
        settledKey = undefined;
        active = {
          handle,
          source: from.key,
          destination: target,
          appearing: new Set(),
          path: new Set([target.key]),
          returning: false,
          closing: route.key,
        };
        return;
      }
      const path = pathToRoute(root, route.key) ?? [route];
      const last = path[path.length - 1] ?? route;
      const leaf = leafOf(last);
      const destination = {
        key: leaf.key ?? route.key,
        name: leaf.name ?? route.name,
      };
      if (active) {
        if (route.key === active.source) {
          active.returning = true;
          return;
        }
        const sameNavigation =
          destination.key === active.destination.key ||
          active.path.has(route.key) ||
          path.some((entry) => active?.appearing.has(entry.key ?? ''));
        if (sameNavigation) {
          if (path.some((entry) => entry.key === active?.destination.key)) {
            active.destination = destination;
          }
          active.appearing.add(route.key);
          return;
        }
        active.handle.interrupt();
      }
      const source = focused?.key === leaf.key ? previous : focused;
      settledKey = undefined;
      const handle = markers.beginTransition(
        source?.name ?? '',
        destination.name
      );
      const keys = new Set<string>();
      for (const entry of path) {
        if (entry.key) keys.add(entry.key);
      }
      active = {
        handle,
        source: source?.key ?? '',
        destination,
        appearing: new Set([route.key]),
        path: keys,
        returning: false,
      };
    }

    function end(event: TransitionEvent) {
      if (!canTrack()) return;
      if (event.data?.closing) {
        if (
          active?.closing === route.key &&
          active.appearing.size === 0 &&
          !active.returning
        ) {
          settledKey = active.destination.key;
          active.handle.settle(active.destination.name);
          active = undefined;
        }
        return;
      }
      if (!active) {
        if (route.key === focused?.key && !settledKey) {
          settledKey = route.key;
          markers.screen(focused.name);
        }
        return;
      }
      if (active.returning && route.key === active.source) {
        settledKey = active.source;
        active.handle.cancel();
        active = undefined;
        return;
      }
      if (!active.appearing.delete(route.key) || active.appearing.size > 0)
        return;
      settledKey = active.destination.key;
      active.handle.settle(active.destination.name);
      active = undefined;
    }

    function cancel() {
      if (!canTrack()) return;
      if (active && route.key === active.source) {
        settledKey = active.source;
        active.handle.cancel();
        active = undefined;
      }
    }

    return {
      transitionStart: start,
      transitionEnd: end,
      gestureCancel: cancel,
    };
  }

  function reset() {
    active?.handle.interrupt();
    active = undefined;
    focused = undefined;
    previous = undefined;
    settledKey = undefined;
  }

  return { routeChanged, screenListeners, reset };
}
