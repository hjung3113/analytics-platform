import { afterEach, expect, it, vi } from 'vitest';
import { prefersReducedMotion, readMotionTiming } from '../motion.js';
import { applyMotionPreference, readBrowserMotionPreference, setBrowserMotionPreference } from '../motionPreference.js';
import { motionScroll } from '../motionScroll.js';

const root = document.documentElement;

afterEach(() => {
  root.removeAttribute('data-motion');
  localStorage.removeItem('platform:motion');
  root.style.removeProperty('--motion-duration-fast');
  vi.unstubAllGlobals();
});

it.each([
  ['follow', false, false], ['follow', true, true],
  ['on', false, false], ['on', true, false],
  ['reduce', false, true], ['reduce', true, true],
])('resolves %s with OS reduce=%s', (choice, os, reduced) => {
  vi.stubGlobal('matchMedia', () => ({ matches: os }));
  root.dataset.motion = choice;
  root.style.setProperty('--motion-duration-fast', '110ms');
  expect(prefersReducedMotion()).toBe(reduced);
  expect(readMotionTiming('fast', 'standard').durationMs).toBe(reduced ? 0 : 110);
});

it('restores the browser choice and ignores invalid stored values', () => {
  localStorage.setItem('platform:motion', 'invalid');
  expect(readBrowserMotionPreference()).toBe('follow');
  setBrowserMotionPreference('reduce');
  expect(prefersReducedMotion()).toBe(true);
  root.removeAttribute('data-motion');
  applyMotionPreference(readBrowserMotionPreference());
  expect(prefersReducedMotion()).toBe(true);
});

it('finishes a smooth scroll at its destination when motion is reduced', () => {
  const scroller = document.createElement('div');
  scroller.scrollLeft = 20;
  scroller.scrollBy = vi.fn();
  scroller.scrollTo = vi.fn();
  applyMotionPreference('on');
  motionScroll(scroller, 'scrollBy', { left: 50 });
  expect(scroller.scrollBy).toHaveBeenCalledWith({ left: 50, behavior: 'smooth' });
  applyMotionPreference('reduce');
  expect(scroller.scrollTo).toHaveBeenCalledWith({ left: 70, behavior: 'auto' });
});

it('uses the DOM-free contract parser and browser key', async () => {
  const contract = await import('@ap/contracts');
  const { parseMotionPreference } = await import('../motionPreference.js');
  expect(parseMotionPreference).toBe(contract.parseMotionPreference);
  localStorage.setItem(contract.MOTION_PREFERENCE_STORAGE_KEY, 'on');
  expect(readBrowserMotionPreference()).toBe('on');
});

it('disposing an older owned scroll leaves a newer relative scroll in charge', () => {
  const scroller = document.createElement('div');
  scroller.scrollLeft = 20;
  scroller.scrollTo = vi.fn();
  scroller.scrollBy = vi.fn();
  applyMotionPreference('on');
  const dispose = motionScroll(scroller, 'scrollTo', { left: 200 }, () => true);
  motionScroll(scroller, 'scrollBy', { left: 50 });
  dispose();
  applyMotionPreference('reduce');
  expect(scroller.scrollTo).toHaveBeenLastCalledWith({ left: 70, behavior: 'auto' });
  expect(scroller.scrollTo).toHaveBeenCalledTimes(2);
});

it('does not replay a destination after an owned scroll loses its surface', () => {
  const scroller = document.createElement('div');
  scroller.scrollTo = vi.fn();
  applyMotionPreference('on');
  let ownsMotion = true;
  motionScroll(scroller, 'scrollTo', { top: 320 }, () => ownsMotion);
  ownsMotion = false;
  applyMotionPreference('reduce');
  expect(scroller.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 320, behavior: 'smooth' });
});
