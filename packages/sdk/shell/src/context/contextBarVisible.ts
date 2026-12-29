import type { Capability, ContextKey } from '@ap/contracts';

export const CONTEXT_KEYS: ContextKey[] = ['time', 'roomNames', 'line', 'prcGroup', 'condition', 'selection', 'lot', 'ppid', 'recipe', 'metric'];

/** A context bar is drawn when any key is usable on this screen (06 §11). Values of keys this screen
 * does not use stay in the URL and Kernel and are shown again on a screen that uses them (#1944). */
export function contextBarVisible(context: Record<ContextKey, Capability>): boolean {
  return CONTEXT_KEYS.some(k => context[k] !== 'unsupported');
}
