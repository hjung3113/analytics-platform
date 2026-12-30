import { shortUuidsIn } from '@ap/contracts';
import { DetailDrawer, QueryView } from '@ap/components';
import { PlatformLink, useI18n, useMenuQuery, usePlatform } from '@ap/kernel';
import { Button } from '@ap/ui';
import { ruleDetailEndpoint, ruleSetDetailEndpoint, type RuleDetail } from '../endpoints';
import { rulesMessages } from '../messages';
import { IdLabel, Original, Section, ScopeText, SupportBadge } from './presentation';
import { useRequirementKeys } from './useRequirementKeys';

const m = rulesMessages;

function RequirementIds({ rule, modelId, softwareId }: { rule: RuleDetail; modelId: string | null; softwareId: string | null }) {
  const { linkTo } = usePlatform();
  const { lang } = useI18n();
  const ids = [...new Set(rule.targets.flatMap(t => t.requirementIds))];
  const membership = useRequirementKeys(modelId, softwareId, ids.length > 0);
  return <Section title={m.requirementId[lang]}>{ids.length === 0 ? <p className="text-xs text-text-muted">{m.reason.no_requirement_ids[lang]}</p> : <>
    {ids.map(id => {
      const [module = '', event] = id.split('/');
      const known = membership.status === 'done' && membership.data !== null;
      return <div key={id} className="grid min-w-0 gap-1">{known && membership.data?.has(id) && modelId
        ? <PlatformLink className="text-xs text-accent-primary" href={linkTo('log-knowledge-spec', { params: { modelId }, page: { ...(softwareId ? { software: softwareId } : {}), module, ...(event ? { event: `${module.replace(/%/g, '%25').replace(/#/g, '%23')}/${event.replace(/%/g, '%25').replace(/#/g, '%23')}` } : {}) }, returnTo: true })}><span className="t-mono break-words" title={id}>{shortUuidsIn(id)}</span><span>{m.viewSpecification[lang]}</span></PlatformLink>
        : <><IdLabel value={id} />{known && <p className="text-xs text-text-warning-label">{m.notInSpecification[lang]}</p>}</>}</div>;
    })}
    {(membership.status !== 'done' || membership.data === null) && <p className="text-xs text-text-muted">{(modelId ? m.membershipUnchecked : m.membershipNeedsModel)[lang]}</p>}
  </>}</Section>;
}
// The drawer portals out of the page, so the outer boundary hides its refresh band (keeping aria-busy) and the
// same query draws it inside the drawer body (#2381): the band covers the drawer, never the table behind.
export function RuleDrawer({ ruleSetKey, ruleKey, modelId, softwareId, onClose, focusOnOpen }: { focusOnOpen: boolean; ruleSetKey: string; ruleKey: string; modelId: string | null; softwareId: string | null; onClose: () => void }) {
  const query = useMenuQuery(ruleDetailEndpoint, { ruleSetKey, ruleKey });
  const { lang } = useI18n();
  if (query.response?.outcome === 'ok' && query.response.data === null) return <MissingDrawer title={m.ruleMissingTitle[lang]} body={m.ruleMissingBody[lang]} onClose={onClose} focusOnOpen={focusOnOpen} />;
  return <QueryView query={query} refreshNotice="hidden">{rule => {
    if (!rule) return null;
    const id = `${rule.ruleSetKey} / ${rule.ruleKey}`;
    const shortLabel = shortUuidsIn(id);
    const abbreviated = shortLabel !== id;
    const subtitle = <>{abbreviated && <span title={id} aria-description={id}>{shortLabel} · </span>}
      <span title={rule.revision}>{shortUuidsIn(rule.revision)}</span></>;
    return <DetailDrawer focusOnOpen={focusOnOpen} id={abbreviated ? undefined : id} title={rule.title} subtitle={subtitle} copyPage={{}} onClose={onClose} tabs={[{ id: 'summary', label: m.ruleDetailTab[lang], content: <QueryView query={query}>{() => <div className="grid min-w-0 gap-5 break-keep text-xs">
    <Section title={m.summary[lang]}><p>{rule.summary}</p><div><SupportBadge value={rule.support} /></div>{!rule.inCurrentRevision && <p className="text-text-muted">{m.notInCurrentRevision[lang]}</p>}</Section>
    <Section title={m.supportScope[lang]}><ScopeText scope={rule.scope} lang={lang} /></Section>
    <Section title={m.targets[lang]}>{rule.targets.length === 0 ? <p>{m.noTargets[lang]}</p> : rule.targets.map(t => <div key={t.position} className="grid min-w-0 gap-1"><Original>{t.format}</Original><Original>{t.target}</Original></div>)}</Section>
    <RequirementIds rule={rule} modelId={modelId} softwareId={softwareId} />
    <Section title={m.revisionSupportChanges[lang]}>{rule.revisions.map(r => <div key={r.revision} className="flex flex-wrap items-center gap-2"><IdLabel value={r.revision} />{r.support ? <SupportBadge value={r.support} /> : <span>{m.coverage.no_rule[lang]}</span>}<span className="text-text-muted">{m.revisionState(r)[lang]}</span></div>)}</Section>
  </div>}</QueryView> }]} />;
  }}</QueryView>;
}
export function RuleSetHistory({ ruleSetKey, onClose, onViewRules, focusOnOpen }: { ruleSetKey: string; onClose: () => void; onViewRules: () => void; focusOnOpen: boolean }) {
  const query = useMenuQuery(ruleSetDetailEndpoint, { ruleSetKey });
  const { lang } = useI18n();
  return <QueryView query={query} refreshNotice="hidden">{data => data ? <DetailDrawer focusOnOpen={focusOnOpen} id={ruleSetKey} title={m.ruleSetHistoryTitle[lang]} subtitle={m.ruleSetHistorySubtitle[lang]} copyPage={{}} onClose={onClose} tabs={[{ id: 'history', label: m.revisionHistoryTab[lang], content: <QueryView query={query}>{() => <div className="grid min-w-0 gap-5 break-keep text-xs"><Button type="button" variant="secondary" size="toolbar" onClick={onViewRules}>{m.viewSetRules[lang]}</Button>{data.revisions.map(r => <Section key={r.revision} title={<span title={r.revision}>{shortUuidsIn(r.revision)} · {m.revisionState(r)[lang]}</span>}>
    {!r.changes ? <p className="text-text-muted">{m.noPreviousRevision[lang]}</p> : <>
      <IdLabel value={`${r.previousRevision ?? ''} → ${r.revision}`} />
      <Section title={m.added(r.changes.addedCount)[lang]}>{r.changes.added.map(id => <IdLabel key={id} value={id} />)}</Section>
      <Section title={m.removed(r.changes.removedCount)[lang]}>{r.changes.removed.map(id => <IdLabel key={id} value={id} />)}</Section>
      <Section title={m.supportChanged(r.changes.supportChangedCount)[lang]}>{r.changes.supportChanged.map(change => <div key={change.ruleKey} className="flex flex-wrap items-center gap-2"><IdLabel value={change.ruleKey} /><SupportBadge value={change.from} /><span>→</span><SupportBadge value={change.to} /></div>)}</Section>
      {r.changes.truncated && <p>{m.changeListsTruncated[lang]}</p>}
    </>}
  </Section>)}</div>}</QueryView> }]} /> : <MissingDrawer title={m.ruleSetMissingTitle[lang]} onClose={onClose} focusOnOpen={focusOnOpen} />}</QueryView>;
}

export function MissingDrawer({ title, body, onClose, focusOnOpen = false }: { title: string; body?: string; onClose: () => void; focusOnOpen?: boolean }) {
  const { lang } = useI18n();
  return <DetailDrawer focusOnOpen={focusOnOpen} title={title} onClose={onClose} tabs={[{ id: 'missing', label: m.detail[lang], content: <p role="alert" className="break-keep text-sm">{title}{body ? `. ${body}` : ''}</p> }]} />;
}
