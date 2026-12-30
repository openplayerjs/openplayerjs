/** @jest-environment jsdom */

import { watchViewability } from '../src/viewability';

const ad = { viewableImpression: [{ viewable: ['https://t.test/viewable'] }] };
const makeTracker = () => ({
  trackViewableImpression: jest.fn(),
  trackNotViewableImpression: jest.fn(),
  trackUndeterminedImpression: jest.fn(),
});
const calls = (t: ReturnType<typeof makeTracker>) =>
  Object.entries(t).flatMap(([name, fn]) => fn.mock.calls.map(() => name));

let show: (ratio: number) => void;
const disconnect = jest.fn();

beforeEach(() => {
  jest.useFakeTimers();
  disconnect.mockClear();
  class Observer {
    constructor(cb: (entries: { intersectionRatio: number }[]) => void) {
      show = (intersectionRatio) => cb([{ intersectionRatio }]);
    }
    observe = jest.fn();
    disconnect = disconnect;
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', { value: Observer, configurable: true });
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
});
afterEach(() => {
  jest.useRealTimers();
  Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  Reflect.deleteProperty(document, 'hidden');
});

test('viewable once half of it was on screen for the whole time', () => {
  const tracker = makeTracker();
  const stop = watchViewability(document.createElement('div'), ad, tracker, 1000);
  show(0.5);
  jest.advanceTimersByTime(999);
  expect(calls(tracker)).toEqual([]);
  jest.advanceTimersByTime(1);
  stop();
  expect(calls(tracker)).toEqual(['trackViewableImpression']);
  expect(disconnect).toHaveBeenCalledTimes(1);
});

test('the time starts over when it leaves the screen or the tab is hidden', () => {
  const tracker = makeTracker();
  const stop = watchViewability(document.createElement('div'), ad, tracker, 1000);
  show(1);
  jest.advanceTimersByTime(900);
  show(0.2);
  show(1);
  jest.advanceTimersByTime(900);
  Object.defineProperty(document, 'hidden', { value: true, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  jest.advanceTimersByTime(5000);
  stop();
  expect(calls(tracker)).toEqual(['trackNotViewableImpression']);
});

test('a video only counts while it plays', () => {
  const tracker = makeTracker();
  const video = document.createElement('video');
  watchViewability(video, ad, tracker, 1000);
  show(1);
  jest.advanceTimersByTime(5000);
  expect(calls(tracker)).toEqual([]);
  Object.defineProperty(video, 'paused', { value: false, configurable: true });
  video.dispatchEvent(new Event('play'));
  jest.advanceTimersByTime(1000);
  expect(calls(tracker)).toEqual(['trackViewableImpression']);
});

test('undetermined where it cannot be measured, and nothing without trackers', () => {
  const tracker = makeTracker();
  watchViewability(null, ad, tracker, 1000)();
  expect(calls(tracker)).toEqual(['trackUndeterminedImpression']);
  const none = makeTracker();
  watchViewability(document.createElement('div'), { viewableImpression: [] }, none, 1000)();
  expect(calls(none)).toEqual([]);
});
