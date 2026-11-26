import { parseContractLink } from './contract.ts';

/** The slice of React Native's `Linking` perfkit-cli touches. */
export type LinkingLike = {
  getInitialURL?: () => Promise<string | null | undefined>;
  addEventListener?: (type: string, handler: (event: { url: string }) => void) => unknown;
};

const isPerfLink = (url: unknown): boolean => typeof url === 'string' && url.startsWith('perf://');

/**
 * Android: reads the contract id from the launch deep link (`perf://contract/<id>`), then hides every `perf://` URL from the app:
 * `Linking.getInitialURL()` resolves `null` for it and `Linking.addEventListener('url', …)` never delivers it, so the app's own
 * deep-link handling (router, navigation linking) never sees perfkit-cli's link. `restore()` puts the original functions back.
 */
export function readContractAndHideLinks(linking: LinkingLike): { id: Promise<string | undefined>; restore: () => void } {
  const getInitial = linking.getInitialURL;
  const addListener = linking.addEventListener;
  // Read first, through the original function, so the wrap below cannot hide the link from perfkit-cli itself.
  const read = Promise.resolve(getInitial?.call(linking)).then(
    (url) => ({ id: parseContractLink(url), url }),
    () => ({ id: undefined, url: undefined }),
  );
  if (getInitial) {
    linking.getInitialURL = () => Promise.resolve(getInitial.call(linking)).then((url) => (isPerfLink(url) ? null : url));
  }
  if (addListener) {
    linking.addEventListener = (type, handler) => addListener.call(linking, type, type === 'url' ? (event) => (isPerfLink(event?.url) ? undefined : handler(event)) : handler);
  }
  return {
    id: read.then((r) => r.id),
    restore: () => {
      if (getInitial) linking.getInitialURL = getInitial;
      if (addListener) linking.addEventListener = addListener;
    },
  };
}
