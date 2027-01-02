// TriagePublicUpdateDialog — sibling owner for the post-confirm Public Update
// review session so queue notices never unmount the composer, status pick,
// running uploads, in-flight send, or focus (#5010).

import { PublicUpdateComposer } from '../detail/PublicUpdateComposer';
import type { MeResponse } from '../../../../lib/api/me';
import { VOC_TRIAGE_PUBLIC_UPDATE_COPY } from '../../../../lib/copy/voc';
import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { vocDetailQueryKey } from '../../../../lib/cross-system/vocQueryKeys';
import { useQueryReadResult } from '../../../../lib/query/use-read';
import type { VocDetailEnvelope, VocListItem } from '@ap/feature-shared';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DirtyConfirmation,
  type TipTapDoc,
} from '@ap/ui';
import type { RereadFailure } from '../../../../components/RereadFailedNotice';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type * as React from 'react';
import { canUsePublicComposer } from '../../hooks/useComposerVisibility';
import { type PublishAccess, endPublishRefusal, usePublicUpdateAccess } from '../../hooks/usePublicUpdateAccess';
import type { TriageInput } from '../../lib/triage-types';

interface ComposerState {
  id: number;
  dirty: boolean;
  sending: boolean;
  keptAfterSuccess: boolean;
}

interface PublicUpdateSession {
  id: number;
  actorId: string;
  vocId: string;
  managedSystemId: string | undefined;
  /** The confirmation that opened it. Only its own Undo ends the draft, not that of another one of the same VOC. */
  confirmation: TriageInput;
  dismissUndo: () => void;
  composer: ComposerState | null;
  discardConfirmationOpen: boolean;
}

const initialPublicUpdateDoc = (): TipTapDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill }] }],
});

/**
 * The one session value. Two events in the same turn both see the latest one, so the first confirmation wins and a late answer of an
 * earlier opening or composer changes nothing: every change is a step from the current value, and a step that does not apply returns it.
 */
function createSessionStore() {
  let session: PublicUpdateSession | null = null;
  let lastId = 0;
  const listeners = new Set<() => void>();
  return {
    read: () => session,
    nextId: () => (lastId += 1),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    step: (next: (current: PublicUpdateSession | null) => PublicUpdateSession | null): void => {
      const value = next(session);
      if (value === session) return;
      session = value;
      for (const listener of listeners) listener();
    },
  };
}

export function useTriagePublicUpdate({ me, confirmedMe }: { me?: MeResponse | null | undefined; confirmedMe?: MeResponse | null }) {
  const queryClient = useQueryClient();
  const [store] = useState(createSessionStore);
  const [held, setHeld] = useState(false);
  const stored = useSyncExternalStore(store.subscribe, store.read);
  // A draft belongs to the actor who opened it: another one never sees it, not even for one frame.
  const actorId = (confirmedMe ?? me)?.actor.id;
  const foreign = stored !== null && actorId !== undefined && stored.actorId !== actorId;
  const session = foreign ? null : stored;

  const transitions = useMemo(() => {
    const newComposer = (): ComposerState => ({ id: store.nextId(), dirty: false, sending: false, keptAfterSuccess: false });
    const stepSession = (sessionId: number, next: (current: PublicUpdateSession) => PublicUpdateSession | null): void =>
      store.step((current) => (current?.id === sessionId ? next(current) : current));
    const close = (sessionId: number): void => stepSession(sessionId, () => null);
    const patchComposer = (sessionId: number, composerId: number, patch: Partial<Omit<ComposerState, 'id'>>): void =>
      stepSession(sessionId, (current) => {
        const { composer } = current;
        if (composer?.id !== composerId) return current;
        const next = { ...composer, ...patch };
        const same = next.dirty === composer.dirty && next.sending === composer.sending && next.keptAfterSuccess === composer.keptAfterSuccess;
        return same ? current : { ...current, composer: next };
      });
    return {
      newComposer,
      close,
      patchComposer,
      /** Closes the opening only while this composer is the one it shows. */
      closeComposer: (sessionId: number, composerId: number): void =>
        stepSession(sessionId, (current) => (current.composer?.id === composerId ? null : current)),
      /** Undo of the triage that opened the draft. */
      dismiss: (confirmation: TriageInput): void => store.step((current) => (current?.confirmation === confirmation ? null : current)),
      setDiscardOpen: (sessionId: number, isOpen: boolean): void =>
        stepSession(sessionId, (current) =>
          current.discardConfirmationOpen === isOpen ? current : { ...current, discardConfirmationOpen: isOpen }),
      endComposer: (sessionId: number): void =>
        stepSession(sessionId, (current) =>
          current.composer === null && !current.discardConfirmationOpen
            ? current
            : { ...current, composer: null, discardConfirmationOpen: false }),
      startComposer: (sessionId: number): void =>
        stepSession(sessionId, (current) => (current.composer === null ? { ...current, composer: newComposer() } : current)),
      /** A published answer ends the undo of its opening; it closes the dialog only when it cleared the draft on screen. */
      settle: (sessionId: number, composerId: number, { draftCleared }: { draftCleared: boolean }): void => {
        const current = store.read();
        if (current?.id !== sessionId) return;
        current.dismissUndo();
        if (current.composer?.id !== composerId) return;
        if (draftCleared) close(sessionId);
        else patchComposer(sessionId, composerId, { sending: false, keptAfterSuccess: true });
      },
    };
  }, [store]);
  const { close, newComposer } = transitions;

  const foreignId = foreign ? stored.id : null;
  useLayoutEffect(() => {
    if (foreignId !== null) close(foreignId);
  }, [close, foreignId]);

  const openingActorId = canUsePublicComposer(confirmedMe) ? confirmedMe?.actor.id : undefined;
  const open = useCallback(
    (voc: VocListItem, dismissUndo: () => void, confirmation: TriageInput): void => {
      if (openingActorId === undefined || store.read() !== null) return;
      void queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(voc.id), exact: true, refetchType: 'none' });
      endPublishRefusal(queryClient, openingActorId, voc.primary_managed_system_id);
      store.step((current) => current ?? {
        id: store.nextId(),
        actorId: openingActorId,
        vocId: voc.id,
        managedSystemId: voc.primary_managed_system_id,
        confirmation,
        dismissUndo,
        composer: newComposer(),
        discardConfirmationOpen: false,
      });
    },
    [newComposer, openingActorId, queryClient, store],
  );

  return { ...transitions, session, held, setHeld, open };
}

export function TriagePublicUpdateDialog({
  controller,
  me,
  confirmedMe = me,
  sessionFailure,
  scopeAccess,
}: {
  controller: ReturnType<typeof useTriagePublicUpdate>;
  me?: MeResponse | null;
  confirmedMe?: MeResponse | null;
  /** The session read that failed (`useTriageGate`). */
  sessionFailure?: RereadFailure | null;
  /** What the screen's workspace-wide reads say about a System (`useTriageGate`). */
  scopeAccess?: (managedSystemId: string | undefined) => PublishAccess | undefined;
}): React.ReactElement {
  const { session, held, close, closeComposer, endComposer, patchComposer, setDiscardOpen, settle, startComposer } = controller;
  const publicUpdateId = session?.vocId ?? null;
  const detailQuery = useVocDetail(publicUpdateId);
  const readResult = useQueryReadResult(detailQuery, { queryKey: vocDetailQueryKey(publicUpdateId) });
  const voc = detailQuery.data !== undefined && 'description_rich_content' in detailQuery.data ? (detailQuery.data as VocDetailEnvelope) : null;
  const managedSystemId = session === null ? undefined : voc?.primary_managed_system_id ?? session.managedSystemId;
  const access = usePublicUpdateAccess({ managedSystemId, me, confirmedMe, sessionFailure, scopeAccess: scopeAccess?.(managedSystemId) });
  const activeComposer = session?.composer ?? null;
  const keepOnStatusChange = activeComposer !== null && (activeComposer.sending || activeComposer.dirty || activeComposer.keptAfterSuccess);
  const dialogOpen =
    session !== null &&
    !held &&
    access.state !== 'lost' &&
    (keepOnStatusChange ||
      detailQuery.isPending ||
      detailQuery.isFetching ||
      detailQuery.isError ||
      (detailQuery.isSuccess && (voc === null || voc.reporter_facing_status === 'received')));

  useEffect(() => {
    if (session === null) return;
    if (access.state === 'lost') {
      close(session.id);
      return;
    }
    // A final refusal, or an answer without the body, ends the composer that was shown.
    if (!detailQuery.isPending && voc === null && (session.composer !== null || session.discardConfirmationOpen)) {
      endComposer(session.id);
      return;
    }
    if (detailQuery.isPending || detailQuery.isFetching || !detailQuery.isSuccess) return;
    const isStillReceived = detailQuery.data?.reporter_facing_status === 'received';
    if (!isStillReceived && !keepOnStatusChange) close(session.id);
    else if (isStillReceived && voc !== null) startComposer(session.id);
  }, [access.state, close, detailQuery.data?.reporter_facing_status, detailQuery.isFetching, detailQuery.isPending, detailQuery.isSuccess, endComposer, keepOnStatusChange, session, startComposer, voc]);

  let content: React.ReactNode = null;
  if (session !== null && session.composer !== null && voc !== null && (voc.reporter_facing_status === 'received' || keepOnStatusChange)) {
    const { id: sessionId } = session;
    const { id: composerId } = session.composer;
    content = (
      <PublicUpdateComposer
        key={composerId}
        voc={voc}
        me={me}
        access={access}
        submissionBlocked={!readResult.confirmed || !detailQuery.isFetchedAfterMount || detailQuery.isFetching}
        initialNextStatus="reviewing"
        initialDraftDoc={initialPublicUpdateDoc()}
        focusOnOpen
        onPublishSettled={(result) => settle(sessionId, composerId, result)}
        onDirtyChange={(dirty) => patchComposer(sessionId, composerId, { dirty })}
        onSendingChange={(sending) => patchComposer(sessionId, composerId, { sending })}
        onRouteDiscard={() => closeComposer(sessionId, composerId)}
      />
    );
  } else if (detailQuery.isPending || (session?.composer === null && voc?.reporter_facing_status === 'received')) {
    content = <p className="text-sm text-text-muted">{VOC_TRIAGE_PUBLIC_UPDATE_COPY.loading}</p>;
  } else if (detailQuery.isError || voc === null) {
    content = (
      <div className="grid gap-2" role="alert">
        <p className="text-sm text-text-danger">{VOC_TRIAGE_PUBLIC_UPDATE_COPY.loadError}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void detailQuery.refetch()}>
          {VOC_TRIAGE_PUBLIC_UPDATE_COPY.retry}
        </Button>
      </div>
    );
  }

  return (
    <>
      {session !== null && (
        <Dialog
          open={dialogOpen}
          onOpenChange={(nextOpen) => {
            if (nextOpen) return;
            if (session.composer?.dirty) setDiscardOpen(session.id, true);
            else close(session.id);
          }}
        >
          <DialogContent data-testid="triage-public-update-dialog" className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{VOC_TRIAGE_PUBLIC_UPDATE_COPY.title}</DialogTitle>
              <DialogDescription>{VOC_TRIAGE_PUBLIC_UPDATE_COPY.description}</DialogDescription>
            </DialogHeader>
            {content}
          </DialogContent>
        </Dialog>
      )}
      <DirtyConfirmation
        open={session?.discardConfirmationOpen === true}
        onConfirm={() => {
          if (session !== null) close(session.id);
        }}
        onCancel={() => {
          if (session !== null) setDiscardOpen(session.id, false);
        }}
      />
    </>
  );
}

TriagePublicUpdateDialog.displayName = 'TriagePublicUpdateDialog';
