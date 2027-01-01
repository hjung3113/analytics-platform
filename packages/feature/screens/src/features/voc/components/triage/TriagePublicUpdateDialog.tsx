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
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type * as React from 'react';
import { canUsePublicComposer } from '../../hooks/useComposerVisibility';

interface ComposerState {
  id: number;
  dirty: boolean;
  sending: boolean;
  keptAfterSuccess: boolean;
}

export interface PublicUpdateSession {
  id: number;
  vocId: string;
  managedSystemId: string | undefined;
  dismissUndo: () => void;
  composer: ComposerState | null;
  discardConfirmationOpen: boolean;
}

const initialPublicUpdateDoc = (): TipTapDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill }] }],
});

export function useTriagePublicUpdate({ confirmedMe }: { confirmedMe?: MeResponse | null }) {
  const queryClient = useQueryClient();
  const nextIdRef = useRef(0);
  const [session, setSession] = useState<PublicUpdateSession | null>(null);
  const [held, setHeld] = useState(false);
  const sessionRef = useRef<PublicUpdateSession | null>(null);
  const mayPublish = canUsePublicComposer(confirmedMe);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const close = useCallback((sessionId?: number): void => {
    if (sessionId !== undefined && sessionRef.current?.id !== sessionId) return;
    sessionRef.current = null;
    setSession((prev) => (sessionId !== undefined && prev?.id !== sessionId ? prev : null));
  }, []);

  const reset = useCallback((): void => {
    setSession(null);
    setHeld(false);
  }, []);

  const replaceSession = useCallback((next: PublicUpdateSession): void => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const nextComposer = useCallback(
    (): ComposerState => ({ id: (nextIdRef.current += 1), dirty: false, sending: false, keptAfterSuccess: false }),
    [],
  );

  const open = useCallback(
    (voc: VocListItem, dismissUndo: () => void): void => {
      if (!mayPublish || sessionRef.current !== null) return;
      void queryClient.invalidateQueries({ queryKey: vocDetailQueryKey(voc.id), exact: true, refetchType: 'none' });
      const next: PublicUpdateSession = {
        id: (nextIdRef.current += 1),
        vocId: voc.id,
        managedSystemId: voc.primary_managed_system_id,
        dismissUndo,
        composer: nextComposer(),
        discardConfirmationOpen: false,
      };
      sessionRef.current = next;
      setSession(next);
    },
    [mayPublish, nextComposer, queryClient],
  );

  const dismiss = useCallback((vocId: string): void => {
    const current = sessionRef.current;
    if (current?.vocId === vocId) close(current.id);
  }, [close]);

  const updateComposer = useCallback(
    (sessionId: number, composerId: number, patch: Partial<Omit<ComposerState, 'id'>>): void => {
      setSession((prev) => {
        if (prev?.id !== sessionId || prev.composer?.id !== composerId) return prev;
        const next = { ...prev.composer, ...patch };
        if (
          next.dirty === prev.composer.dirty &&
          next.sending === prev.composer.sending &&
          next.keptAfterSuccess === prev.composer.keptAfterSuccess
        ) return prev;
        return { ...prev, composer: next };
      });
    },
    [],
  );

  const setDiscardOpen = useCallback((sessionId: number, isOpen: boolean): void => {
    setSession((prev) => (prev?.id === sessionId ? { ...prev, discardConfirmationOpen: isOpen } : prev));
  }, []);

  const handleSettled = useCallback(
    (sessionId: number, composerId: number, { draftCleared }: { draftCleared: boolean }): void => {
      const current = sessionRef.current;
      if (current?.id !== sessionId) return;
      current.dismissUndo();
      if (current.composer?.id !== composerId) return;
      if (draftCleared) close(sessionId);
      else updateComposer(sessionId, composerId, { sending: false, keptAfterSuccess: true });
    },
    [close, updateComposer],
  );

  return { session, held, open, dismiss, close, reset, setHeld, replaceSession, updateComposer, setDiscardOpen, handleSettled, nextComposer, sessionRef };
}

export function TriagePublicUpdateDialog({
  controller,
  me,
  confirmedMe = me,
  accessLost = false,
}: {
  controller: ReturnType<typeof useTriagePublicUpdate>;
  me?: MeResponse | null;
  confirmedMe?: MeResponse | null;
  accessLost?: boolean;
}): React.ReactElement {
  const { session, held, close, replaceSession, updateComposer, setDiscardOpen, handleSettled, nextComposer, sessionRef } = controller;
  const publicUpdateId = session?.vocId ?? null;
  const detailQuery = useVocDetail(publicUpdateId);
  const readResult = useQueryReadResult(detailQuery, { queryKey: vocDetailQueryKey(publicUpdateId) });
  const voc = detailQuery.data !== undefined && 'description_rich_content' in detailQuery.data ? (detailQuery.data as VocDetailEnvelope) : null;
  const mayPublish = canUsePublicComposer(confirmedMe);
  const retainPublicUpdate = canUsePublicComposer(me) || me === undefined;
  const activeComposer = session?.composer ?? null;
  const keepOnStatusChange = activeComposer !== null && (activeComposer.sending || activeComposer.dirty || activeComposer.keptAfterSuccess);
  const dialogOpen =
    session !== null &&
    !held &&
    retainPublicUpdate &&
    !accessLost &&
    (keepOnStatusChange ||
      detailQuery.isPending ||
      detailQuery.isFetching ||
      detailQuery.isError ||
      (detailQuery.isSuccess && (voc === null || voc.reporter_facing_status === 'received')));

  useEffect(() => {
    if (session === null) return;
    if (!retainPublicUpdate || accessLost) {
      close(session.id);
      return;
    }
    // A final refusal, or an answer without the body, ends the composer that was shown.
    if (!detailQuery.isPending && voc === null) {
      if (session.composer !== null || session.discardConfirmationOpen) {
        replaceSession({ ...session, composer: null, discardConfirmationOpen: false });
        return;
      }
    }
    if (detailQuery.isPending || detailQuery.isFetching || !detailQuery.isSuccess) return;
    const isStillReceived = detailQuery.data?.reporter_facing_status === 'received';
    if (!isStillReceived && !keepOnStatusChange) {
      close(session.id);
      return;
    }
    if (isStillReceived && voc !== null && session.composer === null) {
      replaceSession({ ...session, composer: nextComposer() });
    }
  }, [accessLost, close, detailQuery.data?.reporter_facing_status, detailQuery.isFetching, detailQuery.isPending, detailQuery.isSuccess, keepOnStatusChange, nextComposer, replaceSession, retainPublicUpdate, session, voc]);

  let content: React.ReactNode = null;
  if (session !== null && session.composer !== null && voc !== null && (voc.reporter_facing_status === 'received' || keepOnStatusChange)) {
    const { id: sessionId } = session;
    const { id: composerId } = session.composer;
    content = (
      <PublicUpdateComposer
        key={composerId}
        voc={voc}
        me={me}
        submissionBlocked={!mayPublish || !readResult.confirmed || !detailQuery.isFetchedAfterMount || detailQuery.isFetching}
        initialNextStatus="reviewing"
        initialDraftDoc={initialPublicUpdateDoc()}
        focusOnOpen
        onPublishSettled={(result) => handleSettled(sessionId, composerId, result)}
        onDirtyChange={(dirty) => updateComposer(sessionId, composerId, { dirty })}
        onSendingChange={(sending) => updateComposer(sessionId, composerId, { sending })}
        onRouteDiscard={() => {
          if (sessionRef.current?.composer?.id === composerId) close(sessionId);
        }}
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
        onConfirm={() => close(session?.id)}
        onCancel={() => {
          if (session !== null) setDiscardOpen(session.id, false);
        }}
      />
    </>
  );
}

TriagePublicUpdateDialog.displayName = 'TriagePublicUpdateDialog';
