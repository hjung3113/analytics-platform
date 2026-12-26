import { shortId } from '@ap/contracts';
import { ActorName, LoadingBlock, StateMessage, useDetailReading } from '@ap/components';
import { useI18n, usePlatform } from '@ap/kernel';
import { Button, Callout, copyText, DetailPanelHeaderActions, FieldList, FieldRow, useDetachFocusFallback } from '@ap/ui';
import { CircleAlert } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  VfDecisionBadges, WriteError, evaluateSubject, proveRead, requireRight, useSubject, sameVfBinding, postSaveItemId, sharedText, vfText,
  type ProtectedLifecycleApi, type SubjectHandle, type ReadState, type VfBlock, type VfItemDetailParts,
} from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { VfDetail, VfReview } from '../../endpoints';
import { issueText, vfItemText } from '../../messages';
import { readRefused } from '../readRefused';
import { LifecycleDetailDrawer, type LifecycleDrawerProps } from '../LifecycleDetailDrawer';
import { VfActivity } from './VfActivity';
import { VfConflictOnly, VfDecide } from './VfDecide';
import { VfIssueLink, showsIssueRow, useVfIssueOffer, type VfIssueRights } from './VfIssueLink';

type Props = Omit<VfItemDetailParts, 'roundSeq'> & {
  api: ProtectedLifecycleApi;
  issueRights: VfIssueRights;
  roundSeq?: number;
  fullPageHref?: string | undefined;
  copyHref?: string | undefined;
  fromReviewPreview?: boolean;
  nested?: boolean;
};

/**
 * A detail read that shows no item yet, in the item frame's state pieces as `IssueDetail` draws them: loading, a failure
 * with its read retry, or not found. A refused or hidden read never lands here: it withdraws the target instead.
 */
function VfDetailState({ query }: { query: ReadState<VfReview> }) {
  const { tx } = useI18n();
  if (query.status === 'loading') return <LoadingBlock rows={2} height={56} />;
  const failed = query.status === 'error';
  // A failed read shows the host's SDK outcome (too large, failed with its own recovery) when it has one.
  if (failed && query.notice) return query.notice;
  return <StateMessage compact tone={failed ? 'danger' : 'neutral'} icon={<CircleAlert aria-hidden />}
    title={tx(failed ? sharedText.loadError : vfText.notFound)}
    action={failed ? <Button size="sm" variant="outline" onClick={query.retry}>{tx(vfText.retry)}</Button> : undefined} />;
}

/** The item's content: classification, description or hold guidance (codes), VF references as locator text, rule links. */
function VfItemBody({ item, ruleLabels, onOpenRule }: { item: VfDetail; ruleLabels: Record<string, string>; onOpenRule(id: string): void }) {
  const { tx } = useI18n();
  const { toast } = usePlatform();
  // VF references are `artifact:` locators, never UI URLs (API doc §vf-review); AP evidence is reached through the rule links.
  const references = [...new Set([item.contentRef?.locator, item.membersRef?.locator, ...item.evidenceRefs.map(ref => ref.locator)].filter((locator): locator is string => !!locator))];
  return <section className="grid gap-2" aria-label={tx(vfText.evidence)}>
    <h3 className="t-section-title">{tx(vfText.evidence)}</h3>
    <FieldList>
      <FieldRow layout="detail" label={tx(vfItemText.classification)}>{tx(vfText.kindLabel[item.reviewKind])}</FieldRow>
      {item.candidateReasonCode ? <FieldRow layout="detail" label={tx(vfItemText.description)}><span className="break-all font-mono text-xs">{item.candidateReasonCode}</span></FieldRow> : null}
      {references.length ? <FieldRow layout="detail" label={tx(vfText.evidenceRef)}><ul className="grid min-w-0 gap-1">{references.map(locator => <li key={locator} className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="break-all font-mono text-xs">{locator}</span>
        <Button type="button" variant="secondary" size="toolbar" aria-label={`${tx(vfItemText.copyLocator)} · ${locator}`} onClick={async () => {
          const copied = await copyText(locator);
          if (copied) toast(tx(vfItemText.locatorCopied));
          else toast(tx(vfItemText.locatorCopyFailed), { tone: 'warning' });
        }}>{tx(vfItemText.copyLocator)}</Button>
      </li>)}</ul></FieldRow> : null}
      {item.ruleResultIds.length ? <FieldRow layout="detail" label={tx(vfText.ruleResult)} className="[&>dd]:min-w-0"><div className="flex flex-wrap gap-1">
        {item.ruleResultIds.map((id, index) => {
          const label = own(ruleLabels, id);
          const fallback = item.ruleResultIds.length === 1 ? vfItemText.openRuleResult : vfItemText.openNumberedRuleResult(index + 1);
          return <Button key={id} type="button" variant="link" size="toolbar" title={id}
            className="h-auto min-w-0 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]" onClick={() => onOpenRule(id)}>{label || tx(fallback)}</Button>;
        })}
      </div></FieldRow> : null}
    </FieldList>
    {item.reviewState === 'hold' ? <Callout tone="amber" size="compact" title={tx(vfText.holdReason)}>{[item.holdReasonCode, tx(vfText.holdNext)].filter(Boolean).join(' · ')}</Callout> : null}
    {item.reviewState === 'missing' ? <p className="text-xs text-text-secondary">{tx(vfText.gone)}</p> : null}
  </section>;
}

/** Own keys only: a state outside the table (an older or newer server) shows as unknown, never as an inherited member. */
const own = <T,>(table: Readonly<Record<string, T>>, key: string | undefined): T | undefined => (key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined);

/** The properties: kind, decidability, current (or kept previous) decision, apply state, Round · attempt, 사람 등록 항목. */
function VfItemProperties({ item, roundSeq, attemptNo, issueLink }: { item: VfDetail; roundSeq: number; attemptNo: number | undefined; issueLink: ReactNode }) {
  const { tx } = useI18n();
  const actor = (item.currentDecision ?? item.previousDecision)?.actor;
  const reviewState = own(vfItemText.reviewState, item.reviewState);
  const applyState = own(vfItemText.applyStates, item.applyState);
  return <section className="grid gap-2">
    <h3 className="t-section-title">{tx(issueText.properties)}</h3>
    <FieldList>
      <FieldRow layout="property" label={tx(vfText.kind)}>{tx(vfText.kindLabel[item.itemKind])}</FieldRow>
      <FieldRow layout="property" label={tx(vfItemText.decidability)}>{reviewState ? tx(reviewState) : '—'}</FieldRow>
      <FieldRow layout="property" label={tx(item.previousDecision ? vfText.previousDecision : vfText.decision)}>
        <div className="flex flex-wrap items-center gap-1">
          <VfDecisionBadges item={item} />
          {/* The read's name first, else the Kernel rule; the one name is its own tab stop to the id. */}
          {actor ? <ActorName id={actor.id} name={actor.displayName} /> : null}
        </div>
      </FieldRow>
      <FieldRow layout="property" label={tx(vfItemText.applyState)}>{applyState ? tx(applyState) : '—'}</FieldRow>
      <FieldRow layout="property" label={tx(vfItemText.roundAttempt)}>{tx(vfText.drawerSubtitle(roundSeq, attemptNo))}</FieldRow>
      {showsIssueRow(item) ? <FieldRow layout="property" label={tx(vfItemText.issue)}>{issueLink}</FieldRow> : null}
    </FieldList>
  </section>;
}

/**
 * A VF 검토 항목 in the item detail frame (#3809): body, properties and decision activity, the same frame as the 사람 등록
 * 항목 detail. A fresh protected read on every open and after every answer; a refusal or a hidden target withdraws the whole
 * target, drawer included. The selected drawer opens while the first read is pending and keeps read loading, failure and
 * retry inside it. An unconfirmed write or after-save receipt keeps it open above the detail, also while the detail
 * loads, fails or lost its item. Decide, conflict, unconfirmed retry, hold and missing keep README §14 behaviour.
 */
export function ProtectedVfItemDetail(props: Props) {
  const { api, target, projectId, itemId, onMissing, onWithdraw, writes } = props;
  const query = api.useRead<VfReview>('vfReviewItems', { ...target, itemId, limit: 1 }, true, String(writes.reads));
  const identity = JSON.stringify([projectId, target, itemId]);
  const itemProof = proveRead(query, value => {
    const item = value?.selected;
    return value && item?.itemId === itemId && item.projectId === projectId && item.roundId === target.roundId
      && item.requestId === target.requestId && item.attemptId === target.attemptId && (props.nested || item.reviewState !== 'missing') ? value : null;
  });
  const subject = evaluateSubject(identity, itemProof);
  const { send } = useSubject(subject);
  const decisionWrite = useSubject(evaluateSubject(identity, itemProof, requireRight(subject.value?.canDecide !== false)));
  const createIssue = useSubject(evaluateSubject(identity, itemProof, requireRight(props.issueRights.create)));
  const linkIssue = useSubject(evaluateSubject(identity, itemProof, requireRight(props.issueRights.link)));
  const reading = useDetailReading();
  const visible = useRef(!reading);
  useLayoutEffect(() => {
    visible.current = !reading;
    return () => { visible.current = false; };
  }, [reading]);
  const issueOffer = useVfIssueOffer(JSON.stringify([target.roundId, target.requestId, target.attemptId, itemId]), {
    create: createIssue, link: linkIssue, isVisible: () => visible.current,
  });
  // An answered review can omit the item after a decision conflict or receipt. Keep only the local receipt/draft UI.
  const absent = !query.protection?.gateClosed && query.protection?.outcome === 'answered' && query.data?.selected === null;
  const receiptOnly = absent && (writes.draft(itemId)?.conflict || writes.unconfirmed(itemId) || postSaveItemId(writes.postSave) === itemId);
  const closeMissing = absent && !receiptOnly && props.nested === true;
  const receiptWrite = useSubject(evaluateSubject(subject.key, proveRead(query, value =>
    receiptOnly && value?.canDecide ? value : null)));
  const loss = query.denied ? 'denied' : 'hidden';
  const blocked = subject.isLost && !receiptOnly && !closeMissing ? loss : null;
  const { deleteDraft } = writes;
  const refused = readRefused(query, subject.isLost);
  const linked = !!subject.value?.selected && subject.value.selected.issueLink !== 'none';
  const { locked: issueLocked, withdraw: withdrawIssueText, retire: retireIssueText } = issueOffer;
  useLayoutEffect(() => { if (refused) withdrawIssueText(); }, [refused, withdrawIssueText]);
  // A write still in flight settles its own text.
  useLayoutEffect(() => { if (linked && !issueLocked) retireIssueText(); }, [linked, issueLocked, retireIssueText]);
  useLayoutEffect(() => {
    if (closeMissing) {
      deleteDraft(itemId);
      onMissing();
    } else if (blocked) {
      onWithdraw(blocked, query.notice, query.noticeLabel);
    }
  }, [blocked, closeMissing, deleteDraft, itemId, onMissing, onWithdraw, query.notice, query.noticeLabel]);
  if (closeMissing) return null;
  return <VfItemContent {...props} query={{ ...query, data: subject.value }} blocked={blocked}
    issueOffer={issueOffer} drawer={{ subject, send, visible }}
    decisionSend={decisionWrite.send}
    receiptRetry={receiptWrite.subject.isHeld ? () => writes.retry(itemId, dispatch => {
      receiptWrite.send(() => { if (visible.current) dispatch(); });
    }) : undefined} />;
}

type DrawerBinding = { subject: SubjectHandle<VfReview>; visible: { current: boolean } } & Pick<ReturnType<typeof useSubject<VfReview>>, 'send'>;

function VfItemContent({
  issueRights, itemId, roundSeq, attemptNo, writes, postSave, ruleLabels, issueLabels, onOpenRule,
  onOpenIssue, returnFocusRef, onClose, fullPageHref, copyHref = fullPageHref, query, blocked, drawer, issueOffer, decisionSend, receiptRetry,
}: Props & { query: ReadState<VfReview>; blocked: VfBlock | null; drawer: DrawerBinding; issueOffer: ReturnType<typeof useVfIssueOffer>; decisionSend: DrawerBinding['send']; receiptRetry?: (() => void) | undefined }) {
  const { tx } = useI18n();
  const { absoluteUrl, pageParam, route, toast } = usePlatform();
  const { observeRead } = writes;
  const [authorized, setAuthorized] = useState(false);
  function decideWhenHeld(run: () => void) {
    if (!drawer.visible.current) return;
    drawer.send(current => {
      if (current.canDecide && current.selected && query.data?.selected
        && current.selected.decisionVersion === query.data.selected.decisionVersion
        && sameVfBinding(current.selected.binding, query.data.selected.binding)) run();
    });
  }
  function retryDecision() {
    writes.retry(itemId, dispatch => {
      decisionSend(current => {
        const previous = query.data?.selected;
        const live = current.selected;
        if (drawer.visible.current && previous && live && live.decisionVersion === previous.decisionVersion
          && sameVfBinding(live.binding, previous.binding)) dispatch();
      });
    });
  }
  const detailPending = !blocked && query.status === 'done' && query.data?.verdictRevision ? query.data.counts.pending : null;
  useLayoutEffect(() => {
    if (detailPending !== null) observeRead(detailPending, true);
  }, [detailPending, observeRead]);

  const draft = writes.draft(itemId);
  const write = writes.write(itemId);
  const unconfirmed = writes.unconfirmed(itemId);
  const drawerRegionRef = useRef<HTMLDivElement>(null);
  const watchDrawerRegion = useDetachFocusFallback(() => {
    drawerRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  const selected = !blocked && query.status === 'done' && query.data?.selected?.itemId === itemId ? query.data.selected : null;
  if (selected && !authorized) setAuthorized(true);
  if (blocked) return null;

  // A refused recheck shows until a re-read answers with the write right again; only then may the same request be rechecked.
  // A latest answer without the write right blocks the recheck too, refused before or not (F4).
  const decidable = !!receiptRetry || (query.status === 'done' && query.data?.canDecide === true);
  const rightDenied = query.status === 'done' && !!query.data && query.data.canDecide !== true;
  const refused = write?.refused && !decidable ? write.refused : null;
  const submitted = write?.submitted;
  const submittedReason = submitted && tx(vfText.conflictDraft(tx(vfText.choice[submitted.choice]), submitted.reason));
  const recheckBlocked = (!!write?.refused && !decidable) || rightDenied || !decidable;
  const unconfirmedStatus = unconfirmed && write
    ? <div role="status" className="grid gap-2">
      {refused ? <WriteError result={refused} /> : null}
      {refused && submittedReason ? <p>{submittedReason}</p> : null}
      {recheckBlocked ? <p className="text-xs text-text-secondary">{tx(vfText.recheckRefused)}</p> : null}
      <WriteError result={write.result} onRetry={() => {
        if (recheckBlocked) return;
        if (receiptRetry) receiptRetry();
        else retryDecision();
      }} retryDisabled={writes.pending || recheckBlocked} />
    </div>
    : null;
  const above = <>{postSave?.(query)}{unconfirmedStatus}</>;

  let regions;
  if (selected) {
    regions = {
      body: <div ref={node => { drawerRegionRef.current = node; watchDrawerRegion(node); }} role="region" aria-label={tx(vfText.title)} tabIndex={-1} className="grid min-w-0 gap-4 break-keep outline-none" data-testid="vf-review-drawer" data-vf-item={itemId}>
        {above}
        <VfItemBody item={selected} ruleLabels={ruleLabels} onOpenRule={onOpenRule} />
        <VfDecide item={selected} canDecide={query.data?.canDecide === true} draft={draft} pending={writes.pending} writeResult={write?.result ?? null}
          submittedReason={submittedReason}
          unconfirmed={unconfirmed} onChangeDraft={next => writes.setDraft(itemId, next)} onDismissDraft={() => writes.deleteDraft(itemId)}
          onSubmit={(choice, reason, options) => decideWhenHeld(() => writes.submit(itemId, choice, reason, options))}
          onRetryWrite={retryDecision} />
      </div>,
      properties: <VfItemProperties item={selected} roundSeq={roundSeq ?? selected.roundSeq} attemptNo={attemptNo}
        issueLink={<VfIssueLink item={selected} rights={issueRights} offer={issueOffer} label={own(issueLabels, selected.validationIssueId ?? undefined)}
          onOpenIssue={onOpenIssue} />} />,
      activity: <VfActivity item={selected} />,
    };
  } else {
    regions = {
      body: <div className="grid min-w-0 gap-4 break-keep">
        {above}
        {query.status === 'done' && draft?.conflict
          ? <div className="grid gap-2" data-testid="vf-review-drawer" data-vf-item={itemId}>
            <VfConflictOnly conflict={draft.conflict} draft={draft} onDismiss={() => { writes.deleteDraft(itemId); onClose(); }} />
          </div>
          : <VfDetailState query={query} />}
      </div>,
      // A protected read shows nothing while it loads. The drawer keeps the item it drew behind the loading, hidden, so the
      // offer's input and the decision form survive the re-read a write causes, and keeps the reader's place.
      reading: query.status === 'loading',
    };
  }

  const fallbackTitle = tx(vfText.drawerTitle);
  const drawerProps: LifecycleDrawerProps = {
    identity: itemId,
    title: authorized ? <span className="break-all font-mono" title={itemId}>{selected?.title ?? shortId(itemId)}</span> : fallbackTitle,
    titleLines: 2,
    subtitle: authorized ? tx(vfText.item) : undefined,
    onClose, returnFocusRef,
    copyPage: authorized && (route?.menu.id === 'log-model-round' ||
      (route?.menu.id === 'log-model-project' && pageParam('vfItem')?.toLowerCase() === itemId.toLowerCase())) ? {} : null,
    ...(authorized && fullPageHref ? { fullPageHref } : {}),
    headerActions: authorized && copyHref ? <DetailPanelHeaderActions copyUrl={absoluteUrl(copyHref)}
      messages={{ copy: tx(vfItemText.copyLink), success: tx(vfItemText.linkCopied), error: tx(vfItemText.copyFailed) }}
      notify={{ success: message => toast(message), error: message => toast(message, { tone: 'warning' }) }} /> : null,
    tabs: [{ id: 'detail', label: fallbackTitle, regions }],
  };
  return <LifecycleDetailDrawer {...drawerProps} subject={drawer.subject} fallbackTitle={fallbackTitle} />;
}
