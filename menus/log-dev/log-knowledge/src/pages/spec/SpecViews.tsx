import { specMessages } from '../../messages';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { PanelRight, ChevronRight, ChevronDown } from 'lucide-react';
import { shortId, sortAndPage, type TableQuery } from '@ap/contracts';
import { useI18n, usePlatform } from '@ap/kernel';
import { DetailDrawer, PlatformDataTable, RowAction, type PlatformColumn } from '@ap/components';
import { Button, StatusBadge } from '@ap/ui';
import { SPEC_PUBLISH_PERMISSION, type ConceptMappingRow, type SpecChangeKind, type SpecChangeRow } from '../../endpoints';
import { eventIdentity, eventsOf, modulePath, modulesOf, targetOf, type Spec } from './specModel';
import type { ConceptCounts } from './conceptModel';
import { EventConceptProposer, EventRelatedItems } from './EventConcepts';
import { ChangeComparison } from './ChangeComparison';
export function ChangeMark({ kind }: { kind: SpecChangeKind }) {
  const { tx } = useI18n();
  return <StatusBadge tone={kind === 'added' ? 'info' : kind === 'removed' ? 'danger' : 'warning'}>{({ added: tx(specMessages.added), removed: tx(specMessages.removed), changed: tx(specMessages.changed), behavior: tx(specMessages.behaviorNote) })[kind]}</StatusBadge>;
}
const EVENT_COLUMN_SIZES = { ko: { concept: 190, changed: 150 }, en: { concept: 280, changed: 190 } } as const;

export function SpecBody({ spec, modelId, freshness, onOpenEvent, conceptCounts }: { spec: Spec; modelId: string; freshness: number; onOpenEvent: (identity: string) => void; conceptCounts?: Map<string, ConceptCounts> | undefined }) {
  const { text, tx, lang } = useI18n(), { pageParam, setPage } = usePlatform();
  const selected = pageParam('module') ?? '', [collapsed, setCollapsed] = useState(false), [closed, setClosed] = useState<Set<string>>(new Set());
  const treeAction = collapsed ? specMessages.expandModuleTree : specMessages.collapseModuleTree;
  const shortTreeAction = collapsed ? 'expandShort' : 'collapseShort';
  const treeActionName = tx(treeAction);
  const treeActionLabel = tx({ ko: treeAction.ko, en: text(shortTreeAction).en });
  const modules = modulesOf(spec), path = modulePath(spec, selected);
  const rows = useMemo(() => {
    const tree = modulesOf(spec), descendants = new Set<string>();
    const collect = (key: string) => { if (descendants.has(key)) return; descendants.add(key); tree.filter(m => m.parentKey === key).forEach(m => collect(m.moduleKey)); };
    if (selected) collect(selected);
    return eventsOf(spec).filter(e => !selected || descendants.has(e.moduleKey));
  }, [spec, selected]);
  const loadPage = useCallback(async (query: TableQuery) => ({ outcome: 'ok' as const, data: sortAndPage(rows, query), assessments: [], trust: null, correlationId: 'local-spec-table' }), [rows]);
  const open = onOpenEvent; // the screen's guarded transition: a dirty editor asks before it is replaced
  const columns: PlatformColumn<(typeof rows)[number]>[] = [
    { id: 'moduleKey', header: 'Module', size: 120, cell: e => <span className="t-mono">{e.moduleKey}</span> },
    { id: 'name', header: 'Event', size: 150, cell: e => <Button size="sm" variant="link" onClick={() => open(eventIdentity(e))}>{e.name}</Button> },
    { id: 'triggerRule', header: tx(specMessages.trigger), size: 180, cell: e => e.triggerRule ?? '—' },
    { id: 'concept', header: tx(specMessages.concepts), size: EVENT_COLUMN_SIZES[lang].concept, sortable: false, cell: e => <Button size="sm" variant="link" onClick={() => setPage({ tab: 'concept', event: eventIdentity(e), drawer: null, change: null })}>{conceptCounts ? tx(specMessages.eventProposalCount(conceptCounts.get(eventIdentity(e))?.proposed ?? 0)) : tx(specMessages.viewEventProposals)}</Button> },
    { id: 'changed', header: tx(specMessages.swChanges), size: EVENT_COLUMN_SIZES[lang].changed, sortable: false, cell: e => <div className="flex flex-wrap gap-1">{e.changed.length ? [...new Set(e.changed.map(m => m.changeKind))].map(kind => <ChangeMark key={kind} kind={kind} />) : tx(specMessages.modelBasis)}{e.needsRevalidation && <StatusBadge tone="warning">{tx(specMessages.needsRevalidation)}</StatusBadge>}</div> },
  ];
  function branch(parent: string | null, ancestors = new Set<string>()): React.ReactNode {
    return <ul className={parent === null ? 'grid gap-1' : 'ml-3 grid gap-1 border-l border-border-subtle pl-2'}>{modules.filter(m => m.parentKey === parent && !ancestors.has(m.moduleKey)).map(m => {
      const children = modules.some(c => c.parentKey === m.moduleKey), expanded = !closed.has(m.moduleKey);
      return <li key={m.moduleKey}><div className="flex min-h-8 items-center gap-1">
        {children && <Button size="icon-sm" variant="ghost" aria-label={`${m.name} ${expanded ? tx(specMessages.collapse) : tx(specMessages.expand)}`} aria-expanded={expanded} onClick={() => setClosed(current => { const next = new Set(current); if (expanded) next.add(m.moduleKey); else next.delete(m.moduleKey); return next; })}>{expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}</Button>}
        <Button size="sm" variant={selected === m.moduleKey ? 'secondary' : 'ghost'} aria-pressed={selected === m.moduleKey} onClick={() => setPage({ module: m.moduleKey })}>{m.name}</Button>
        {'changed' in m && m.changed.map(mark => <ChangeMark key={mark.changeId} kind={mark.changeKind} />)}
      </div>{children && expanded && branch(m.moduleKey, new Set([...ancestors, m.moduleKey]))}</li>;
    })}</ul>;
  }
  return <div className="grid min-w-0 gap-3">
    <div className={collapsed ? 'grid min-w-0 gap-3' : 'grid min-w-0 grid-cols-[minmax(9rem,1fr)_minmax(0,4fr)] items-start gap-3'}>
      <section className="min-w-0 rounded-md border border-border-subtle bg-surface-card">
        <header className="flex flex-wrap items-center gap-2 p-3">
          <p className="min-w-0 break-words text-sm text-text-secondary">{path.join(' / ') || tx(specMessages.allModules)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" aria-label={treeActionName === treeActionLabel ? undefined : treeActionName} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{treeActionLabel}</Button>
            {selected && <Button size="sm" variant="ghost" onClick={() => setPage({ module: null })}>{tx(specMessages.allModules)}</Button>}
          </div>
        </header>
        {!collapsed && <nav aria-label={tx(specMessages.moduleHierarchy)} className="min-w-0 overflow-x-auto border-t border-border-subtle p-3">{branch(null)}</nav>}
      </section>
      <div role="region" aria-label={tx(specMessages.eventTableRegion)} tabIndex={0} className="min-w-0 max-w-full overflow-x-auto">
      <PlatformDataTable title="Event" ariaLabel={tx(specMessages.specificationEvents)} columns={columns} getRowId={eventIdentity} loadPage={loadPage} pageSize={20} filterKey={`${modelId}:${spec.revision.id}:${pageParam('software')}:${selected}:${freshness}`} preferenceKey="log-spec-events"
        rowAction={(row, { compact }) => <RowAction compact={compact} icon={PanelRight} label={`${row.name} ${tx(specMessages.details)}`} text={tx(specMessages.detailsButton)} onClick={() => open(eventIdentity(row))} />} />
      </div>
    </div>
    {'effective' in spec && spec.effective && <>
      {spec.removed.map(c => <p key={c.changeId} className="flex min-h-8 items-center gap-2 text-sm"><ChangeMark kind="removed" /><span className="t-mono">{c.targetKey}</span>{c.needsRevalidation && tx(specMessages.needsRevalidation)}</p>)}
      {spec.stale.map(c => <p key={c.changeId} role="status" className="min-h-8 rounded-md bg-accent-warn-soft p-2 text-sm text-text-warning-label">{tx(specMessages.unappliedTarget)}: {c.targetKey} · {({ exists: tx(specMessages.targetAlreadyExists), gone: tx(specMessages.targetIsGone), before_mismatch: tx(specMessages.beforeValueDiffers), parent_missing: tx(specMessages.parentMissing), malformed: tx(specMessages.contentNeedsCorrection) })[c.reason]}{c.needsRevalidation && ` · ${tx(specMessages.needsRevalidation)}`}</p>)}
    </>}
  </div>;
}
/** Include Event/field changes and relations at either endpoint; decode escaped stable keys before matching. */
export function ConnectedChanges({ rows, spec, identity, onChange }: { rows: SpecChangeRow[]; spec: Spec; identity: string; onChange: (id: string) => void }) {
  const { tx } = useI18n(), event = eventsOf(spec).find(e => eventIdentity(e) === identity);
  const relevant = event ? rows.filter(row => {
    const target = targetOf(row);
    return 'sourceModule' in target
      ? target.sourceModule === event.moduleKey && target.sourceEvent === event.eventKey || target.targetModule === event.moduleKey && target.targetEvent === event.eventKey
      : 'event' in target && target.module === event.moduleKey && target.event === event.eventKey;
  }) : [];
  return relevant.length ? <div className="grid gap-3">{relevant.map(row => <article key={row.id} className="grid gap-2 border-b border-border-subtle pb-3">
    <div className="flex flex-wrap items-center gap-2"><span>{row.softwareLabel}{tx(specMessages.onward)}</span><ChangeMark kind={row.changeKind} />{row.needsRevalidation && <StatusBadge tone="warning">{tx(specMessages.needsRevalidation)}</StatusBadge>}{row.retiredAt && <StatusBadge tone="neutral">{tx(specMessages.retired)}</StatusBadge>}</div>
    <ChangeComparison row={row} />
    <Button size="sm" variant="link" onClick={() => onChange(row.id)} title={row.id}>{tx(specMessages.viewChange)}: {shortId(row.id)}</Button>
  </article>)}</div> : <p className="text-text-secondary">{tx(specMessages.noConnectedChanges)}</p>;
}
export function EventDrawer({ spec, identity, modelId, rows, count, reload, onClose, connectedChanges }: { spec: Spec; identity: string; modelId: string; rows: ConceptMappingRow[]; count: number | null; reload: () => void; onClose: () => void; connectedChanges: ReactNode }) {
  const { tx } = useI18n(), { setPage, can } = usePlatform(), e = eventsOf(spec).find(e => eventIdentity(e) === identity);
  const [proposing, setProposing] = useState(false), toggle = useRef<HTMLButtonElement>(null);
  const closeProposer = () => { setProposing(false); toggle.current?.focus(); };
  const fields = e && Array.isArray(e.fields) ? e.fields as { name: string; type: string; unit?: string | null; description: string; allowedValues?: string[] }[] : [];
  const relations = e ? spec.relations.filter(r => 'sourceModuleKey' in r ? r.sourceModuleKey === e.moduleKey && r.sourceEventKey === e.eventKey || r.targetModuleKey === e.moduleKey && r.targetEventKey === e.eventKey : r.sourceEventId === e.id || r.targetEventId === e.id) : [];
  return <DetailDrawer id={identity} title={e?.name ?? tx(specMessages.eventNotFound)} copyPage={e ? {} : null} onClose={onClose} footer={e && can(SPEC_PUBLISH_PERMISSION) ? <Button ref={toggle} size="sm" variant={proposing ? 'secondary' : 'primary'} aria-expanded={proposing} onClick={() => proposing ? closeProposer() : setProposing(true)}>{tx(specMessages.proposeConcept)}</Button> : undefined} tabs={[{ id: 'event', label: 'Event', content: e ? <div className="grid min-w-0 gap-4 text-sm">
    <div className="flex flex-wrap items-center gap-2"><span>{'origin' in e && e.origin === 'change' ? tx(specMessages.addedByAnSwChange) : tx(specMessages.modelBasis)} · r{spec.revision.revisionNo}</span>{[...new Set(e.changed.map(mark => mark.changeKind))].map(kind => <ChangeMark key={kind} kind={kind} />)}{e.needsRevalidation && <StatusBadge tone="warning">{tx(specMessages.needsRevalidation)}</StatusBadge>}</div>
    <section className="grid justify-items-start gap-2"><h3 className="font-semibold">{tx(specMessages.concepts)}</h3>{count === 0 ? <p>{tx(specMessages.noEventProposals)}</p> : <Button size="sm" variant="link" onClick={() => setPage({ tab: 'concept', event: identity, drawer: null, change: null })}>{count === null ? tx(specMessages.viewEventProposals) : tx(specMessages.eventProposalCount(count))}</Button>}</section>
    <EventConceptProposer key={`concept:${identity}`} modelId={modelId} identity={identity} rows={rows} reload={reload} open={proposing} onClose={closeProposer} />
    <EventRelatedItems key={`items:${identity}`} modelId={modelId} identity={identity} />
    <h3 className="font-semibold">{tx(specMessages.targetKey)}</h3>
    <p className="t-mono break-all">{e.moduleKey} / {e.eventKey}</p><p className="break-words">{tx(specMessages.trigger)}: {e.triggerRule ?? tx(specMessages.noTriggerIsRecorded)}</p><p className="break-words">{tx(specMessages.documentReference)}: {e.detailDocRef ?? tx(specMessages.noDocumentReferenceIsRecorded)}</p>
    <section aria-label={tx(specMessages.fields)} className="grid gap-2"><h3 className="font-semibold">{tx(specMessages.fields)}</h3>
      {fields.length ? fields.map(field => <dl key={field.name} className="grid gap-1 border-b border-border-subtle pb-2"><dt className="t-mono break-all">{field.name}</dt><dd className="break-words">{field.type} · {field.unit ?? tx(specMessages.noUnit)}</dd><dd className="break-words text-text-secondary">{field.description}</dd>{field.allowedValues && field.allowedValues.length > 0 && <dd className="break-words">{tx(specMessages.allowedValues)}: {field.allowedValues.join(', ')}</dd>}</dl>) : <p className="text-text-secondary">{tx(specMessages.noFieldsAreDefined)}</p>}
    </section>
    <section aria-label={tx(specMessages.relations)} className="grid gap-2"><h3 className="font-semibold">{tx(specMessages.relations)}</h3>
      {relations.length ? <ul>{relations.map((r, i) => <li key={r.id ?? i} className="min-h-8 break-words">{'sourceModuleKey' in r ? `${r.sourceModuleKey}/${r.sourceEventKey} → ${r.targetModuleKey}/${r.targetEventKey}` : <span title={`${r.sourceEventId} → ${r.targetEventId}`}>{`${spec.events.find(e => e.id === r.sourceEventId)?.name ?? shortId(r.sourceEventId)} → ${spec.events.find(e => e.id === r.targetEventId)?.name ?? shortId(r.targetEventId)}`}</span>} · {r.predicate} · {r.ruleRef ?? tx(specMessages.noReferenceRecorded)}{'changed' in r && r.changed.map(mark => <ChangeMark key={mark.changeId} kind={mark.changeKind} />)}{'needsRevalidation' in r && r.needsRevalidation && <StatusBadge tone="warning">{tx(specMessages.needsRevalidation)}</StatusBadge>}</li>)}</ul> : <p className="text-text-secondary">{tx(specMessages.noRelationsAreDefined)}</p>}
    </section>
    <section aria-label={tx(specMessages.connectedChanges)} className="grid gap-2"><h3 className="font-semibold">{tx(specMessages.connectedChanges)}</h3>{connectedChanges}</section>
  </div> : <p role="status">{tx(specMessages.targetAbsentFromEffectiveSpec)}</p> }]} />;
}
