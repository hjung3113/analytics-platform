import { ADDRESS_STATE_KEY, buildQuery, ContractError, isAppRelativePath, isUuid, parseQuery, type Pair } from '@ap/contracts';
import { pathFor, type Registry } from '@ap/kernel';

const stagesByView = {
  verify: 'validate',
  diagnostics: 'validate',
  source: 'validate',
  discussion: 'review',
  history: 'validate',
  'vf-review': 'review',
  gate: 'review',
} as const;

export function isLegacyRoundView(view: string): view is keyof typeof stagesByView {
  return Object.hasOwn(stagesByView, view);
}

export function projectRoundAddress(roundId: string, view: keyof typeof stagesByView = 'verify') {
  return { round: roundId.toLowerCase(), stage: stagesByView[view], view };
}

type ReturnOrigin = { href: string; accepted: boolean; recorded?: boolean; revertedContext: readonly string[] };

export function acceptsRoundReturn(registry: Registry, value: string, scopeId: string | null, origin?: ReturnOrigin): boolean {
  const safe = registry.safeReturnTo(value);
  if (!safe || (origin && (!origin.accepted || origin.revertedContext.includes('scope')))) return false;
  const queryAt = safe.indexOf('?');
  // safeReturnTo rejects fragments and control characters. Preserve URL's removal of trailing ASCII spaces.
  let queryEnd = safe.length;
  while (safe[queryEnd - 1] === ' ') queryEnd--;
  const search = new URLSearchParams(queryAt < 0 ? '' : safe.slice(queryAt, queryEnd));
  if (search.has(ADDRESS_STATE_KEY)) return origin?.recorded === true && origin.href === safe;
  return search.get('scopeId') === scopeId;
}

/** Translate a resolved app-relative v1 address. Kernel resolves short addresses and the deployment base at its boundary. */
export function mapLegacyRoundAddress(registry: Registry, href: string, origin?: ReturnOrigin): string | null {
  const hashAt = href.indexOf('#');
  const address = hashAt < 0 ? href : href.slice(0, hashAt);
  const queryAt = address.indexOf('?');
  const pathname = queryAt < 0 ? address : address.slice(0, queryAt);
  if (!isAppRelativePath(pathname) || !registry.has('log-model-project')) return null;
  const route = registry.matchRoute(pathname);
  if (route?.menu.id !== 'log-model-round') return null;
  const { projectId, roundId } = route.params;
  if (!projectId || !isUuid(projectId) || !roundId || !isUuid(roundId)) return null;
  const destination = registry.menuById('log-model-project');
  let parsed: ReturnType<typeof parseQuery>;
  try {
    parsed = parseQuery(queryAt < 0 ? '' : address.slice(queryAt), route.menu.pageKeys, { repeated: route.menu.repeatedPageKeys });
  } catch (error) {
    if (error instanceof ContractError) return null;
    throw error;
  }
  if (parsed.extras.some(([key]) => key === ADDRESS_STATE_KEY)) return null;
  const state = new Map(parsed.page);
  const view = state.get('view') ?? (state.has('vfItem') && state.has('request') && state.has('attempt') ? 'vf-review' : 'verify');
  const page = parsed.page.filter(([key, value]) => {
    if (key === 'view') return false;
    if (key === 'tab' && (value === 'rounds' || value === 'history')) return false;
    if (key === 'page' && /^[1-9]\d{0,6}$/.test(value) && Number(value) <= 1000001) return false;
    if (key === 'returnTo') return acceptsRoundReturn(registry, value, parsed.global.scopeId, origin);
    return destination.pageKeys?.includes(key);
  });
  page.push(['round', roundId.toLowerCase()], ['stage', isLegacyRoundView(view) ? stagesByView[view] : 'validate'], ['view', view]);
  const expansion = parsed.extras.find(([key, value]) => key === 'expand' && value === '1');
  const extras: Pair[] = expansion ? [expansion] : [];
  return pathFor(destination, { projectId: projectId.toLowerCase() }) + buildQuery(parsed.global, page, extras) +
    (hashAt < 0 ? '' : href.slice(hashAt));
}
