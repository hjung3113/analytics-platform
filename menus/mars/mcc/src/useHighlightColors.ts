import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { usePlatformSelector } from '@ap/kernel';
import { parseHexColor, readLocalStorage, writeLocalStorage, type HexColor } from '@ap/ui';
import { highlightColorForHex } from './highlightColors';

const EMPTY = '[]';
const CHANGED = 'mcc:own-highlight-colors';
const rawColors = (key: string) => readLocalStorage(key, raw => raw ?? EMPTY, EMPTY);
const emptySnapshot = () => EMPTY;

function decode(raw: string): readonly HexColor[] {
  try {
    const stored: unknown = JSON.parse(raw);
    if (!Array.isArray(stored)) return [];
    const colors = new Set<HexColor>();
    for (const value of stored) {
      const color = typeof value === 'string' ? parseHexColor(value) : undefined;
      if (color && highlightColorForHex(color) === color) colors.add(color);
    }
    return [...colors];
  } catch {
    return [];
  }
}

/** Personal colours are browser preferences and follow the account across its MCC timelines. */
export function useHighlightColors() {
  const userId = usePlatformSelector(platform => platform.session.user.id);
  const key = `mcc:own-highlight-colors:v1:${userId}`;
  const subscribe = useCallback((notify: () => void) => {
    const changed = (event: StorageEvent) => { if (event.key === key || event.key === null) notify(); };
    window.addEventListener('storage', changed);
    window.addEventListener(CHANGED, notify);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener(CHANGED, notify);
    };
  }, [key]);
  const raw = useSyncExternalStore(subscribe, () => rawColors(key), emptySnapshot);
  const ownColors = useMemo(() => decode(raw), [raw]);
  // One operation on the list as it is stored now. A refused write changes nothing, so a colour that was not kept is not offered.
  const edit = (change: (current: readonly HexColor[]) => readonly HexColor[]) => {
    if (writeLocalStorage(key, JSON.stringify(change(decode(rawColors(key)))))) window.dispatchEvent(new Event(CHANGED));
  };
  return {
    ownColors,
    addOwn: (color: HexColor) => edit(current => current.includes(color) ? current : [...current, color]),
    removeOwn: (color: string) => edit(current => current.filter(value => value !== color)),
  };
}
