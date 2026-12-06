import { useCallback, useState, type SetStateAction } from 'react';

/** A local value expires when its Context changes, including when the user later returns to that Context. */
export function useContextState<T>(key: string, empty: T) {
  const [owned, setOwned] = useState({ key, value: empty });
  const current = owned.key === key;
  if (!current) setOwned({ key, value: empty });

  const setValue = useCallback((update: SetStateAction<T>) => {
    setOwned(previous => {
      if (previous.key !== key) return previous;
      const value = typeof update === 'function' ? (update as (value: T) => T)(previous.value) : update;
      return Object.is(previous.value, value) ? previous : { key, value };
    });
  }, [key]);
  return [current ? owned.value : empty, setValue] as const;
}
