import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Button, ToggleGroup, ToggleGroupItem } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { ScreenProps, TableParts } from './contracts';
import { ReadView } from './presentation';
import { VfDecisionBadges, VfReviewDrawer } from './VfReviewDrawer';
import { vfCopy as copy } from './VfReview.messages';
import { VF_EXCEPTIONS, type VfException, type VfFilter, type VfReview, type VfRow, type VfTarget } from './VfReview.types';

const VF_REVIEW_PAGE_SIZE = 25;
const filters = ['all', 'pending'] as const;

export function VfReviewPanel({ api, ui, target, itemId, roundSeq, attemptNo, ruleLabels, drawerAvailable, onItem, onOpenRule }: Pick<ScreenProps, 'api' | 'ui'> & {
  target: VfTarget; itemId: string; roundSeq: number; attemptNo?: number | undefined;
  ruleLabels: Record<string, string>; drawerAvailable: boolean; onItem(id: string): void; onOpenRule(id: string): void;
}) {
  const [entry, setEntry] = useState({ itemId, filter: itemId ? 'pending' as const : 'all' as const });
  const [exceptions, setExceptions] = useState<VfException[]>([]);
  const [cursors, setCursors] = useState<string[]>([]);
  if (entry.itemId !== itemId) {
    setEntry({ itemId, filter: itemId ? 'pending' : entry.filter });
    setExceptions([]);
    setCursors([]);
  }
  const { filter } = entry;
  const cursor = cursors.at(-1);
  const filtered = filter !== 'all' || exceptions.length > 0 || cursor !== undefined;
  const query = api.useRead<VfReview>('vfReviewItems', {
    ...target, limit: VF_REVIEW_PAGE_SIZE, filter, exceptions, ...(cursor ? { cursor } : {}),
  });
  useEffect(() => {
    if (cursor && query.status === 'error' && !query.denied) setCursors([]);
  }, [cursor, query.status, query.denied]);

  const opener = useRef<HTMLElement | null>(null);
  const updateItem = (id: string) => { setEntry({ itemId: id, filter }); onItem(id); };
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

  const setFilter = (value: VfFilter) => { setEntry({ itemId, filter: value }); setCursors([]); };
  const reset = () => { setFilter('all'); setExceptions([]); };
  const toggleException = (chip: VfException) => {
    setExceptions(old => old.includes(chip) ? old.filter(value => value !== chip) : [...old, chip]);
    setCursors([]);
  };
  const linked = !!itemId && drawerAvailable;
  if (query.status === 'error' || (query.status === 'done' && !query.data)) {
    return <ReadView query={query} empty={copy.notFound}>{() => null}</ReadView>;
  }
  return <div className="grid min-w-0 grid-cols-1 gap-3 break-keep" data-testid="vf-review-items">
    <ReadView query={query}>{data => {
      if (data.verdictRevision === null) return !linked ? <p role="status" className="text-sm text-text-secondary">{copy.noSnapshot}</p> : null;
      const { counts, nextCursor } = data;
      const pageControls = <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={copy.title}>
        <ToggleGroup type="single" appearance="filter" size="sm" aria-label={copy.queueStatus} value={filter} onValueChange={value => {
          const match = filters.find(option => option === value);
          if (match) setFilter(match);
        }}>
          {filters.map(key => <ToggleGroupItem key={key} value={key} appearance="selected-filter">{copy.filters[key]} <strong>{counts[key]}</strong></ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex flex-wrap items-center gap-1">
          {VF_EXCEPTIONS.map(key => <Button key={key} type="button" size="toolbar" variant={exceptions.includes(key) ? 'secondary' : 'ghost'} aria-pressed={exceptions.includes(key)} onClick={() => toggleException(key)}>
            {copy.filters[key]} <strong>{counts[key]}</strong>{exceptions.includes(key) ? <X className="size-3" aria-hidden /> : null}
          </Button>)}
        </div>
      </div>;
      return ui.table({ title: copy.title, rows: data.rows.map(row => ({ ...row, id: row.itemId })), columns, activeRowId: itemId, pageControls,
        emptyAction: filtered ? <Button size="toolbar" variant="secondary" onClick={reset}>{copy.filters.all}</Button> : null,
        pagination: <div className="flex items-center justify-end gap-2 text-xs">
          <span>{copy.page(cursors.length + 1)}</span>
          <Button type="button" variant="secondary" size="toolbar" disabled={!cursor} onClick={() => setCursors(old => old.slice(0, -1))}>{copy.previous}</Button>
          <Button type="button" variant="secondary" size="toolbar" disabled={!nextCursor} onClick={() => { if (nextCursor) setCursors(old => [...old, nextCursor]); }}>{copy.next}</Button>
        </div>,
        preferenceKey: 'log-lifecycle-vf-review', fill: true, filterKey: JSON.stringify([filter, exceptions, cursor]),
      });
    }}</ReadView>
    {linked ? <SelectedVfReview key={itemId} api={api} ui={ui} target={target} itemId={itemId} roundSeq={roundSeq} attemptNo={attemptNo}
      ruleLabels={ruleLabels} opener={opener} onClose={() => updateItem('')} onOpenRule={onOpenRule} /> : null}
  </div>;
}

/** A fresh protected read on every open. The list and its opener keep their own read identity. */
function SelectedVfReview({ api, ui, target, itemId, roundSeq, attemptNo, ruleLabels, opener, onClose, onOpenRule }: Pick<ScreenProps, 'api' | 'ui'> & {
  target: VfTarget; itemId: string; roundSeq: number; attemptNo?: number | undefined; ruleLabels: Record<string, string>;
  opener: RefObject<HTMLElement | null>; onClose(): void; onOpenRule(id: string): void;
}) {
  const query = api.useRead<VfReview>('vfReviewItems', { ...target, itemId, limit: 1 });
  return <ReadView query={query} empty={copy.notFound}>{({ selected }) => selected?.itemId !== itemId ?
    <p role="status" className="text-sm text-text-secondary">{copy.notFound}</p> : ui.drawer({
      id: itemId, title: copy.drawerTitle, subtitle: copy.drawerSubtitle(roundSeq, attemptNo), returnFocusRef: opener, requestClose: onClose,
      body: <VfReviewDrawer item={selected} ruleLabels={ruleLabels} onOpenRule={onOpenRule} />,
    })}</ReadView>;
}
