import { checkHierarchyPageShape, mergeHierarchyChain } from './pagePolicy';
import { isHierarchyFailure, type ApiResponse, type HierarchyFailure, type HierarchyNode, type HierarchyPage, type HierarchySource } from '@ap/contracts';
import { itemAt } from '../itemAt';

const TAB_RETURN_MIN_AGE_MS = 30_000;

type Failure = HierarchyFailure['kind'];

function isRefusal(kind: Failure, response?: ApiResponse<unknown>) {
  return kind === 'forbidden' || kind === 'deleted' || response?.outcome === 'forbidden'
    || (response?.outcome === 'error' && (response.message === 'http_404' || response.message === 'not_found'));
}

function canKeepFailedRead(kind: Failure, response?: ApiResponse<unknown>) {
  return kind === 'error' && !isRefusal(kind, response)
    && (response === undefined || response.outcome === 'error' || response.outcome === 'timeout');
}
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
  private lastAcceptedReadAt: number | undefined;
  bindSource(source: HierarchySource) {
    if (this.source === source) return;
    this.source = source;
    this.lastAcceptedReadAt = undefined;
    this.abortReads();
    this.previousPageNodes.clear();
    this.update({ source, refresh: undefined, checkPath: undefined, hidePath: undefined, pages: {}, ancestors: dict({}), routeId: undefined, localBranchRouteId: undefined, locatedId: undefined, path: [], expanded: new Set(), query: '', readyQuery: '' });
  }
  constructor(readonly identity: string, private readonly canRead = () => true) {}
  private abortReads() {
    for (const controller of this.requests.values()) controller.abort();
    this.requests.clear();
    this.cursors.clear();
  }
  refresh(reason: 'retain' | 'withhold' | 'refusal' | 'tab-return') {
    if (reason === 'tab-return' && (this.requests.size > 0 || (this.lastAcceptedReadAt !== undefined
      && Date.now() - this.lastAcceptedReadAt < TAB_RETURN_MIN_AGE_MS))) return;
    const { refresh, pages, ancestors, routeId } = this.snapshot;
    if (reason === 'refusal' && refresh === 'withhold') return;
    const keep = (reason === 'retain' || reason === 'tab-return') && refresh !== 'withhold';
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
      ...(routeId != null && (!keep || !ancestors[routeId]) ? { routeId: undefined } : {}),
    });
  }
  finishRefresh() {
    if (this.snapshot.refresh && this.requests.size === 0 && this.canRead()) this.update({ refresh: undefined });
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
      if (!controller.signal.aborted && this.requests.get(key) === controller) {
        this.requests.delete(key);
        this.lastAcceptedReadAt = Date.now();
        apply(value);
      }
    }, error => {
      // An unrelated adapter AbortError is an ordinary failure. Only our signal supersedes this request.
      if (!controller.signal.aborted && this.requests.get(key) === controller) {
        this.requests.delete(key);
        this.lastAcceptedReadAt = Date.now();
        if (isHierarchyFailure(error)) fail(error.kind, error.response);
        else fail('error');
      }
    }).finally(() => { if (this.requests.get(key) === controller) this.requests.delete(key); });
  }
  loadPage(source: HierarchySource, key: string, parentId: string | null, query: string | null, limit: number, more = false) {
    const old = this.snapshot.pages[key];
    if (!this.canRead() || this.requests.has(key) || (more ? old?.status !== 'ready' : old !== undefined && !old.stale)) return;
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
      signal.throwIfAborted();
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
    }, (kind, response) => {
      const refused = isRefusal(kind, response);
      const keep = more ? kind === 'error' && !refused : old?.stale && canKeepFailedRead(kind, response);
      const failure = { status: kind, response, value: keep ? old?.value : undefined };
      if (query === null && refused) this.refuseChildren(key, parentId, failure, old?.value);
      else this.page(key, failure);
    });
  }
  private refuseChildren(key: string, parentId: string | null, failure: Omit<Load<HierarchyPage>, 'value'>, old?: HierarchyPage) {
    if (parentId === null) {
      this.abortReads();
      this.previousPageNodes.clear();
      this.update({ pages: { [key]: failure }, ancestors: dict({}), path: [], checkPath: undefined, hidePath: undefined });
      return;
    }

    const { pages: cachedPages, ancestors: cachedAncestors, path, routeId, locatedId } = this.snapshot;
    const pages: Record<string, Load<HierarchyPage>> = { ...cachedPages, [key]: failure };
    const ancestors = dict(cachedAncestors);
    const searchPages = Object.entries(cachedPages).filter(([pageKey]) => pageKey.startsWith('["search",'));
    // Search can reach a descendant even when its intermediate tree pages have never opened.
    // Collect those edges before dropping any of the evidence that identifies the branch.
    const children = new Map<string, Set<string>>();
    const roots = new Set(cachedPages[childrenKey(null)]?.value?.nodes.map(node => node.id));
    const connect = (parent: string | null | undefined, id: string) => {
      if (parent === null) roots.add(id);
      if (parent == null) return;
      const known = children.get(parent);
      if (known) known.add(id);
      else children.set(parent, new Set([id]));
    };
    const connectPath = (nodes: HierarchyNode[], leaf?: string) => {
      let parent: string | null = null;
      for (const node of nodes) {
        connect(parent, node.id);
        parent = node.id;
      }
      if (leaf !== undefined) connect(parent, leaf);
    };
    connectPath(path);
    for (const [id, load] of Object.entries(cachedAncestors)) {
      if (load.value) connectPath(load.value, id);
    }
    for (const [, load] of searchPages) {
      load.value?.nodes.forEach(node => connect(node.parentId, node.id));
    }
    const descendants = new Set([parentId]);
    for (const id of descendants) {
      const childKey = childrenKey(id);
      const page = id === parentId ? old : cachedPages[childKey]?.value;
      page?.nodes.forEach(node => descendants.add(node.id));
      this.previousPageNodes.get(childKey)?.forEach(child => descendants.add(child));
      children.get(id)?.forEach(child => descendants.add(child));
    }
    descendants.delete(parentId);

    // Keep search hits reachable from the root without entering the refused child list.
    const outside = new Set<string>();
    if (searchPages.some(([, load]) => load.value?.nodes.length)) {
      const confirm = (id: string) => {
        if (!descendants.has(id)) outside.add(id);
      };
      roots.forEach(confirm);
      for (const id of outside) {
        if (id === parentId) continue;
        cachedPages[childrenKey(id)]?.value?.nodes.forEach(node => confirm(node.id));
        children.get(id)?.forEach(confirm);
      }
    }

    const discard = (requestKey: string) => {
      this.requests.get(requestKey)?.abort();
      this.requests.delete(requestKey);
      this.cursors.delete(requestKey);
    };
    discard(key);
    this.previousPageNodes.delete(key);
    for (const id of descendants) {
      const childKey = childrenKey(id);
      delete pages[childKey];
      this.previousPageNodes.delete(childKey);
      discard(childKey);
      delete ancestors[id];
      discard(ancestorKey(id));
    }
    for (const [search, load] of searchPages) {
      if (!load.value && !this.requests.has(search)) continue;
      const nodes = load.value?.nodes.filter(node => {
        if (outside.has(node.id)) return true;
        delete ancestors[node.id];
        discard(ancestorKey(node.id));
        return false;
      });
      // Retire the entire search cursor chain, including unseen results.
      discard(search);
      if (nodes?.length) pages[search] = { status: 'loading', stale: true, value: { nodes } };
      else delete pages[search];
    }

    const refusedRoute = routeId != null && descendants.has(routeId);
    if (refusedRoute) ancestors[routeId] = failure;
    const branchEnd = path.findIndex(node => descendants.has(node.id));
    this.update({
      pages, ancestors,
      ...(branchEnd >= 0 ? { path: path.slice(0, branchEnd) } : {}),
      ...(refusedRoute ? { routeId: undefined, localBranchRouteId: routeId, checkPath: undefined, hidePath: undefined } : {}),
      ...(refusedRoute || (locatedId !== undefined && descendants.has(locatedId)) ? { locatedId: undefined } : {}),
    });
  }
  loadAncestors(source: HierarchySource, id: string) {
    const old = this.snapshot.ancestors[id];
    if (!this.canRead() || this.requests.has(ancestorKey(id)) || (old !== undefined && !old.stale)) return;
    this.ancestors(id, { status: 'loading', value: old?.value, ...(old?.stale && { stale: true }) });
    this.request(ancestorKey(id), signal => source.resolveAncestors(id, signal), value => this.ancestors(id, { status: 'ready', value }), (kind, response) => {
      const failure = { status: kind, response, value: old?.stale && canKeepFailedRead(kind, response) ? old.value : undefined };
      if (this.snapshot.routeId === id && isRefusal(kind, response)) {
        const ancestors = dict(this.snapshot.ancestors);
        ancestors[id] = failure;
        this.update({ ancestors, routeId: undefined, path: [], checkPath: undefined, hidePath: undefined, locatedId: undefined });
      } else this.ancestors(id, failure);
    });
  }
  retryPage(key: string) {
    const value = this.snapshot.pages[key]?.value;
    if (value) this.page(key, { status: 'loading', value, stale: true });
    else this.retryPages([key]);
  }
  retryPages(keys: readonly string[]) { const pages = { ...this.snapshot.pages }; keys.forEach(key => { delete pages[key]; }); this.update({ pages }); }
  retryAncestors(id: string) {
    const ancestors = dict(this.snapshot.ancestors);
    const old = ancestors[id];
    if (old?.value) ancestors[id] = { status: 'loading', value: old.value, stale: true };
    else delete ancestors[id];
    const retryingRoute = old?.value !== undefined && old.status === 'error' && this.snapshot.routeId === id;
    this.update({ ancestors, ...(retryingRoute ? { refresh: this.snapshot.refresh ?? 'retain', locatedId: undefined } : {}) });
  }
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
