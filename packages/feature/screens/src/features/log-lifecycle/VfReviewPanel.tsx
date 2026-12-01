import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Button, ToggleGroup, ToggleGroupItem } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { LifecycleApi, ReadState, ScreenProps, TableParts } from './contracts';
import { ReadView } from './presentation';
import { VfDecisionBadges, VfReviewDrawer } from './VfReviewDrawer';
import { vfCopy as copy } from './VfReview.messages';
import { VF_EXCEPTIONS, type VfException, type VfFilter, type VfOverview, type VfReview, type VfRow, type VfTarget } from './VfReview.types';

const VF_REVIEW_PAGE_SIZE = 25;
/** The server's answer to a cursor of another snapshot revision or filter (API doc §Screen queries); the only code that restarts at page one. */
const CURSOR_INVALID = 'cursor_invalid';
const filters = ['all', 'pending'] as const;

/** Why every VF surface of a target is withdrawn: a read of it was refused, or the whole target answered `ok/null`. */
export type VfBlock = 'denied' | 'hidden';
type Browse = { scope: string; itemId: string; filter: VfFilter; exceptions: VfException[]; cursors: string[] };
type Block = { scope: string; reason: VfBlock; answeredAt: number | null | undefined };
type Held = { scope: string; key: string; overview: VfOverview };

const startBrowse = (scope: string, itemId: string, filter: VfFilter): Browse => ({ scope, itemId, filter, exceptions: [], cursors: [] });
const browsing = (browse: Browse) => browse.filter !== 'all' || browse.exceptions.length > 0 || browse.cursors.length > 0;

export type VfReviewSource = ReturnType<typeof useVfReview>;

/**
 * The one VF read of a Round target (#3426 review 1). The table, the tab badge and the header and Gate summaries all draw this
 * read, so they always show the same snapshot revision. A refusal or a hidden target, from this read or from an item re-read
 * of the same target, withdraws every surface until this read answers again.
 */
export function useVfReview(api: LifecycleApi, target: VfTarget, { enabled, active, itemId }: { enabled: boolean; active: boolean; itemId: string }) {
  const scope = JSON.stringify(target);
  const [browse, setBrowse] = useState(() => startBrowse(scope, itemId, itemId ? 'pending' : 'all'));
  // Render-phase restarts: another target, a newly linked item (opens on «결정 필요»), or leaving the tab.
  if (browse.scope !== scope) setBrowse(startBrowse(scope, itemId, itemId ? 'pending' : 'all'));
  else if (browse.itemId !== itemId) setBrowse(startBrowse(scope, itemId, itemId ? 'pending' : browse.filter));
  else if (!active && browsing(browse)) setBrowse(startBrowse(scope, itemId, 'all'));
  const { filter, exceptions, cursors } = browse;
  const cursor = cursors.at(-1);
  const query = api.useRead<VfReview>('vfReviewItems', {
    ...target, limit: VF_REVIEW_PAGE_SIZE, filter, exceptions, ...(cursor ? { cursor } : {}),
  }, enabled);
  // Only an expired cursor restarts, once, at page one. A timeout, 429 or other failure keeps the page and its retry.
  if (cursor && query.status === 'error' && query.code === CURSOR_INVALID) setBrowse({ ...browse, cursors: [] });

  const [blockState, setBlockState] = useState<Block | null>(null);
  const answeredAt = query.completedAt;
  const reported = blockState?.scope === scope && blockState.answeredAt === answeredAt ? blockState.reason : null;
  const blocked = withdrawal(query) ?? reported;
  const block = useCallback((reason: VfBlock) => setBlockState(old =>
    old?.scope === scope && old.reason === reason && old.answeredAt === answeredAt ? old : { scope, reason, answeredAt }), [scope, answeredAt]);

  // A page or filter change keeps the last answered revision on the badge and summaries while it loads; any failure, refusal
  // or hidden target drops it, so no count outlives the answer it came from.
  const [held, setHeld] = useState<Held | null>(null);
  const answered = query.status === 'done' && query.data?.verdictRevision && !blocked ? {
    verdictRevision: query.data.verdictRevision, counts: query.data.counts, updateNeeded: query.data.followups.updateNeeded,
  } : null;
  const next: Held | null = query.status === 'loading' && !blocked ? held : answered && { scope, key: JSON.stringify(answered), overview: answered };
  if (next?.key !== held?.key || next?.scope !== held?.scope) setHeld(next);
  const overview = enabled && next?.scope === scope ? next.overview : null;

  const setFilter = (value: VfFilter) => setBrowse({ ...browse, filter: value, cursors: [] });
  return {
    query, overview, blocked, block, filter, exceptions, page: cursors.length + 1, hasPrevious: cursor !== undefined,
    filtered: browsing(browse),
    setFilter,
    toggleException: (chip: VfException) => setBrowse({
      ...browse, cursors: [], exceptions: exceptions.includes(chip) ? exceptions.filter(value => value !== chip) : [...exceptions, chip],
    }),
    reset: () => setBrowse({ ...browse, filter: 'all', exceptions: [], cursors: [] }),
    previous: () => setBrowse({ ...browse, cursors: cursors.slice(0, -1) }),
    next: (nextCursor: string) => setBrowse({ ...browse, cursors: [...cursors, nextCursor] }),
    /** Opening or closing an item from the table keeps the browse; only a linked item arriving by URL restarts it. */
    select: (id: string) => setBrowse({ ...browse, itemId: id }),
  };
}

export function VfReviewPanel({ api, ui, source, target, itemId, roundSeq, attemptNo, ruleLabels, drawerAvailable, onItem, onOpenRule }: Pick<ScreenProps, 'api' | 'ui'> & {
  source: VfReviewSource; target: VfTarget; itemId: string; roundSeq: number; attemptNo?: number | undefined;
  ruleLabels: Record<string, string>; drawerAvailable: boolean; onItem(id: string): void; onOpenRule(id: string): void;
}) {
  const { query, blocked, filter, exceptions } = source;
  const opener = useRef<HTMLElement | null>(null);
  const updateItem = (id: string) => { source.select(id); onItem(id); };
  const openItem = (id: string, trigger: HTMLElement) => { opener.current = trigger; updateItem(id); };
  const handler = useRef(openItem);
  useLayoutEffect(() => { handler.current = openItem; });
  const columns = useMemo<TableParts<VfRow & { id: string }>['columns']>(() => [
    { id: 'item', header: copy.item, size: 210, sortable: false, cell: row => <Button type="button" variant="link" size="toolbar" className="h-auto justify-start whitespace-normal text-left" onClick={event => handler.current(row.itemId, event.currentTarget)}><span className="break-all font-mono text-xs">{row.itemId}</span></Button> },
    { id: 'decision', header: copy.decision, size: 250, sortable: false, cell: row => <VfDecisionBadges item={row} /> },
    { id: 'kind', header: copy.kind, size: 96, sortable: false, cell: row => copy.kindLabel[row.reviewKind] },
    { id: 'actor', header: copy.decidedBy, size: 90, sortable: false, cell: row => (row.currentDecision ?? row.previousDecision)?.actor.displayName || '—' },
    { id: 'at', header: copy.decidedAt, size: 156, sortable: false, cell: row => <FeatureTimestamp at={(row.currentDecision ?? row.previousDecision)?.recordedAt} notation="list" /> },
  ], []);

  if (blocked) return <VfWithdrawn reason={blocked} retry={query.retry} />;
  if (query.status === 'error') return <ReadView query={query}>{() => null}</ReadView>;
  const linked = !!itemId && drawerAvailable;
  return <div className="grid min-w-0 grid-cols-1 gap-3 break-keep" data-testid="vf-review-items">
    <ReadView query={query}>{data => {
      if (data.verdictRevision === null) return !linked ? <p role="status" className="text-sm text-text-secondary">{copy.noSnapshot}</p> : null;
      const { counts, nextCursor } = data;
      const pageControls = <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={copy.title}>
        <ToggleGroup type="single" appearance="filter" size="sm" aria-label={copy.queueStatus} value={filter} onValueChange={value => {
          const match = filters.find(option => option === value);
          if (match) source.setFilter(match);
        }}>
          {filters.map(key => <ToggleGroupItem key={key} value={key} appearance="selected-filter">{copy.filters[key]} <strong>{counts[key]}</strong></ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex flex-wrap items-center gap-1">
          {VF_EXCEPTIONS.map(key => <Button key={key} type="button" size="toolbar" variant={exceptions.includes(key) ? 'secondary' : 'ghost'} aria-pressed={exceptions.includes(key)} onClick={() => source.toggleException(key)}>
            {copy.filters[key]} <strong>{counts[key]}</strong>{exceptions.includes(key) ? <X className="size-3" aria-hidden /> : null}
          </Button>)}
        </div>
      </div>;
      return ui.table({ title: copy.title, rows: data.rows.map(row => ({ ...row, id: row.itemId })), columns, activeRowId: itemId, pageControls,
        emptyAction: source.filtered ? <Button size="toolbar" variant="secondary" onClick={source.reset}>{copy.filters.all}</Button> : null,
        pagination: <div className="flex items-center justify-end gap-2 text-xs">
          <span>{copy.page(source.page)}</span>
          <Button type="button" variant="secondary" size="toolbar" disabled={!source.hasPrevious} onClick={source.previous}>{copy.previous}</Button>
          <Button type="button" variant="secondary" size="toolbar" disabled={!nextCursor} onClick={() => { if (nextCursor) source.next(nextCursor); }}>{copy.next}</Button>
        </div>,
        preferenceKey: 'log-lifecycle-vf-review', fill: true, filterKey: JSON.stringify([filter, exceptions, source.page]),
      });
    }}</ReadView>
    {linked ? <SelectedVfReview key={itemId} api={api} ui={ui} target={target} itemId={itemId} roundSeq={roundSeq} attemptNo={attemptNo}
      ruleLabels={ruleLabels} opener={opener} onClose={() => updateItem('')} onOpenRule={onOpenRule} onBlocked={source.block} /> : null}
  </div>;
}

/** Nothing read earlier for this target stays on screen; only a new answer of the target's read brings the tab back. */
function VfWithdrawn({ reason, retry }: { reason: VfBlock; retry(): void }) {
  if (reason === 'denied') return <ReadView query={{ status: 'error', denied: true, data: null, retry }}>{() => null}</ReadView>;
  return <div className="grid justify-items-start gap-2">
    <p role="status" className="text-sm text-text-secondary">{copy.notFound}</p>
    <Button type="button" variant="secondary" size="toolbar" onClick={retry}>{copy.retry}</Button>
  </div>;
}

/** A fresh protected read on every open. A refusal or a hidden target here withdraws the whole target, not just the drawer. */
function SelectedVfReview({ api, ui, target, itemId, roundSeq, attemptNo, ruleLabels, opener, onClose, onOpenRule, onBlocked }: Pick<ScreenProps, 'api' | 'ui'> & {
  target: VfTarget; itemId: string; roundSeq: number; attemptNo?: number | undefined; ruleLabels: Record<string, string>;
  opener: RefObject<HTMLElement | null>; onClose(): void; onOpenRule(id: string): void; onBlocked(reason: VfBlock): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', { ...target, itemId, limit: 1 });
  const blocked = withdrawal(query);
  useEffect(() => { if (blocked) onBlocked(blocked); }, [blocked, onBlocked]);
  if (blocked) return null;
  return <ReadView query={query} empty={copy.notFound}>{({ selected }) => selected?.itemId !== itemId ?
    <p role="status" className="text-sm text-text-secondary">{copy.notFound}</p> : ui.drawer({
      id: itemId, title: copy.drawerTitle, subtitle: copy.drawerSubtitle(roundSeq, attemptNo), returnFocusRef: opener, requestClose: onClose,
      body: <VfReviewDrawer item={selected} ruleLabels={ruleLabels} onOpenRule={onOpenRule} />,
    })}</ReadView>;
}

/** `ok` with a body and `selected: null` is one missing item; `ok/null` hides the whole target (API doc §Screen queries). */
function withdrawal(query: ReadState<VfReview>): VfBlock | null {
  if (query.denied) return 'denied';
  return query.status === 'done' && !query.data ? 'hidden' : null;
}
