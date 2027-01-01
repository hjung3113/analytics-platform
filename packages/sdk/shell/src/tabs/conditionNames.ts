import { ContractError, parseQuery, type GlobalContext } from '@ap/contracts';
import type { Registry, ReturnContextKey } from '@ap/kernel';
import { contextKeyValue, type PaneScreen } from '@ap/kernel/host';

/** The analysis-Context keys in the order a condition-apply notice lists them. */
const KEY_ORDER: readonly ReturnContextKey[] = ['scope', 'time', 'roomNames', 'line', 'prcGroup', 'condition', 'selection', 'lot', 'ppid', 'recipe', 'metric'];

export type ContextChange = { before: GlobalContext; after: GlobalContext };

/** Describe the actual changes across all recipients in display order. */
export function changedConditionNames(changes: readonly ContextChange[], nameOf: (key: ReturnContextKey, cleared: boolean) => string): string {
  return KEY_ORDER.flatMap(key => {
    const values = changes.map(({ before, after }) => [contextKeyValue(before, key), contextKeyValue(after, key)] as const)
      .filter(([before, after]) => before !== after);
    return values.length ? [nameOf(key, values.some(([, after]) => after === null))] : [];
  }).join(', ');
}

/** A pane's analysis Context, or null when its menu is unknown or its saved address does not parse for that menu. */
export function paneGlobal(registry: Registry, screen: PaneScreen): GlobalContext | null {
  const menu = registry.menus.find(m => m.id === screen.menuId);
  if (!menu) return null;
  try {
    return parseQuery(screen.query, menu.pageKeys, { repeated: menu.repeatedPageKeys }).global;
  } catch (error) {
    if (error instanceof ContractError) return null;
    throw error;
  }
}
