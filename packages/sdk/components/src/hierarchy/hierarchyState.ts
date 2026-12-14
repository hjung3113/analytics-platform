import { checkHierarchyPageShape, mergeHierarchyChain } from './pagePolicy';
import { isHierarchyFailure, type ApiResponse, type HierarchyFailure, type HierarchyNode, type HierarchyPage, type HierarchySource } from '@ap/contracts';
import { hierarchyReadOnline } from '@ap/kernel/host';
import { itemAt } from '../itemAt';

type Failure = HierarchyFailure['kind'];
export type Load<T> = { status: 'loading' | 'ready' | Failure; value?: T; stale?: true; response?: ApiResponse<unknown> | undefined };
export type HierarchySnapshot = {
  source?: HierarchySource;
  refresh?: 'retain' | 'withhold' | undefined;
  checkPath?: true | undefined;
  hidePath?: true | undefined;
  pages: Readonly<Record<string, Load<HierarchyPage>>>;
  ancestors: Readonly<Record<string, Load<HierarchyNode[]>>>;
  routeId: string | null | undefined;
  localBranchRouteId?: string | undefined;
  locatedId?: string;
  path: HierarchyNode[];
  expanded: ReadonlySet<string>;
  query: string;
  readyQuery: string;
};
/** Ids are unrestricted strings: copy into a null-prototype dictionary so `constructor`/`__proto__` are ordinary keys. */
const dict = <T>(source: Readonly<Record<string, T>>): Record<string, T> => Object.assign(Object.create(null) as Record<string, T>, source);
export const childrenKey = (parentId: string | null) => JSON.stringify(['children', parentId]);
export const searchKey = (query: string) => JSON.stringify(['search', query]);
export const ancestorKey = (id: string) => JSON.stringify(['ancestors', id]);
export const hierarchyLimit = (limit: number) => Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.floor(limit))) : 50;

/** Per-menu, per-session state. No fetch/SQL, storage, URL state or module singleton. */
export class HierarchyNavState {
  private snapshot: HierarchySnapshot = { pages: {}, ancestors: dict({}), routeId: undefined, path: [], expanded: new Set(), query: '', readyQuery: '' };
  private listeners = new Set<() => void>();
  private requests = new Map<string, AbortController>();
  /** Cursors already sent per page chain (checked by `pagePolicy`); reset when a chain restarts. */
  private cursors = new Map<string, Set<string>>();
  private previousPageNodes = new Map<string, Set<string>>();
  private source: HierarchySource | undefined;
  bindSource(source: HierarchySource) {
    if (this.source === source) return;
    this.source = source;
    this.abortReads();
    this.previousPageNodes.clear();
    this.update({ source, refresh: undefined, checkPath: undefined, hidePath: undefined, pages: {}, ancestors: dict({}), routeId: undefined, localBranchRouteId: undefined, locatedId: undefined, path: [], expanded: new Set(), query: '', readyQuery: '' });
  }
  constructor(readonly identity: string) {}
  private abortReads() {
    for (const controller of this.requests.values()) controller.abort();
    this.requests.clear();
    this.cursors.clear();
  }
  refresh(reason: 'retain' | 'withhold' | 'refusal') {
    const { refresh, pages, ancestors } = this.snapshot;
    if (reason === 'refusal' && refresh === 'withhold') return;
    const keep = reason === 'retain' && refresh !== 'withhold';
    for (const [key, load] of Object.entries(pages)) {
      if (!key.startsWith('["children",') || !load.value) continue;
      const ids = this.previousPageNodes.get(key) ?? new Set<string>();
      for (const node of load.value.nodes) {
        if (this.snapshot.expanded.has(node.id)) ids.add(node.id);
      }
      if (ids.size) this.previousPageNodes.set(key, ids);
    }
    this.abortReads();
    const markStale = <T>(loads: Readonly<Record<string, Load<T>>>) =>
      Object.fromEntries(Object.entries(loads).flatMap(([key, load]) => load.value === undefined
        ? [] : [[key, { status: 'loading', value: load.value, stale: true } as const]]));
    this.update({
      refresh: keep ? 'retain' : 'withhold',
      checkPath: this.snapshot.path.length > 0 ? true : undefined,
      hidePath: !keep && this.snapshot.path.length > 0 ? true : this.snapshot.hidePath,
      pages: keep ? markStale(pages) : {}, ancestors: dict(keep ? markStale(ancestors) : {}),
      locatedId: undefined,
      ...(!keep && this.snapshot.routeId != null ? { routeId: undefined } : {}),
    });
  }
  finishRefresh() {
    if (this.snapshot.refresh && this.requests.size === 0 && hierarchyReadOnline()) this.update({ refresh: undefined });
  }
  read = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  update(patch: Partial<HierarchySnapshot>) { this.snapshot = { ...this.snapshot, ...patch }; this.listeners.forEach(listener => listener()); }
  private page(key: string, value: Load<HierarchyPage>) { this.update({ pages: { ...this.snapshot.pages, [key]: value } }); }
  private ancestors(id: string, value: Load<HierarchyNode[]>) { this.update({ ancestors: Object.assign(dict(this.snapshot.ancestors), { [id]: value }) }); }
  private request<T>(key: string, run: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void, fail: (kind: Failure, response?: ApiResponse<unknown>) => void) {
    if (this.requests.has(key)) return;
    const controller = new AbortController();
    this.requests.set(key, controller);
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return run(controller.signal);
    }).then(value => {
      if (!controller.signal.aborted && this.requests.get(key) === controller) { this.requests.delete(key); apply(value); }
    }, error => {
      // An unrelated adapter AbortError is an ordinary failure. Only our signal supersedes this request.
      if (!controller.signal.aborted && this.requests.get(key) === controller) {
        this.requests.delete(key);
        if (isHierarchyFailure(error)) fail(error.kind, error.response);
        else fail('error');
      }
    }).finally(() => { if (this.requests.get(key) === controller) this.requests.delete(key); });
  }
  loadPage(source: HierarchySource, key: string, parentId: string | null, query: string | null, limit: number, more = false) {
    const old = this.snapshot.pages[key];
    if (!hierarchyReadOnline() || this.requests.has(key) || (more ? old?.status !== 'ready' : old !== undefined && !old.stale)) return;
    const cursor = more ? old?.value?.nextCursor : undefined;
    if (more && cursor === undefined) return;
    if (!more) this.cursors.set(key, new Set());
    if (!this.cursors.has(key)) this.cursors.set(key, new Set());
    this.page(key, { status: 'loading', value: old?.value, ...(old?.stale && { stale: true }) });
    const size = hierarchyLimit(limit);
    this.request(key, async signal => {
      let result: HierarchyPage;
      if (query === null) {
        result = await source.listChildren({ parentId, cursor, limit: size, signal });
      } else {
        if (!source.searchNodes) throw new TypeError('Hierarchy navigation search requires a search source');
        result = await source.searchNodes({ query, cursor, limit: size, signal });
      }
      checkHierarchyPageShape(result, { limit: size, cursor });
      return mergeHierarchyChain({ previous: more ? old?.value : undefined, result, cursor, seen: this.cursors.get(key) ?? new Set(), dedupe: true });
    }, value => {
      const previous = this.previousPageNodes.get(key);
      if (previous && value.nextCursor === undefined) {
        this.previousPageNodes.delete(key);
        const current = new Set(value.nodes.filter(node => node.hasChildren).map(node => node.id));
        const expanded = new Set([...this.snapshot.expanded].filter(id => !previous.has(id) || current.has(id)));
        this.update({ expanded, pages: { ...this.snapshot.pages, [key]: { status: 'ready', value } } });
      } else this.page(key, { status: 'ready', value });
    }, (kind, response) => this.page(key, { status: kind, response, value: more && kind === 'error' && response?.outcome !== 'forbidden' ? old?.value : undefined }));
  }
  loadAncestors(source: HierarchySource, id: string) {
    const old = this.snapshot.ancestors[id];
    if (!hierarchyReadOnline() || this.requests.has(ancestorKey(id)) || (old !== undefined && !old.stale)) return;
    this.ancestors(id, { status: 'loading', value: old?.value });
    this.request(ancestorKey(id), signal => source.resolveAncestors(id, signal), value => this.ancestors(id, { status: 'ready', value }), (kind, response) => this.ancestors(id, { status: kind, response }));
  }
  retryPage(key: string) { const pages = { ...this.snapshot.pages }; delete pages[key]; this.update({ pages }); }
  retryPages(keys: readonly string[]) { const pages = { ...this.snapshot.pages }; keys.forEach(key => { delete pages[key]; }); this.update({ pages }); }
  retryAncestors(id: string) { const ancestors = dict(this.snapshot.ancestors); delete ancestors[id]; this.update({ ancestors }); }
  /** Cancel superseded work, drop late completions, and make interrupted pages retryable on reopening. */
  retain(wanted: ReadonlySet<string>) {
    for (const [key, controller] of this.requests) {
      if (wanted.has(key)) continue;
      controller.abort(); this.requests.delete(key);
      if (key.startsWith('["ancestors",')) {
        const id = itemAt(JSON.parse(key) as string[], 1);
        if (this.snapshot.ancestors[id]?.status === 'loading') this.retryAncestors(id);
      } else if (this.snapshot.pages[key]?.status === 'loading') {
        const old = this.snapshot.pages[key].value;
        if (old) this.page(key, this.snapshot.refresh ? { status: 'loading', value: old, stale: true } : { status: 'ready', value: old });
        else this.retryPage(key);
      }
    }
  }
}
