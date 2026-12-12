import { useSyncExternalStore } from 'react';
import { readLocalStorage, writeLocalStorage } from './storage.js';

export type MotionPreference = 'follow' | 'on' | 'reduce';

const STORAGE = 'platform:motion';
const QUERY = '(prefers-reduced-motion: reduce)';
const follow = (): MotionPreference => 'follow';
const listeners = new Set<() => void>();
let media: MediaQueryList | undefined;
let boundMatchMedia: typeof window.matchMedia | undefined;

export function parseMotionPreference(value: unknown): MotionPreference | undefined {
  return value === 'follow' || value === 'on' || value === 'reduce' ? value : undefined;
}

export function readBrowserMotionPreference(): MotionPreference {
  return readLocalStorage(STORAGE, value => parseMotionPreference(value) ?? 'follow', 'follow');
}

function readPreference(): MotionPreference {
  return typeof document === 'undefined' ? 'follow' : parseMotionPreference(document.documentElement.dataset.motion) ?? 'follow';
}

function notify() {
  for (const listener of listeners) listener();
}

function systemMotion() {
  return typeof window === 'undefined' ? undefined : window.matchMedia?.(QUERY);
}

/** The explicit choice is also the CSS override. With no override, CSS uses the media query before hydration. */
export function applyMotionPreference(preference: MotionPreference) {
  if (typeof document === 'undefined' || document.documentElement.dataset.motion === preference) return;
  document.documentElement.dataset.motion = preference;
  notify();
}

export function setBrowserMotionPreference(preference: MotionPreference) {
  writeLocalStorage(STORAGE, preference);
  applyMotionPreference(preference);
}

export function prefersReducedMotion(): boolean {
  switch (readPreference()) {
    case 'reduce': return true;
    case 'on': return false;
    case 'follow': return (typeof window !== 'undefined' && boundMatchMedia === window.matchMedia ? media : systemMotion())?.matches ?? false;
  }
}

export function subscribeMotion(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    boundMatchMedia = typeof window === 'undefined' ? undefined : window.matchMedia;
    media = systemMotion();
    media?.addEventListener?.('change', notify);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      media?.removeEventListener?.('change', notify);
      media = undefined;
      boundMatchMedia = undefined;
    }
  };
}

export function useMotionPreference(): MotionPreference {
  return useSyncExternalStore(subscribeMotion, readPreference, follow);
}
