// ConversationTimeline — tabbed public / internal conversation view.

import type { VocDetailEnvelope } from '@ap/feature-shared';
import type { ActorDirectoryState } from '../../../../lib/cross-system/actorDirectoryState';
import { alignVocConversationEntries } from '../../../../lib/cross-system/clearVocConversations';
import { TabsList, TabsTrigger } from '../../../../ui/index';
import { PanelSectionTitle, Tabs, TabsContent } from '@ap/ui';
import * as React from 'react';
import { InternalTimeline } from './InternalTimeline';
import { PublicTimeline } from './PublicTimeline';
import type { TimelineActor } from './TimelineEntry';

/** One event that names a conversation tab; a new `seq` is a new event, also for the same tab. */
export interface ConversationTabSignal {
  tab: 'public' | 'internal';
  seq: number;
}

export interface ConversationTimelineProps {
  voc: VocDetailEnvelope;
  canTriage: boolean;
  triageDenied?: boolean;
  actorNamesById?: ReadonlyMap<string, string> | undefined;
  actorsById?: ReadonlyMap<string, TimelineActor> | undefined;
  actorDirectoryState?: ActorDirectoryState | undefined;
  meActor?: { id: string; display_name: string; email?: string | null | undefined } | null | undefined;
  /** Latest successful post selects 공개, or 내부 when canTriage permits it. */
  postSignal?: ConversationTabSignal;
  /** The person chose a tab here; a post or the end of triage access does not call it. */
  onTabChosen?: (tab: ConversationTabSignal['tab']) => void;
}

export function ConversationTimeline({
  voc,
  canTriage,
  triageDenied = false,
  actorNamesById,
  actorsById,
  actorDirectoryState,
  meActor,
  postSignal,
  onTabChosen,
}: ConversationTimelineProps): React.ReactElement {
  const [selectedTab, setSelectedTab] = React.useState<'public' | 'internal'>('public');
  const [seenPostSeq, setSeenPostSeq] = React.useState(postSignal?.seq);
  if (seenPostSeq !== postSignal?.seq) {
    setSeenPostSeq(postSignal?.seq);
    if (postSignal && (postSignal.tab === 'public' || canTriage)) {
      setSelectedTab(postSignal.tab);
    }
  }
  const publicTabRef = React.useRef<HTMLButtonElement>(null);
  const internalTabRef = React.useRef<HTMLButtonElement>(null);
  const internalContentRef = React.useRef<HTMLDivElement>(null);
  const focusWasInInternalRef = React.useRef(false);
  const previousCanTriageRef = React.useRef(canTriage);

  React.useLayoutEffect(() => {
    if (!canTriage) {
      setSelectedTab('public');
      if (previousCanTriageRef.current && focusWasInInternalRef.current) {
        publicTabRef.current?.focus();
      }
    }
    previousCanTriageRef.current = canTriage;
  }, [canTriage]);

  const publicEntries = alignVocConversationEntries(
    voc.conversation_timeline.filter((e) => e.kind === 'public_update' || e.kind === 'reporter_reply'),
    { canTriage: !triageDenied, vocReporterId: voc.reporter_id, meActorId: meActor?.id ?? null },
  );
  const internalEntries = voc.conversation_timeline.filter((e) => e.kind === 'internal_comment');

  return (
    <div>
      <PanelSectionTitle>대화</PanelSectionTitle>
      <Tabs
        value={canTriage ? selectedTab : 'public'}
        onValueChange={(value) => {
          const tab = value as ConversationTabSignal['tab'];
          setSelectedTab(tab);
          onTabChosen?.(tab);
        }}
        className="w-full"
        onFocusCapture={(event: React.FocusEvent<HTMLDivElement>) => {
          const target = event.target;
          focusWasInInternalRef.current =
            target instanceof Node &&
            (internalTabRef.current?.contains(target) === true ||
              internalContentRef.current?.contains(target) === true);
        }}
        onBlurCapture={(event: React.FocusEvent<HTMLDivElement>) => {
          const nextTarget = event.relatedTarget;
          if (!(nextTarget instanceof Node)) {
            if (canTriage) focusWasInInternalRef.current = false;
            return;
          }
          if (!event.currentTarget.contains(nextTarget)) {
            if (canTriage) focusWasInInternalRef.current = false;
            return;
          }
          focusWasInInternalRef.current =
            internalTabRef.current?.contains(nextTarget) === true ||
            internalContentRef.current?.contains(nextTarget) === true;
        }}
      >
        <TabsList>
          <TabsTrigger ref={publicTabRef} value="public">
            신고자 대화
          </TabsTrigger>
          {canTriage && (
            <TabsTrigger ref={internalTabRef} value="internal">
              내부
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="public">
          <PublicTimeline
            vocId={voc.id}
            inline={publicEntries}
            hasMore={voc.conversation_page.has_more}
            triageDenied={triageDenied}
            vocReporterId={voc.reporter_id}
            actorNamesById={actorNamesById}
            actorsById={actorsById}
            actorDirectoryState={actorDirectoryState}
            meActor={meActor}
            order="oldest-first"
          />
        </TabsContent>
        {canTriage && (
          <TabsContent ref={internalContentRef} value="internal">
            <InternalTimeline
              vocId={voc.id}
              inline={internalEntries}
              hasMore={voc.conversation_page.has_more}
              actorNamesById={actorNamesById}
              actorsById={actorsById}
              actorDirectoryState={actorDirectoryState}
              meActor={meActor}
              order="oldest-first"
            />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
