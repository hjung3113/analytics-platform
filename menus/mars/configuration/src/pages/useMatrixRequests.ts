import { useCallback, useMemo, useState, type SetStateAction } from 'react';
import { useMenuQuery, type MenuQueryState, type QueryState } from '@ap/kernel';
import { TREE_WINDOW, configurationPivotEndpoint, configurationTreeEndpoint, type PivotParams, type PivotResult, type TreePage, type TreeParams } from '../endpoints';
import { validEquipmentResult } from './EquipmentAxisTable';
import { isSourceOn, requestOf, type MatrixAnswer, type TargetAxis, type TargetSource } from './target-state';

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
 * over when they change. Nothing else moves it but the matrix (`setWindow`): it stays as it is while no matrix is mounted,
 * so the request, its refusal and a page-key warning judged by it stand until the user acts.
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
  return { treeParams, pivotParams: params, request, setWindow };
}

/** A pivot reply the equipment table cannot draw is an error, and an `ok` reply without items is `empty`. */
function checkedPivot(response: QueryState<PivotResult>['response'], params: PivotParams): typeof response {
  if (response?.outcome === 'empty') {
    const data: unknown = response.data;
    if (data != null && (typeof data !== 'object' || !('equipment' in data) || !Array.isArray(data.equipment))) {
      return { ...response, outcome: 'error', data: null, recovery: undefined };
    }
    return response;
  }
  if (response?.outcome !== 'ok') return response;
  if (!response.data || !validEquipmentResult(response.data, params)) {
    return { ...response, outcome: 'error', data: null, recovery: undefined };
  }
  return response.data.count === 0 ? { ...response, outcome: 'empty' } : response;
}

/**
 * Whether `kept` is a request of the matrix that asks `now`: it may differ only in what a mounted matrix changes itself,
 * the search and the row window. Every other condition makes another matrix (the page remounts it).
 */
function sameMatrix(kept: TreeParams, now: TreeParams): boolean {
  const { q, expanded, offset } = now;
  return requestOf({ ...kept, q, expanded, offset }) === requestOf(now);
}

type TreeQuery = MenuQueryState<TreeParams, TreePage>;

/** `tree` with no result on screen: what a matrix shows until an answer of its own arrives. */
const withoutRows = (tree: TreeQuery): TreeQuery =>
  ({ ...tree, status: 'loading', response: null, completedAt: null, resultParams: undefined, showingPrevious: false, previousResult: undefined });

/**
 * The tree query as the matrix of `now` shows it. `keepPrevious` keeps the last rows through every change of the params,
 * and the page's query outlives the matrix it remounts, so rows (and a last good result offered on an error) loaded for
 * another matrix are hidden: that matrix shows loading, as it did when it owned the query. This rule knows the requests
 * only; the mounted matrix adds its own (`useMountedTree`).
 */
function forMatrix(tree: TreeQuery, now: TreeParams): TreeQuery {
  if (tree.showingPrevious && tree.resultParams && !sameMatrix(tree.resultParams, now)) return withoutRows(tree);
  const previous = tree.previousResult?.params;
  return previous && !sameMatrix(previous, now) ? { ...tree, previousResult: undefined } : tree;
}

/**
 * The page's tree query as one mounted matrix shows it. Call it in the matrix component: its state is the mount.
 *
 * Kept rows are what one mounted matrix leaves on screen while its next search or row window loads. The page's query
 * outlives the matrix (a recipe view or a page-key warning unmounts it), so the rows it keeps may be ones an earlier mount
 * showed. A mount therefore shows kept rows only after it has shown an answer to a request of its own, and offers a last
 * good result only after it has shown rows of its own; until then it loads. An answer to its current request is always its
 * own, also one the page already had when the matrix mounted (that mount reads nothing again).
 *
 * The two marks follow what the Kernel keeps: the kept result is the last answer the query showed, the last good result
 * the last `ok` one. Once this mount has shown one, whatever is kept later was shown by this mount.
 */
export function useMountedTree(tree: TreeQuery): TreeQuery {
  const [shown, setShown] = useState({ answer: false, rows: false });
  const own = tree.response !== null && !tree.showingPrevious;
  const answer = shown.answer || own;
  const rows = shown.rows || (own && tree.response?.outcome === 'ok');
  if (answer !== shown.answer || rows !== shown.rows) setShown({ answer, rows });
  if (tree.showingPrevious && !answer) return withoutRows(tree);
  return tree.previousResult && !rows ? { ...tree, previousResult: undefined } : tree;
}

/**
 * The page's two matrix queries, their answers for the target state, and their refetch.
 *
 * The page owns them, not the matrix component: the history, the lent trends, Retry and the page-key rules all read their
 * answers, while the matrix is unmounted behind a page-key warning or its recipe view. The matrix only draws `tree` and
 * `pivot` and asks for another row window.
 *
 * `asked` is the page's gate: false while a page key is invalid (`usePageKeyRules`: the screen sends no query). A closed
 * query answers nothing (`answers` is null for it), so no consumer reads a query that is not asked; the pivot is also
 * closed off the equipment axis (`isSourceOn`). The window is held while the gate is closed, and the page asks the first
 * window when it reopens: the matrix that follows starts at the top (see `Comparison`), and the window the earlier matrix
 * left is not read for nobody. That reset happens during render, so call this in the component that calls
 * `useMatrixRequests`.
 */
export function useMatrixQueries({ treeParams, pivotParams, setWindow }: ReturnType<typeof useMatrixRequests>, axis: TargetAxis, asked: boolean) {
  const [wasAsked, setWasAsked] = useState(asked);
  if (wasAsked !== asked) {
    setWasAsked(asked);
    if (asked) setWindow(FIRST_WINDOW);
  }
  const pivotOn = asked && isSourceOn(axis, 'pivot');
  const treeQuery = useMenuQuery(configurationTreeEndpoint, treeParams, { enabled: asked, keepPrevious: true });
  const pivotQuery = useMenuQuery(configurationPivotEndpoint, pivotParams, { enabled: pivotOn });
  const tree = forMatrix(treeQuery, treeParams);
  const pivotResponse = useMemo(() => checkedPivot(pivotQuery.response, pivotParams), [pivotQuery.response, pivotParams]);
  const pivot = { ...pivotQuery, response: pivotResponse };
  // Rows kept from another request are not this request's answer.
  const treeAnswer: MatrixAnswer = asked && !tree.showingPrevious ? tree.response : null;
  const pivotAnswer: MatrixAnswer = pivotOn ? pivotResponse : null;
  const answers = useMemo(() => ({ tree: treeAnswer, pivot: pivotAnswer }), [treeAnswer, pivotAnswer]);
  const { refetch: refetchTree } = treeQuery;
  const { refetch: refetchPivot } = pivotQuery;
  /** Asks `source` again (Retry of a refusal). It needs no mounted matrix, and a closed query stays closed. */
  const refetch = useCallback((source: TargetSource) => (source === 'tree' ? refetchTree : refetchPivot)(), [refetchTree, refetchPivot]);
  return { tree, pivot, answers, refetch };
}
