import { useCallback, useMemo, useState, type SetStateAction } from 'react';
import { TREE_WINDOW, type PivotParams, type TreeParams } from '../endpoints';
import { requestOf, type TargetSource } from './target-state';

/** The rows the matrix asks the tree for: the expanded groups and the first row of the window. */
export type TreeWindow = Pick<TreeParams, 'expanded' | 'offset'>;
export const FIRST_WINDOW: TreeWindow = { expanded: [], offset: 0 };

/**
 * The two matrix requests: the params objects the tree and pivot queries are called with, and their identities for the
 * target state (`TargetRequest`), taken from those same objects.
 *
 * The page holds the tree's row window, not the matrix, so that the whole tree request is known in the render that changes
 * it: a refusal of one window is then never read as the answer to another, exactly like a refusal of another search
 * (`underRequest`). The window belongs to `conditions` (everything else the tree is asked, the search included) and starts
 * over when they change. It is also the mounted matrix's scroll position, so the matrix sets it back to `FIRST_WINDOW` when
 * it unmounts: the next one starts at the top.
 */
export function useMatrixRequests(params: PivotParams, conditions: string) {
  const [held, setHeld] = useState({ conditions, window: FIRST_WINDOW });
  if (held.conditions !== conditions) setHeld({ conditions, window: FIRST_WINDOW });
  const window = held.conditions === conditions ? held.window : FIRST_WINDOW;
  // A matrix of other conditions (a reply landing after they changed) cannot move this window.
  const setWindow = useCallback((next: SetStateAction<TreeWindow>) => setHeld(current => {
    if (current.conditions !== conditions) return current;
    const moved = typeof next === 'function' ? next(current.window) : next;
    return moved === current.window ? current : { conditions, window: moved };
  }), [conditions]);
  const treeParams = useMemo<TreeParams>(() => ({ ...params, expanded: window.expanded, offset: window.offset, limit: TREE_WINDOW }), [params, window]);
  const request = useMemo<Readonly<Record<TargetSource, string>>>(() => ({ tree: requestOf(treeParams), pivot: requestOf(params) }), [treeParams, params]);
  return { treeParams, request, setWindow };
}
