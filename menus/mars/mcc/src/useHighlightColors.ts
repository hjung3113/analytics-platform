import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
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
  const [fallback, setFallback] = useState<{ key: string; raw: string }>();
  const subscribe = useCallback((notify: () => void) => {
    const changed = (event: StorageEvent) => { if (event.key === key || event.key === null) notify(); };
    window.addEventListener('storage', changed);
    window.addEventListener(CHANGED, notify);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener(CHANGED, notify);
    };
  }, [key]);
  const read = () => fallback?.key === key ? fallback.raw : rawColors(key);
  const raw = useSyncExternalStore(subscribe, read, emptySnapshot);
  const ownColors = useMemo(() => decode(raw), [raw]);
  const edit = (color: HexColor, keep: boolean) => {
    const current = decode(read());
    if (current.includes(color) === keep) return;
    const next = JSON.stringify(keep ? [...current, color] : current.filter(value => value !== color));
    if (writeLocalStorage(key, next)) {
      setFallback(undefined);
      window.dispatchEvent(new Event(CHANGED));
    } else setFallback({ key, raw: next });
  };
  return {
    ownColors,
    addOwn: (color: HexColor) => edit(color, true),
    removeOwn: (color: HexColor) => edit(color, false),
  };
}
