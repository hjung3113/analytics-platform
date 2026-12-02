/** Why Apply is blocked for a draft reference. */
import { CONTEXT_FIELDS, type GlobalContext, type Pair } from '@ap/contracts';
import { CONFIGURATION_TARGET_KEYS, MIN_EQUIPMENT } from '../endpoints';

/** Context fields behind the target capabilities. The kernel's `dirty` names fields (`lineNames`, `prcGroups`), not capabilities. */
export const CONFIGURATION_TARGET_FIELDS: readonly (keyof GlobalContext)[] = CONFIGURATION_TARGET_KEYS.flatMap(key => [...CONTEXT_FIELDS[key]]);

/**
 * True when the draft compares against a reference outside the loaded set. A draft that edits any target field will resolve
 * another set on Apply, so the loaded set cannot judge it and the issue is suppressed.
 */
export function referenceOutsideSet({ page, dirty, resolved }: { page: readonly Pair[]; dirty: readonly string[]; resolved: readonly string[] | null }): boolean {
  const value = (key: string) => page.find(([name]) => name === key)?.[1];
  const ref = value('ref');
  if (dirty.some(field => (CONFIGURATION_TARGET_FIELDS as readonly string[]).includes(field))) return false;
  return (value('mode') ?? 'all') === 'reference' && ref !== undefined
    && resolved !== null && resolved.length >= MIN_EQUIPMENT && !resolved.includes(ref);
}
