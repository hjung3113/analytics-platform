import { OutcomeView } from '@ap/components';
import { commonMessages, itemMessages } from '../../messages';
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { isAppRelativePath } from '@ap/contracts';
import { useI18n, PlatformLink, usePlatform } from '@ap/kernel';
import { Button, Input, StatusBadge, useRowRemoval } from '@ap/ui';
import { ITEM_PUBLISH_PERMISSION, type ItemSubject } from '../../endpoints';
import { SpecSelect } from '../spec/SpecControls';
import { useSubjectPickerSpec } from './useSubjectData';
import { addPick, atSubjectLimit, buildPickerTree, pickId, removePick, searchPickerTree, setPickRelation, subjectChips, SUBJECT_LIMIT, SUBJECT_RELATION_LABEL, type PickerNode, type SubjectPick } from './subjectModel';

function SubjectText({ text, className }: { text: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null), [clipped, setClipped] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setClipped(node.scrollWidth > node.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node); window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [text]);
  return <span ref={ref} className={className} title={clipped ? text : undefined}>{text}</span>;
}

export function SubjectChips({ subjects }: { subjects: readonly ItemSubject[] | undefined }) {
  const { linkTo, location } = usePlatform();
  const { tx } = useI18n();
  const chips = subjectChips(subjects);
  // The detail body's «대상» section labels this list, so it carries no heading of its own.
  return chips.length === 0 ? <p className="text-sm text-text-muted">{tx(itemMessages.noTargets)}</p> : <ul className="grid gap-2">{chips.map(c => {
      const href = c.link ? linkTo(c.link.menuId, { params: c.link.params, page: c.link.page }) : null;
      // Raw module keys can contain #. A document link through the injected browser boundary (base path) preserves them when the SPA guard refuses them.
      return <li key={c.key} className="flex flex-wrap items-center gap-2 text-sm">
      {href ? isAppRelativePath(href) ? <PlatformLink href={href}>{c.modelName} · {c.label}</PlatformLink> : <a href={location.href(href)}>{c.modelName} · {c.label}</a> : <span>{c.modelName} · {c.label}</span>}
      <span className="text-xs text-text-secondary">{tx(c.relation)}</span><StatusBadge tone={c.tone}>{tx(c.state)}</StatusBadge>
    </li>; })}</ul>;
}
export function SubjectPicker({ modelId, picks, onChange, disabled = false, subjects }: { modelId: string; picks: SubjectPick[]; onChange: (picks: SubjectPick[]) => void; disabled?: boolean; subjects?: readonly ItemSubject[] }) {
  const { can } = usePlatform(), uid = useId();
  const { tx } = useI18n();
  const allowed = can(ITEM_PUBLISH_PERMISSION), query = useSubjectPickerSpec(modelId, allowed);
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  // Without a specification there is no search; the title of the list always stands.
  const listTitle = useRef<HTMLHeadingElement>(null);
  const removal = useRowRemoval({ get current() { return searchRef.current ?? listTitle.current; } });
  const response = query.response, data = response?.outcome === 'ok' ? response.data : null;
  const malformed = !!data && (!Array.isArray(data.modules) || !Array.isArray(data.events));
  const spec = malformed ? null : data;
  const deferredSearch = useDeferredValue(search);
  const fullTree = useMemo(() => buildPickerTree(spec), [spec]);
  const tree = useMemo(() => searchPickerTree(fullTree, deferredSearch), [fullTree, deferredSearch]), capped = atSubjectLimit(picks);
  const nodes = useMemo(() => {
    const map = new Map<string, PickerNode>();
    const visit = (branch: PickerNode[]) => branch.forEach(n => { map.set(`${n.kind}|${n.key}`, n); visit(n.children); });
    visit(fullTree); return map;
  }, [fullTree]);
  const matches = useMemo(() => {
    const count = (branch: PickerNode[]): number => branch.reduce((sum, n) => sum + Number(n.matched) + count(n.children), 0);
    return count(tree);
  }, [tree]);
  const branch = (nodes: PickerNode[]): React.ReactNode => <ul className="grid gap-1">{nodes.map(n => <li key={pickId({ ...n, relation: 'about' })} className="grid gap-1">
    <div className="flex min-h-8 items-center gap-2"><span className="text-sm">{n.kind === 'module' ? tx(itemMessages.module) : 'Event'} · {n.name}</span><span className="t-mono break-all text-text-secondary">{n.key}</span>
      {n.matched && <Button type="button" size="sm" variant="secondary" aria-label={`${n.kind === 'module' ? tx(itemMessages.module) : 'Event'} · ${n.name} ${tx(commonMessages.add)}`} disabled={disabled || capped || picks.some(p => pickId(p) === `${n.kind}|${n.key}`)} onClick={() => onChange(addPick(picks, n).picks)}>{tx(commonMessages.add)}</Button>}</div>
    {n.children.length > 0 && <div className="ml-3 border-l border-border-subtle pl-3">{branch(n.children)}</div>}
  </li>)}</ul>;
  return <section aria-label={tx(itemMessages.selectTargets)} className="grid gap-3 rounded-md border border-border-subtle p-3">
    <div className="flex items-center gap-3"><h3 className="text-sm font-semibold">{tx(itemMessages.selectTargets)}</h3><span role="status" className="text-xs text-text-secondary">{picks.length} / {SUBJECT_LIMIT}</span></div>
    <section aria-label={tx(itemMessages.selectedTargets(picks.length))} className="grid gap-2">
      <h4 ref={listTitle} tabIndex={-1} className="rounded-sm forced-focus-outline focus-visible:ring-2 focus-visible:ring-focus-ring text-sm font-semibold">{tx(itemMessages.selectedTargets(picks.length))}</h4>
      <ul className="grid gap-2">{picks.map(p => {
        const node = nodes.get(pickId(p)), subject = subjects?.find(s => s.targetKind === p.kind && s.targetKey === p.key);
        const gone = subject?.state === 'gone' || !!spec && !node;
        return <li key={pickId(p)} className="grid gap-1">
          <div className="grid grid-cols-[minmax(0,5rem)_auto_minmax(0,1fr)_minmax(0,8rem)_auto] items-center gap-1">
          <SubjectText text={p.key} className="t-mono min-w-0 truncate" /><StatusBadge tone="neutral">{p.kind === 'module' ? tx(itemMessages.module) : 'Event'}</StatusBadge><SubjectText text={node?.name ?? subject?.targetName ?? '—'} className="min-w-0 truncate text-sm" />
          <SpecSelect hideLabel label={`${p.key} ${tx(itemMessages.relationship)}`} value={p.relation} disabled={disabled || !allowed} options={Object.entries(SUBJECT_RELATION_LABEL).map(([value, label]) => ({ value, label: tx(label) }))} onChange={value => onChange(setPickRelation(picks, pickId(p), value === 'context' ? 'context' : 'about'))} />
          <Button ref={removal.control(pickId(p))} type="button" size="sm" variant="secondary" disabled={disabled || !allowed} aria-label={`${p.key} ${tx(itemMessages.remove)}`} onClick={() => onChange(removePick(picks, pickId(p)))}>{tx(itemMessages.remove)}</Button>
          </div>
          {gone && <p className="flex flex-wrap items-center gap-1 text-xs text-text-secondary"><StatusBadge tone="warning">{tx(commonMessages.targetGone)}</StatusBadge><span>{tx(itemMessages.removeMissingTarget)}</span></p>}
        </li>;
      })}</ul>
    </section>
    {!allowed ? <p role="status" className="text-sm text-text-secondary">{tx(itemMessages.targetPermission)}</p>
      : !modelId ? <p role="status" className="text-sm text-text-secondary">{tx(itemMessages.selectOwnerFirst)}</p>
      : !response ? <p role="status">{tx(itemMessages.loadingTargets)}</p>
      : malformed || response.outcome !== 'ok' ? <OutcomeView response={malformed ? { ...response, outcome: 'error', data: null } : response} onRetry={query.refetch} compact emptyText={tx(itemMessages.noReleasedSpec)}>{() => null}</OutcomeView>
      : !spec ? <p role="status" className="text-sm text-text-secondary">{tx(itemMessages.noReleasedSpec)}</p>
      : <><label htmlFor={`${uid}-search`} className="text-sm">{tx(itemMessages.searchTargets)}</label><Input ref={searchRef} id={`${uid}-search`} value={search} onChange={e => setSearch(e.target.value)} disabled={disabled} />
        <div className="max-h-64 overflow-auto">{tree.length ? branch(tree) : <p role="status" className="text-sm text-text-muted">{tx(itemMessages.noSearchResults)}</p>}</div></>}
    <p role="status" aria-live="polite" aria-label={tx(itemMessages.searchResultCount)} className="text-xs text-text-secondary">{spec ? tx(itemMessages.targetMatches(matches)) : ''}</p>
    {capped && <p role="status" className="text-xs text-text-secondary">{tx(itemMessages.targetLimit)}</p>}

  </section>;
}
