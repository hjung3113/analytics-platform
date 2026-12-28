// ReporterVocDetail — one VOC as its reporter sees it, for the platform 내 VOC page (platform ADR-0071).
//
// The backend sends a reporter who also holds an operator capability the operator envelope (severity,
// owner, triage state, internal comments), and VocDetailPanel draws Triage, Finding and composers by
// role. This screen draws a fixed allowlist whatever the envelope holds. The one write it offers is the
// Reporter Reply on the signed-in actor's own VOC (09-permission-access: every role); no public update,
// internal comment, triage or Finding is drawn here.

import type { VocDetailEnvelope } from '@ap/feature-shared';
import { type MeResponse, useMeBridge } from '../../../../lib/api/me';
import { classifyActorDirectory } from '../../../../lib/cross-system/actorDirectoryState';
import { type SignedInActor, useSignedInActor } from '../../../../lib/cross-system/useSignedInActor';
import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { PanelSectionTitle } from '@ap/ui';
import * as React from 'react';
import { LinkedEntityTrailSection } from '../detail/LinkedEntityTrailSection';
import { LinkedExecutionSection } from '../detail/LinkedExecutionSection';
import { PublicTimeline } from '../detail/PublicTimeline';
import {
  ReaderVocFailed,
  ReaderVocLayout,
  ReaderVocLoading,
  ReaderVocNotFound,
  type ReaderVocVariant,
  useReaderDetailFocusFallback,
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
  const { data, isLoading, isPending, isError, error } = detail;
  const me = useSignedInActor();
  const detailLost = isError && data === undefined;
  // A 403 or 404 on the session read keeps the identity in the cache for other screens, but not this VOC on screen.
  const actorLost = me.isError && (me.data === undefined || withdrawsRecord(me.error));
  // The composer and ownership guard use two projections of the same session read.
  const session = useMeBridge();
  // Read here, beside the detail and not after it, so the names do not arrive one round trip later.
  const workspaceActors = useWorkspaceActors();

  const readAgain = useReadAgain(vocId, detail, me);
  const watchDetail = useReaderDetailFocusFallback();
  const detailLoading = Boolean(vocId) && (isPending || isLoading);
  const actorLoading = Boolean(vocId) && (me.isPending || me.isLoading);

  let branchKey: string;
  let content: React.ReactElement;
  if (readAgain.retrying) {
    branchKey = 'failed';
    content = <ReaderVocFailed actions={unavailableActions} failure={readAgain} />;
  } else if (detailLoading || (actorLoading && !detailLost)) {
    branchKey = 'loading';
    content = <ReaderVocLoading actions={actions} />;
  } else if (detailLost || actorLost) {
    const isNotFound = detailLost && (error as { code?: string } | null)?.code === 'not_found.record';
    branchKey = isNotFound ? 'not-found' : 'failed';
    content = isNotFound ? (
      <ReaderVocNotFound actions={unavailableActions} />
    ) : (
      <ReaderVocFailed actions={unavailableActions} failure={readAgain} />
    );
  } else if (data === undefined || !('title' in data)) {
    // A summary envelope (no title) is a VOC the actor may not read: say nothing more than "not found".
    branchKey = 'not-found';
    content = <ReaderVocNotFound actions={unavailableActions} />;
  } else if (me.data === undefined || data.reporter_id !== me.data.id) {
    // 내 VOC shows the signed-in user's own VOCs only. An operator may read any VOC (the server allows it), but not here:
    // a foreign VOC is "not found", with nothing of it drawn.
    branchKey = 'not-found';
    content = <ReaderVocNotFound actions={unavailableActions} />;
  } else {
    branchKey = `own:${data.id}`;
    content = (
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
      />
    );
  }
  return <div key={branchKey} ref={watchDetail}>{content}</div>;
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
}

function OwnVoc({ voc, systemName, me, session, workspaceActors, variant, actions, failure }: OwnVocProps): React.ReactElement {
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
              <ReporterReplyComposer voc={voc} me={session} />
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
