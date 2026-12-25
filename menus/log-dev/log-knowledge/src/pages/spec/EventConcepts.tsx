import { OutcomeView } from '@ap/components';
import { useId, useState } from 'react';
import { useI18n, PlatformLink, usePlatform, useProtectedRead } from '@ap/kernel';
import { Button } from '@ap/ui';
import { conceptMappingsEndpoint, SPEC_PUBLISH_PERMISSION, type ConceptRelation } from '../../endpoints';
import { commonMessages, specMessages } from '../../messages';
import { targetBodyOf, SUBJECT_RELATION_LABEL } from '../items/subjectModel';
import { conceptFieldErrors, CONCEPT_RELATION_LABEL, groupByConcept } from './conceptModel';
import { Pager, SpecField, SpecSelect } from './SpecControls';
import { useConceptActions, useSpecSubjectItems } from './useConceptData';
import { isLostRead } from '../lostRead';
import type { ApiResponse, Text } from '@ap/contracts';
export function EventRelatedItems({ modelId, identity }: { modelId: string; identity: string }) {
  const { tx } = useI18n(), { linkTo } = usePlatform(), [page, setPage] = useState(0), query = useSpecSubjectItems(modelId, identity, true, page);
  const response = query.response, data = response?.outcome === 'ok' ? response.data : null;
  return <section className="grid gap-2"><h3 className="font-semibold">{tx(specMessages.relatedItems)}</h3>
    {!response ? <p role="status">{tx(specMessages.loadingRelatedItems)}</p>
      : response.outcome !== 'ok' ? <OutcomeView response={response} onRetry={query.refetch} compact emptyText={tx(specMessages.noRelatedItems)}>{() => null}</OutcomeView>
      : !data?.rows.length ? <p role="status" className="text-text-secondary">{tx(specMessages.noRelatedItems)}</p>
      : <><ul className="grid gap-2">{data.rows.map(item => <li key={item.id} className="grid justify-items-start gap-1"><PlatformLink href={linkTo('log-knowledge-item', { params: { itemId: item.id } })}>KI-{item.itemNo} · {item.title}</PlatformLink><span className="text-xs text-text-secondary">{tx(SUBJECT_RELATION_LABEL[item.subjectRelation])}</span></li>)}</ul>{data.total > 200 && <Pager page={page} size={200} total={data.total} onChange={setPage} />}</>}
  </section>;
}
export function EventConceptProposer({ modelId, identity, reload, open, onClose }: { modelId: string; identity: string; reload: () => void; open: boolean; onClose: () => void }) {
  const { t, tx } = useI18n(), { can } = usePlatform(), uid = useId(), actions = useConceptActions();
  const [conceptId, setConceptId] = useState('new'), [label, setLabel] = useState(''), [relation, setRelation] = useState<ConceptRelation>('equivalent'), [message, setMessage] = useState<Text | null>(null), [errors, setErrors] = useState<Record<string, Text>>({}), [conflict, setConflict] = useState(false);
  // The options come from this read alone: a failed or repeated read offers none, never the ones of an earlier answer (#3930).
  const concepts = useProtectedRead(conceptMappingsEndpoint, { kind: 'event', page: 0, pageSize: 200 }, { enabled: open && can(SPEC_PUBLISH_PERMISSION) });
  const options = concepts.status === 'answered' ? groupByConcept((concepts.data?.rows ?? []).filter(r => r.kind === 'event')).map(g => ({ value: g.conceptId, label: g.conceptLabel })) : [];
  const failed = concepts.status === 'denied' || concepts.status === 'error' ? concepts.response : null;
  // Set by a refusal until the next readable answer: without the view right no concept is proposed, not even a new one.
  const [refused, setRefused] = useState(false);
  if (refused ? concepts.status === 'answered' : concepts.status === 'denied') setRefused(!refused);
  // The answer that was on screen when the latest state was asked for after a conflict; only a later readable one lifts the lock.
  const [rereadFrom, setRereadFrom] = useState<{ response: ApiResponse<unknown> | null } | null>(null);
  if (rereadFrom && concepts.status === 'answered' && concepts.response !== rereadFrom.response) { setRereadFrom(null); setConflict(false); }
  const offered = conceptId === 'new' || options.some(option => option.value === conceptId);
  if (!offered && (concepts.status === 'answered' || isLostRead(failed))) setConceptId('new');
  const reloadLatest = () => { setRereadFrom({ response: concepts.status === 'loading' ? null : concepts.response }); reload(); concepts.retry(); };
  if (!can(SPEC_PUBLISH_PERMISSION)) return null;
  async function propose() {
    if (conceptId === 'new' && !label.trim()) { setErrors({ label: specMessages.nameTheNewConcept }); return; }
    try {
      const result = await actions.propose({ modelId, targetKind: 'event', target: targetBodyOf('event', identity), ...(conceptId === 'new' ? { canonicalLabel: label.trim() } : { conceptId }), relationKind: relation });
      switch (result.outcome) {
        case 'ok':
          setMessage(specMessages.proposalAdded); setErrors({}); onClose(); setLabel(''); reload();
          break;
        case 'conflict':
          setConflict(true);
          break;
        case 'invalid':
          setErrors(conceptFieldErrors(result.fieldErrors));
          break;
        case 'forbidden':
          setErrors({ form: specMessages.specWriteDenied });
          break;
        case 'not_found':
          setErrors({ form: specMessages.notFound });
          break;
        case 'error':
        case 'unknown':
          setErrors({ form: specMessages.proposalWriteFailed });
          break;
      }
    } catch { setErrors({ form: specMessages.proposalResultUnknown }); }
  }
  return <div className="grid gap-2">
    <p role="status" aria-live="polite" className={message ? 'text-sm' : 'sr-only'}>{message && tx(message)}</p>
    <p role="alert" aria-live="assertive" className={conflict || Object.keys(errors).length ? 'text-sm text-text-danger-label' : 'sr-only'}>{[conflict ? tx(specMessages.conceptWriteConflict) : '', ...Object.values(errors).map(tx)].filter(Boolean).join(' ')}</p>
    {open && <section aria-label={tx(specMessages.conceptProposalForm)} className="grid gap-2"><h3 className="font-semibold">{tx(specMessages.proposeConcept)}</h3><SpecSelect label={tx(specMessages.existingOrNewConcept)} value={conceptId} options={[{ value: 'new', label: tx(specMessages.nameANewConcept) }, ...options]} onChange={setConceptId} disabled={actions.pending} />
      {failed && <OutcomeView response={failed} onRetry={concepts.retry} compact>{() => null}</OutcomeView>}
      {conceptId === 'new' && <SpecField id={`${uid}-label`} label={tx(specMessages.newConceptName)} value={label} onChange={setLabel} required requiredText={t('requiredMark')} disabled={actions.pending} error={errors['label'] && tx(errors['label'])} />}
      <SpecSelect label={tx(specMessages.conceptRelation)} value={relation} options={Object.entries(CONCEPT_RELATION_LABEL).map(([value, label]) => ({ value, label: tx(label) }))} onChange={value => setRelation(value as ConceptRelation)} disabled={actions.pending} />
      {(conflict || refused) && <div className="text-sm"><Button size="sm" variant="secondary" onClick={reloadLatest}>{tx(specMessages.reloadLatest)}</Button></div>}
      <div className="flex gap-2"><Button size="sm" disabled={actions.pending || !actions.ready || conflict || refused || !offered} onClick={() => void propose()}>{actions.pending ? tx(commonMessages.saving) : tx(specMessages.addProposal)}</Button>
      <Button size="sm" variant="secondary" disabled={actions.pending} onClick={() => { setErrors({}); onClose(); }}>{t('cancel')}</Button></div>
    </section>}
  </div>;
}
