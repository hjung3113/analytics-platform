import { shortId, type FieldError } from '@ap/contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { formatListTime, PlatformLink, useI18n, useMenuAction, useMenuQuery, usePlatform } from '@ap/kernel';
import { OutcomeView, QueryView } from '@ap/components';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FieldLabel, FormField, useValidatedSubmit, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, useDetachFocusFallback } from '@ap/ui';
import {
  linkTopView, modelTopViewEndpoint, topViewRevisionOptionsEndpoint, unlinkTopView,
  type ModelTopViewData, type TopViewLinkItem, type TopViewSoftwareOption,
} from '../../endpoints';
import { modelTopView } from '../../model-topview-slot';
import { EmptyNote } from './ProfileParts';
import { commonMessages as k, modelsMessages as m } from '../../messages';
import { START_DEFAULT, linkFieldErrors, shortRevision, startLabel } from './topViewModel';
import { withFieldsSummary } from '../fieldRejection';

type LinkRejection = { kind: 'conflict' | 'failed' } | { kind: 'invalid'; fields: readonly FieldError[]; hideRevision?: boolean };

const STUDIO_MENU_ID = 'eqv-studio';
const revisionKey = (r: { layoutId: string; revision: string }) => `${r.layoutId}|${r.revision}`;

function StudioLink({ layoutId, revision }: { layoutId: string; revision: string }) {
  const { resolveLink } = usePlatform();
  const { tx } = useI18n();
  // An assembly without the studio resolves to `none` (06 §22): no link. No permission ⇒ no link.
  const link = resolveLink(STUDIO_MENU_ID, { page: { layout: layoutId, revision } });
  if (link.kind !== 'link' || !link.allowed) return null;
  return <Button asChild size="toolbar" variant="secondary"><PlatformLink href={link.href}>{tx(m.openInStudio)}</PlatformLink></Button>;
}

function Drawing({ data }: { data: ModelTopViewData }) {
  const View = modelTopView();
  const { tx } = useI18n();
  const resolved = data.resolved;
  if (!resolved) return null;
  return View
    ? <div data-testid="model-topview-slot"><View layoutId={resolved.layoutId} revision={resolved.revision} document={resolved.document} /></div>
    : <p className="break-keep rounded-md border border-border-subtle bg-surface-sunken px-3 py-4 text-sm text-text-secondary">{tx(m.topViewUnavailable)}</p>;
}

/** The pickers' SW choices, newest release first (the server answers them oldest first); both pickers use this one list. */
type Software = readonly TopViewSoftwareOption[];
const newestFirst = (options: Software): Software => [...options].reverse();

function LinkDialog({ modelId, software, links, onClose, onDone }: { modelId: string; software: Software; links: TopViewLinkItem[]; onClose: () => void; onDone: () => void }) {
  const { toast } = usePlatform();
  const { t, tx, lang } = useI18n();
  const options = useMenuQuery(topViewRevisionOptionsEndpoint, {});
  const link = useMenuAction(linkTopView);
  const [pick, setPick] = useState('');
  const [start, setStart] = useState(START_DEFAULT);
  const [rejection, setRejection] = useState<LinkRejection | null>(null);
  const uid = useId();
  const rows = options.response?.outcome === 'ok' ? (options.response.data?.rows ?? []) : [];
  // An untouched picker must not submit: look the pick up by identity, never index with an empty string.
  const rowOf = (key: string) => (key === '' ? undefined : rows.find(r => revisionKey(r) === key));
  // #2574: the SDK validator blocks the submit and focuses the invalid picker once its `aria-invalid` has rendered.
  const pickCheck = useValidatedSubmit<{ pick: string }>({
    validate: values => (rowOf(values.pick) ? {} : { pick: tx(m.pickRevision) }),
    onValid: values => { const row = rowOf(values.pick); if (row) send(row); },
  });
  let errors: Record<string, string | undefined> = {};
  if (rejection?.kind === 'invalid') errors = withFieldsSummary(linkFieldErrors(rejection.fields, lang), [], lang);
  else if (rejection) errors = { form: tx(rejection.kind === 'conflict' ? m.topViewConflict : m.saveFailedPeriod) };
  if (rejection?.kind === 'invalid' && rejection.hideRevision) delete errors['revision'];
  if (pickCheck.errors.pick) errors['revision'] = tx(m.pickRevision);
  // Field errors are their pickers' descriptions, not live alerts: `errorId` ties each one to its trigger.
  const errorId = (field: string) => (errors[field] ? `${uid}-${field}-error` : undefined);
  const fromSoftwareId = start === START_DEFAULT ? null : start;
  const existing = links.find(l => l.fromSoftwareId === fromSoftwareId);
  const send = (row: (typeof rows)[number]) => {
    void link.run({ modelId, fromSoftwareId, layoutId: row.layoutId, revision: row.revision }, { expectedVersion: existing ? existing.version : '0' }).then(res => {
      if (res.outcome === 'ok') { toast(tx(m.topViewLinked)); onDone(); onClose(); return; }
      if (res.outcome === 'conflict') { onDone(); setRejection({ kind: 'conflict' }); return; }
      // A rejection mapped onto a picker is announced once, by the form line.
      if (res.outcome === 'invalid') { setRejection({ kind: 'invalid', fields: res.fieldErrors }); return; }
      setRejection({ kind: 'failed' });
    }).catch(() => undefined);
  };
  return <Dialog open onOpenChange={open => { if (!open && !link.pending) onClose(); }}>
    <DialogContent closeLabel={t('close')}>
      <DialogHeader><DialogTitle>{tx(m.topViewLinkTitle)}</DialogTitle><DialogDescription className="break-keep">{tx(m.topViewLinkHelp)}</DialogDescription></DialogHeader>
      {/* Each submit clears the last answer first, so a repeated identical rejection mounts its alert again. */}
      <form noValidate className="contents" onSubmit={event => { if (link.pending) { event.preventDefault(); return; } setRejection(null); pickCheck.handleSubmit({ pick })(event); }}>
      <div className="grid gap-4 break-keep">
        <div className="grid content-start gap-1.5"><FieldLabel htmlFor="topview-revision">Revision</FieldLabel>
          <Select value={pick} onValueChange={value => { setPick(value); pickCheck.clearError('pick'); setRejection(prev => prev?.kind === 'invalid' ? { ...prev, hideRevision: true } : prev); }}><SelectTrigger id="topview-revision" appearance="field" aria-invalid={errors['revision'] !== undefined} aria-describedby={errorId('revision')}><SelectValue placeholder={tx(m.pickPublished)} /></SelectTrigger>
            <SelectContent>{rows.map(r => <SelectItem key={revisionKey(r)} value={revisionKey(r)}><span className="t-mono" title={r.layoutId}>{shortId(r.layoutId)}</span>{' · '}<span className="t-mono" title={r.revision}>{shortRevision(r.revision)}</span>{` · ${formatListTime(r.publishedAt)}`}</SelectItem>)}</SelectContent></Select>
          {!options.response && <p role="status" className="text-xs text-text-muted">{tx(m.revisionLoading)}</p>}
          {options.response?.outcome === 'ok' && rows.length === 0 && <p className="text-xs text-text-muted">{tx(m.noRevision)}</p>}
          {options.response && <OutcomeView response={options.response} onRetry={options.refetch} compact emptyText={tx(m.noRevision)}>{() => null}</OutcomeView>}
          {errors['revision'] && <p id={errorId('revision')} className="text-xs text-text-danger-label">{errors['revision']}</p>}
        </div>
        <FormField id="topview-start" label={tx(m.startSw)} error={errors['fromSoftwareId']}>
          {control => <Select value={start} onValueChange={setStart}><SelectTrigger {...control} appearance="field"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value={START_DEFAULT}>{tx(m.modelDefault)}</SelectItem>{software.map(s => <SelectItem key={s.softwareId} value={s.softwareId}>{s.version}</SelectItem>)}</SelectContent></Select>}
        </FormField>
        {existing && <p className="break-keep rounded-md border border-border-subtle bg-surface-sunken p-3 text-xs text-text-secondary">{tx(m.replaceLead(startLabel(existing.fromSoftwareVersion, lang)))}<span className="font-mono break-all">{existing.layoutId}</span>{tx(m.replaceTail(startLabel(existing.fromSoftwareVersion, lang)))}</p>}
        {errors['form'] && <p role="alert" className="break-keep text-xs text-text-danger-label">{errors['form']}</p>}
      </div>
      <DialogFooter><Button type="button" size="toolbar" variant="secondary" disabled={link.pending} onClick={onClose}>{t('cancel')}</Button><Button type="submit" size="toolbar" disabled={link.pending}>{link.pending ? tx(k.saving) : tx(m.link)}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function UnlinkDialog({ modelId, item, onClose, onDone, onUnlinked }: { modelId: string; item: TopViewLinkItem; onClose: () => void; onDone: () => void; onUnlinked: () => void }) {
  const { toast } = usePlatform();
  const { t, tx, lang } = useI18n();
  const unlink = useMenuAction(unlinkTopView);
  const succeeded = useRef(false);
  const confirm = () => {
    void unlink.run({ modelId, fromSoftwareId: item.fromSoftwareId }, { expectedVersion: item.version }).then(res => {
      if (res.outcome === 'ok') { succeeded.current = true; onUnlinked(); toast(tx(m.topViewUnlinked)); }
      else if (res.outcome === 'conflict') toast(tx(k.changedFirst), { tone: 'warning', detail: tx(m.reloadAndRetry) });
      else toast(tx(m.unlinkFailed), { tone: 'danger' });
      onDone(); onClose();
    }).catch(() => onClose());
  };
  return <AlertDialog open onOpenChange={open => { if (!open && !unlink.pending) onClose(); }}>
    {/* After a successful unlink the trigger row is gone: the list moves focus itself, so the dialog must not. */}
    <AlertDialogContent onCloseAutoFocus={e => { if (succeeded.current) e.preventDefault(); }}>
      <AlertDialogHeader><AlertDialogTitle>{startLabel(item.fromSoftwareVersion, lang)}{tx(m.unlinkQuestion)}</AlertDialogTitle>
        <AlertDialogDescription className="break-keep">{tx(m.unlinkLead)}<span className="font-mono break-all">{item.layoutId}</span>{tx(m.unlinkTail)}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><Button asChild size="toolbar" variant="secondary"><AlertDialogCancel disabled={unlink.pending}>{t('cancel')}</AlertDialogCancel></Button><Button type="button" size="toolbar" disabled={unlink.pending} onClick={confirm}>{unlink.pending ? tx(m.unlinking) : tx(m.unlink)}</Button></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

function ManagerLinks({ modelId, software, links, onDone }: { modelId: string; software: Software; links: TopViewLinkItem[]; onDone: () => void }) {
  const [linking, setLinking] = useState(false);
  const { tx, lang } = useI18n();
  const [unlinking, setUnlinking] = useState<TopViewLinkItem | null>(null);
  // Focus after an unlink: the nearest remaining 해제 button (next, else previous), else the 연결 button; set once the list no longer holds the row.
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const [focusAfter, setFocusAfter] = useState<{ removed: string; to: string | null } | null>(null);
  useEffect(() => {
    if (!focusAfter || links.some(l => l.linkId === focusAfter.removed)) return;
    const target = (focusAfter.to ? buttons.current.get(focusAfter.to) : null) ?? addButton.current;
    // The refresh may finish after the user has focused another control.
    if (target && target.ownerDocument.activeElement === target.ownerDocument.body) target.focus();
    setFocusAfter(null);
  }, [links, focusAfter]);
  const afterUnlink = (item: TopViewLinkItem) => {
    const at = links.findIndex(l => l.linkId === item.linkId);
    setFocusAfter({ removed: item.linkId, to: (links[at + 1] ?? links[at - 1])?.linkId ?? null });
  };
  return <div className="grid gap-1 border-t border-border-subtle pt-2">
    <div className="flex items-center justify-between gap-2"><h3 className="break-keep text-xs font-semibold text-text-secondary">{tx(m.linkList)}</h3><Button ref={addButton} type="button" size="toolbar" variant="secondary" onClick={() => setLinking(true)}>{tx(m.topViewLinkTitle)}</Button></div>
    {links.length === 0 ? <p className="break-keep py-1 text-xs text-text-muted">{tx(m.noLinks)}</p> : <ul>
      {links.map(l => <li key={l.linkId} className="flex min-h-8 items-center justify-between gap-3 border-b border-border-subtle py-1 last:border-b-0">
        <span className="min-w-0 break-keep text-xs text-text-secondary"><span className="font-medium text-text-primary">{startLabel(l.fromSoftwareVersion, lang)}</span>{' · Layout '}<span className="font-mono break-all" title={l.layoutId}>{shortId(l.layoutId)}</span>{' · '}<span className="font-mono" title={l.revision}>{shortRevision(l.revision)}</span></span>
        <Button ref={node => { if (node) buttons.current.set(l.linkId, node); else buttons.current.delete(l.linkId); }} type="button" size="toolbar" variant="secondary" className="shrink-0" onClick={() => setUnlinking(l)}>{tx(m.unlink)}</Button>
      </li>)}
    </ul>}
    {linking && <LinkDialog modelId={modelId} software={software} links={links} onClose={() => setLinking(false)} onDone={onDone} />}
    {unlinking && <UnlinkDialog modelId={modelId} item={unlinking} onClose={() => setUnlinking(null)} onDone={onDone} onUnlinked={() => afterUnlink(unlinking)} />}
  </div>;
}

/** The model profile's Top View section (#1656): the pointer that applies to a chosen SW version, the read-only drawing from the app-injected slot, the Studio link, and for catalog managers the link list. */
export function TopViewSection({ modelId, canEdit }: { modelId: string; canEdit: boolean }) {
  const { revision, scope: { scopeId }, user } = usePlatform();
  const ownerKey = `${revision}:${user.id}:${scopeId ?? ''}:${modelId}`;
  const [selection, setSelection] = useState<{ ownerKey: string; softwareId: string }>({ ownerKey, softwareId: '' });
  const softwareId = selection.ownerKey === ownerKey ? selection.softwareId : '';
  if (selection.ownerKey !== ownerKey) setSelection({ ownerKey, softwareId: '' });
  const { tx, lang } = useI18n();
  const query = useMenuQuery(modelTopViewEndpoint, softwareId ? { modelId, softwareId } : { modelId });
  const answer = query.response?.outcome === 'ok' ? query.response.data : null;
  const gateClosed = query.status === 'idle' || query.missing.length > 0 || query.cancelled === true;
  const terminalNonAnswer = query.status === 'done' && !answer;
  const shouldDropRemembered = gateClosed || terminalNonAnswer;
  const [known, setKnown] = useState<{ ownerKey: string; software: Software; targetId: string }>({ ownerKey, software: [], targetId: '' });
  const currentKnown = known.ownerKey === ownerKey ? known : { ownerKey, software: [], targetId: '' };
  if (currentKnown !== known) setKnown(currentKnown);
  const answerSoftware = answer ? newestFirst(answer.softwareOptions) : null;
  const answerTargetId = answer?.target?.softwareId ?? '';
  if (shouldDropRemembered) {
    if (currentKnown.software.length > 0 || currentKnown.targetId !== '') {
      setKnown({ ownerKey, software: [], targetId: '' });
    }
    if (softwareId !== '') {
      setSelection({ ownerKey, softwareId: '' });
    }
  } else if (answer && answerSoftware && (
    currentKnown.targetId !== answerTargetId
    || currentKnown.software.length !== answerSoftware.length
    || currentKnown.software.some((entry, index) => entry.softwareId !== answerSoftware[index]?.softwareId || entry.version !== answerSoftware[index]?.version)
  )) {
    setKnown({ ownerKey, software: answerSoftware, targetId: answerTargetId });
  }
  const readingPick = !shouldDropRemembered && softwareId !== '' && (query.status === 'loading' || query.status === 'refreshing');
  const software = answerSoftware ?? (readingPick ? currentKnown.software : []);
  const shown = answer ? (softwareId || answerTargetId) : (readingPick ? softwareId : '');
  const resolved = answer?.resolved ?? null;
  const hasHeader = !!resolved || software.length > 0;
  const regionRef = useRef<HTMLDivElement>(null);
  const watchRegion = useDetachFocusFallback(() => {
    regionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  return <div ref={node => { regionRef.current = node; watchRegion(node); }} aria-label="Top View" tabIndex={-1} className="grid gap-3 outline-none">
    {hasHeader && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      {resolved && <p className="min-w-0 break-keep text-sm text-text-primary">{`${tx(m.applied)}${startLabel(resolved.fromSoftwareVersion, lang)} · Layout `}<span className="t-mono break-all" title={resolved.layoutId}>{shortId(resolved.layoutId)}</span>{' · Revision '}<span className="t-mono" title={resolved.revision}>{shortRevision(resolved.revision)}</span></p>}
      <div className="flex shrink-0 items-center gap-2">
        {/* The SW choice stays in every state (linked, unlinked, Revision unavailable): it is the way back to another SW. */}
        {software.length > 0 && <div className="flex items-center gap-1.5"><span id="topview-base-sw" className="whitespace-nowrap break-keep text-xs text-text-secondary">{tx(m.baseSw)}</span>
          <Select value={shown} onValueChange={next => setSelection({ ownerKey, softwareId: next })}><SelectTrigger density="compact" className="w-auto min-w-20" aria-labelledby="topview-base-sw"><SelectValue /></SelectTrigger>
            <SelectContent>{software.map(s => <SelectItem key={s.softwareId} value={s.softwareId}>{s.version}</SelectItem>)}</SelectContent></Select></div>}
        {resolved && <StudioLink layoutId={resolved.layoutId} revision={resolved.revision} />}
      </div>
    </div>}
    <QueryView widgetName="Top View" query={query}>{data => {
      if (!data) return <EmptyNote text={tx(k.notFoundTitle)} />;
      const currentSoftware = newestFirst(data.softwareOptions);
      const currentResolved = data.resolved;
      return <div className="grid gap-3">
        {currentResolved ? <Drawing data={data} />
          : data.resolvedError
            ? <p className="break-keep rounded-md border border-border-subtle bg-surface-sunken px-3 py-4 text-sm text-text-danger-label" role="alert">{tx(m.revisionUnreadable)}</p>
            : <div className="grid gap-1 break-keep rounded-md bg-surface-sunken p-3"><p className="text-sm font-medium text-text-primary">{tx(m.unlinked)}</p><p className="text-sm text-text-secondary">{tx(m.noTopView)}</p></div>}
        {canEdit && <ManagerLinks modelId={modelId} software={currentSoftware} links={data.links} onDone={query.refetch} />}
      </div>;
    }}</QueryView>
  </div>;
}
