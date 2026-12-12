import { useCallback, useState } from 'react';
import type { ScreenProps } from './contracts';

type Widen<T> = T extends number ? number : string;
type PageValueWrite<T> = (value: Widen<T>, options?: { replace?: boolean }) => void;
const pageKeys = new Set(['page', 'requestsPage', 'rulesPage']);
const dependentKeys: Record<string, readonly string[]> = { page: [], requestsPage: ['request', 'attempt', 'rulesPage', 'rule', 'issue', 'diagnostic', 'diagnosticRule', 'vfItem'], rulesPage: [], request: ['attempt', 'rulesPage', 'rule', 'issue', 'diagnostic', 'diagnosticRule', 'vfItem'], attempt: ['rulesPage', 'rule', 'issue', 'diagnostic', 'diagnosticRule', 'vfItem'] };
const defaultResets = ['page'];
/** Menu host owns persistence and history; tests and embedded previews can use local state. */
export function usePageValue<T extends string | number>({ state, setState }: Pick<ScreenProps, 'state' | 'setState'>, key: string, fallback: T, resets: readonly string[] = dependentKeys[key] ?? defaultResets): [Widen<T>, PageValueWrite<T>] {
  const [local, setLocal] = useState<string | number>(fallback);
  const raw = state?.[key];
  const value = raw === undefined ? state ? fallback : local : typeof fallback === 'number' ? Number(raw) - (pageKeys.has(key) ? 1 : 0) : raw;
  const write = useCallback<PageValueWrite<T>>((next, ...options) => {
    // Kernel builds each write from the rendered URL: values and their resets must share one patch.
    if (setState) setState({ ...Object.fromEntries(resets.map(reset => [reset, undefined])), [key]: next === fallback ? undefined : String(typeof next === 'number' && pageKeys.has(key) ? next + 1 : next) }, ...options);
    else setLocal(next);
  }, [setState, resets, key, fallback]);
  return [value as Widen<T>, write];
}

/**
 * One guarded move (#3763): `patch` goes out as one address write, and `apply` (what the move does on the screen: close a panel,
 * open the next, set a focus return) runs only when that write lands, so the unsaved-edit guard's «머무르기» leaves the screen
 * as it was. A patch that changes nothing applies at once. Without a host address, `local` sets the screen's own values first.
 */
export function pageMove(props: Pick<ScreenProps, 'state' | 'setState'>, patch: Record<string, string | undefined>, apply: () => void, local: () => void = () => {}) {
  if (!props.setState) { local(); apply(); return; }
  const current = props.state ?? {};
  if (Object.entries(patch).every(([key, value]) => current[key] === value)) { apply(); return; }
  props.setState(patch, { onWritten: apply });
}
