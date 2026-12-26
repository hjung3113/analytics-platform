import { PeopleNamesScope, useI18n, usePlatform, useScopeValidationId, useTimeNotation, useUnsavedGuard } from '@ap/kernel';
import { MenuQueryHost, sharedText, useVfAccess, useVfWriteController, vfText, type VfBlock } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { DirtyConfirmation, FORM_SURFACE_MESSAGES } from '@ap/ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ISSUE_CONTRIBUTE, ISSUE_LINK, isUuid, isVfItemId } from '../../endpoints';
import { projectRoundAddress } from '../../round-address';
import { adapterEpoch, protectedLifecycleApi, lifecycleIds } from '../lifecycleApi';
import { ProtectedVfItemDetail } from './VfItemDetail';
import { VfIssueDraftScope } from './VfIssueLink';
import type { VfItemSelection, VfItemViewProps } from '../../vf-item-view';

const NO_LABELS: Record<string, string> = {};
// The native Lifecycle host currently uses the default workspace (LifecyclePage).
const WORKSPACE = 'default';

function validTarget(selection: VfItemSelection): VfItemSelection | null {
  const { projectId, roundId, requestId, attemptId, itemId } = selection;
  return [projectId, roundId, requestId, attemptId].every(isUuid) && isVfItemId(itemId) ? selection : null;
}

type SelectionState = { session: string; input: VfItemSelection | null; target: VfItemSelection | null };

export default function VfItemViewBody(props: VfItemViewProps) {
  const { selection, onClose } = props;
  const { adapter, revision, user, global } = usePlatform();
  const validation = useScopeValidationId();
  const session = JSON.stringify([adapterEpoch(adapter), revision, user.id, global.scopeId, validation]);
  const { lang } = useI18n();
  const time = useTimeNotation();
  const committedSession = useRef(session);
  useLayoutEffect(() => {
    if (committedSession.current === session) return;
    committedSession.current = session;
    if (selection !== null) onClose();
  }, [session, selection, onClose]);

  // Closing retains the target. A session/Scope change retires the old selection until a fresh queue interaction.
  const [held, setHeld] = useState<SelectionState>(() => ({
    session, input: selection, target: selection && validTarget(selection),
  }));
  if (held.session !== session) {
    setHeld({ session, input: selection, target: null });
  } else if (held.input !== selection) {
    const target = selection === null ? held.target : validTarget(selection);
    setHeld({ session, input: selection, target });
  }
  const target = held.session === session && held.input === selection ? held.target : null;

  // The typed text and its writes outlive the selection and the Scope, which the generation below does not.
  return <VfIssueDraftScope key={JSON.stringify([adapterEpoch(adapter), revision, user.id])} api={protectedLifecycleApi}>
    {target ? <MenuQueryHost lang={lang} time={time} ids={lifecycleIds} useUnsavedGuard={useUnsavedGuard}><PeopleNamesScope>
      <VfItemGeneration key={JSON.stringify([session, target])} {...props} target={target} sessionGeneration={session} />
    </PeopleNamesScope></MenuQueryHost> : null}
  </VfIssueDraftScope>;
}

function VfItemGeneration({ target, selection, sessionGeneration, onClose, returnFocusRef, leaveRef, onPreviewWithdraw }:
  VfItemViewProps & { target: VfItemSelection; sessionGeneration: string }) {
  const { projectId, roundId, requestId, attemptId, itemId } = target;
  const { can, navigate, resolveLink, route, toast } = usePlatform();
  const { tx } = useI18n();
  const open = selection !== null;
  const access = useVfAccess(itemId, open);
  const { withdraw } = access;
  const onWithdraw = useCallback((reason: VfBlock) => {
    withdraw(reason);
    onPreviewWithdraw?.(target, reason);
    if (open) {
      toast(tx(reason === 'denied' ? sharedText.denied : vfText.notFound), { tone: 'warning' });
      onClose();
    }
  }, [withdraw, open, onPreviewWithdraw, target, toast, tx, onClose]);
  const writes = useVfWriteController({
    api: protectedLifecycleApi, target, sessionGeneration, workspaceId: WORKSPACE, epoch: access.epoch, onWithdraw, afterSave: 'settle',
  });
  // The held item's text outlives its drawer, but another item starts a new generation without it.
  const { unsent, saved } = writes;
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  // A send answered during the question ends it: the saved text lets the chosen row open, and a refusal stays in sight.
  useEffect(() => {
    if (!leaving || unsent) return;
    setLeaving(null);
    if (saved) leaving();
  }, [leaving, unsent, saved]);
  useLayoutEffect(() => {
    if (!leaveRef || !unsent) return;
    leaveRef.current = (next, proceed) => {
      const same = next.projectId === projectId && next.roundId === roundId && next.requestId === requestId
        && next.attemptId === attemptId && next.itemId === itemId;
      if (same) proceed();
      else setLeaving(() => proceed);
    };
    return () => { leaveRef.current = null; };
  });
  function roundLink(page: Record<string, string>, options?: { returnTo: true }) {
    const link = resolveLink('log-model-project', {
      params: { projectId }, page: {
        ...projectRoundAddress(roundId, page.vfItem ? 'vf-review' : 'verify'), request: requestId, attempt: attemptId, ...page,
      }, ...options,
    });
    return link.kind === 'link' && link.allowed ? link.href : undefined;
  }

  function openInRound(key: 'rule' | 'issue', id: string) {
    if (!isUuid(id)) return;
    const href = roundLink({ [key]: id }, { returnTo: true });
    if (href) navigate(href);
  }
  const fromReviewPreview = onPreviewWithdraw !== undefined;
  const itemPage = { vfItem: itemId };
  const itemAddress = roundLink(itemPage);

  return <>{writes.slot}<DirtyConfirmation open={leaving !== null && unsent} title={tx(FORM_SURFACE_MESSAGES.title)} message={tx(FORM_SURFACE_MESSAGES.consequence)}
    confirmLabel={tx(FORM_SURFACE_MESSAGES.discard)} cancelLabel={tx(FORM_SURFACE_MESSAGES.keep)}
    onCancel={() => setLeaving(null)} onConfirm={() => { setLeaving(null); leaving?.(); }} />{open && !access.withdrawn ? <ProtectedVfItemDetail
    api={protectedLifecycleApi} projectId={projectId} issueRights={{ create: can(ISSUE_CONTRIBUTE), link: can(ISSUE_LINK) }}
    target={{ roundId, requestId, attemptId }} itemId={itemId} writes={writes} onWithdraw={onWithdraw} onMissing={() => onWithdraw('hidden')}
    fromReviewPreview={fromReviewPreview}
    fullPageHref={fromReviewPreview || route?.menu.id === 'log-my-queue' ? roundLink(itemPage, { returnTo: true }) : itemAddress}
    copyHref={itemAddress} ruleLabels={NO_LABELS} issueLabels={NO_LABELS}
    onOpenRule={id => openInRound('rule', id)} onOpenIssue={id => openInRound('issue', id)}
    onClose={onClose} returnFocusRef={returnFocusRef}
  /> : null}</>;
}
