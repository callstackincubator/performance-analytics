import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  configureNavigation,
  screenNavigation,
} from '../src/screenNavigation.ts';
import { navigationFrames } from '../src/integrations/navigationFrames.ts';

const home = { name: 'Home', key: 'home' };
const settings = { name: 'Settings', key: 'settings' };
const search = { name: 'Search', key: 'search' };
const tabs = { name: 'Tabs', key: 'tabs', state: { routes: [settings] } };
const opening = { data: { closing: false } };
const closing = { data: { closing: true } };

function setup() {
  const events = [];
  const root = { routes: [home, tabs, search] };
  const tracker = navigationFrames(
    () => root,
    {
      screen: (name, phase = 'steady') => events.push([phase, name]),
      beginTransition(from, to) {
        events.push(['begin', from, to]);
        return {
          settle: (screen) => events.push(['settled', screen]),
          cancel: () => events.push(['cancelled']),
          interrupt: () => events.push(['interrupted']),
        };
      },
    },
    () => true
  );
  tracker.routeChanged(home);
  return {
    root,
    events,
    tracker,
    listen: (route) => tracker.screenListeners({ route }),
  };
}

test('nested appearance waits for both ends and survives a late root state notification', () => {
  const { tracker, listen, events } = setup();
  const parent = listen(tabs);
  const child = listen(settings);
  const source = listen(home);
  source.transitionStart(closing);
  parent.transitionStart(opening);
  child.transitionStart(opening);
  source.transitionEnd(closing);
  child.transitionEnd(opening);
  assert.equal(events.length, 2);
  parent.transitionEnd(opening);
  tracker.routeChanged(settings);
  assert.deepEqual(events, [
    ['unknown', 'Home'],
    ['begin', 'Home', 'Settings'],
    ['settled', 'Settings'],
  ]);
});

test('iOS sheet dismissal uses closing-only callbacks and the underlying leaf', () => {
  const { root, tracker, listen, events } = setup();
  root.index = 2;
  tracker.routeChanged(search);
  const sheet = listen(search);
  sheet.transitionStart(closing);
  sheet.transitionEnd(closing);
  tracker.routeChanged(settings);
  assert.deepEqual(events.slice(-2), [
    ['begin', 'Search', 'Settings'],
    ['settled', 'Settings'],
  ]);
});

test('gesture cancellation restores the source despite duplicate and late callbacks', () => {
  const { tracker, listen, events } = setup();
  const source = listen(home);
  const target = listen(settings);
  tracker.routeChanged(settings);
  target.transitionStart(opening);
  source.gestureCancel();
  target.transitionEnd(opening);
  source.gestureCancel();
  tracker.routeChanged(home);
  assert.deepEqual(events.slice(-2), [
    ['begin', 'Home', 'Settings'],
    ['cancelled'],
  ]);
});

test('a different route interrupts the transition and keeps unobserved timing unknown', () => {
  const { tracker, listen, events } = setup();
  const target = listen(settings);
  target.transitionStart(opening);
  tracker.routeChanged(settings);
  tracker.routeChanged(search);
  target.transitionEnd(opening);
  assert.deepEqual(events.slice(-2), [['interrupted'], ['unknown', 'Search']]);
});

test('transition handles cannot cross consent boundaries', () => {
  const events = [];
  const sink = {
    markFrameScope: (...fields) => events.push(fields),
    finishFrameTransition: (...fields) => events.push(fields),
  };
  configureNavigation(sink);
  const old = screenNavigation.beginTransition('A', 'private');
  configureNavigation(undefined);
  events.length = 0;
  screenNavigation.screen('hidden');
  const disabled = screenNavigation.beginTransition('B', 'disabled');
  configureNavigation(sink);
  old.settle();
  disabled.cancel();
  screenNavigation.screen('fresh');
  configureNavigation(undefined);
  assert.deepEqual(events, [['fresh', 'steady', '', '']]);
});
