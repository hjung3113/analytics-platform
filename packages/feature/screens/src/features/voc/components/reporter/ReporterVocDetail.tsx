// ReporterVocDetail — one VOC as its reporter sees it, for the platform 내 VOC page (platform ADR-0071).
//
// The backend sends a reporter who also holds an operator capability the operator envelope (severity,
// owner, triage state, internal comments), and VocDetailPanel draws Triage, Finding and composers by
// role. This screen draws a fixed allowlist whatever the envelope holds. The one write it offers is the
// Reporter Reply on the signed-in actor's own VOC (09-permission-access: every role); no public update,
// internal comment, triage or Finding is drawn here.

import { type VocDetailEnvelope, isTipTapDocBlank } from '@ap/feature-shared';
import { PanelSectionTitle, type TipTapDoc, useFormSurface } from '@ap/ui';
import { type MeResponse, useMeBridge } from '../../../../lib/api/me';
import { classifyActorDirectory } from '../../../../lib/cross-system/actorDirectoryState';
import { type SignedInActor, useSignedInActor } from '../../../../lib/cross-system/useSignedInActor';
import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import * as React from 'react';
import { useComposerDraft } from '../../hooks/useComposerDraft';
import { LinkedEntityTrailSection } from '../detail/LinkedEntityTrailSection';
import { LinkedExecutionSection } from '../detail/LinkedExecutionSection';
import { PublicTimeline } from '../detail/PublicTimeline';
import {
  ReaderVocFailed,
  ReaderVocLayout,
  ReaderVocLoading,
  ReaderVocNotFound,
  type ReaderVocVariant,
  useReadingOrder,
} from '../detail/ReaderVocLayout';
import { ReporterReplyComposer } from '../detail/ReporterReplyComposer';
import { type RereadFailure, type RereadQuery, rereadFailure, useReadAgain } from '../detail/RereadFailedNotice';

export interface ReporterVocDetailProps {
  vocId: string;
  /** Name of its Managed System, from the caller's answer: this detail's own answer carries only the ID. */
  systemName?: string;
  /** The caller's public-projection read supplying `systemName`, joined into the re-read notice when present. */
  publicRead?: RereadQuery;
  variant?: ReaderVocVariant;
  /** Actions of the page, drawn in the header line and while it loads. */
  actions?: React.ReactNode;
  /** The actions when the VOC is not found or did not load. Default: `actions`. */
  unavailableActions?: React.ReactNode;
}

export function ReporterVocDetail({
  vocId,
  systemName,
  publicRead,
  variant = 'page',
  actions,
  unavailableActions = actions,
}: ReporterVocDetailProps): React.ReactElement {
  const detail = useVocDetail(vocId);
  const { data, isLoading, isPending, fetchStatus, isError, error } = detail;
  const me = useSignedInActor();
  const detailWaiting = isLoading || (isPending && fetchStatus === 'paused');
  const meWaiting = me.isLoading || (me.isPending && me.fetchStatus === 'paused');
  const detailLost = isError && data === undefined;
  // A 403 or 404 on the session read keeps the identity in the cache for other screens, but not this VOC on screen.
  const actorLost = me.isError && (me.data === undefined || withdrawsRecord(me.error));
  // The composer and ownership guard use two projections of the same session read.
  const session = useMeBridge();
  // Read here, beside the detail and not after it, so the names do not arrive one round trip later.
  const workspaceActors = useWorkspaceActors();

  const readAgain = useReadAgain(vocId, detail, me);

  const ownVocShown =
    !readAgain.retrying &&
    !detailWaiting &&
    !(meWaiting && !detailLost) &&
    !detailLost &&
    !actorLost &&
    data !== undefined &&
    'title' in data &&
    me.data !== undefined &&
    data.reporter_id === me.data.id;
  // Keep typed reply text while the detail is re-read for the same VOC and actor; drop it on refusal, summary, final failure or retry.
  const keepDraft = ownVocShown || (!readAgain.retrying && (detailWaiting || (meWaiting && !detailLost)));
  const replyDraft = useComposerDraft(
    keepDraft ? `${vocId.toLowerCase()}:${me.data?.id ?? ''}` : `${vocId.toLowerCase()}:cleared`,
  );
  const liftedReplyGuard = useFormSurface({
    values: { reply: replyDraft.state.reply },
    dirty: !isTipTapDocBlank(replyDraft.state.reply),
    active: !ownVocShown && keepDraft,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onRouteDiscard: () => {
      replyDraft.clearAll();
    },
  });

  if (readAgain.retrying) return <ReaderVocFailed actions={unavailableActions} failure={readAgain} />;
  if (detailWaiting || (meWaiting && !detailLost)) {
    return (
      <>
        <ReaderVocLoading actions={actions} />
        {liftedReplyGuard.confirmation}
      </>
    );
  }
  if (detailLost || actorLost) {
    return detailLost && (error as { code?: string } | null)?.code === 'not_found.record' ? (
      <ReaderVocNotFound actions={unavailableActions} />
    ) : (
      <ReaderVocFailed actions={unavailableActions} failure={readAgain} />
    );
  }
  // A summary envelope (no title) is a VOC the actor may not read: say nothing more than "not found".
  if (data === undefined || !('title' in data)) return <ReaderVocNotFound actions={unavailableActions} />;
  // 내 VOC shows the signed-in user's own VOCs only. An operator may read any VOC (the server allows it), but not here:
  // a foreign VOC is "not found", with nothing of it drawn.
  if (me.data === undefined || data.reporter_id !== me.data.id) return <ReaderVocNotFound actions={unavailableActions} />;

  return (
    <OwnVoc
      key={data.id}
      voc={data}
      systemName={systemName}
      me={me.data}
      session={session.data}
      workspaceActors={workspaceActors}
      variant={variant}
      actions={actions}
      failure={rereadFailure(detail, me, ...(publicRead ? [publicRead] : []))}
      replyDraftDoc={replyDraft.state.reply}
      onReplyDraftChange={(doc) => replyDraft.setDraft('reply', doc)}
      onClearSentReplyDraft={(sentDoc) => replyDraft.clearDraft('reply', sentDoc)}
    />
  );
}

interface OwnVocProps {
  voc: VocDetailEnvelope;
  systemName: string | undefined;
  me: SignedInActor;
  session: MeResponse | undefined;
  workspaceActors: ReturnType<typeof useWorkspaceActors>;
  variant: ReaderVocVariant;
  actions: React.ReactNode;
  failure: RereadFailure | null;
  replyDraftDoc: TipTapDoc | null;
  onReplyDraftChange: (doc: TipTapDoc | null) => void;
  onClearSentReplyDraft: (sentDoc: TipTapDoc) => void;
}

function OwnVoc({
  voc,
  systemName,
  me,
  session,
  workspaceActors,
  variant,
  actions,
  failure,
  replyDraftDoc,
  onReplyDraftChange,
  onClearSentReplyDraft,
}: OwnVocProps): React.ReactElement {
  const actors = workspaceActors.actors;
  const actorNamesById = React.useMemo(
    () => new Map((actors ?? []).map((actor) => [actor.id, actor.display_name])),
    [actors],
  );
  const actorsById = React.useMemo(() => new Map((actors ?? []).map((actor) => [actor.id, actor])), [actors]);
  const entries = voc.conversation_timeline.filter(
    (entry) => entry.kind === 'public_update' || entry.kind === 'reporter_reply',
  );
  const order = useReadingOrder(entries);

  return (
    <ReaderVocLayout
      testId="reporter-voc-detail"
      voc={voc}
      systemName={systemName}
      variant={variant}
      actions={actions}
      failure={failure}
      order={order}
      conversation={
        <>
          <PanelSectionTitle>대화</PanelSectionTitle>
          <PublicTimeline
            vocId={voc.id}
            inline={entries}
            hasMore={voc.conversation_page.has_more}
            actorNamesById={actorNamesById}
            actorsById={actorsById}
            actorDirectoryState={classifyActorDirectory(workspaceActors)}
            meActor={session?.actor ?? me}
            order={order}
          />
          {session !== undefined && session.actor.id === voc.reporter_id ? (
            <div className="mt-4" data-testid="reporter-voc-reply">
              <ReporterReplyComposer
                voc={voc}
                me={session}
                draftDoc={replyDraftDoc}
                onDraftChange={onReplyDraftChange}
                onClearSentDraft={onClearSentReplyDraft}
              />
            </div>
          ) : null}
        </>
      }
    >
      <LinkedExecutionSection voc={voc} isReporterContext />
      <LinkedEntityTrailSection
        links={voc.links ?? []}
        trails={voc.linked_execution.trails}
        isReporterContext
      />
    </ReaderVocLayout>
  );
}
