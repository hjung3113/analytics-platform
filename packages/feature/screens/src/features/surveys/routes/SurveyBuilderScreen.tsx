// The Survey builder screen (data states, manage gate, Back with a dirty draft), free of the router so the standalone route and the
// platform bridge mount one definition (platform ADR-0071; #764 b). Title goes through the host seam; `onBack` is the host's (it decides
// the destination). A dirty draft is confirmed here for the screen's own Back control; leaving by any other path (browser back, menu
// switch) is the host's to guard: the standalone route adds a router blocker over `leaveGuard`; without one the draft is declared to the
// host seam's `useUnsavedGuard`, so the platform shell asks before a menu switch drops it (#2533).
// `canManage` is a display hint; the backend stays authoritative.

import { SurveyBuilder } from '../components/builder/SurveyBuilder';
import { ReadFailed, SurveyUnread, useSurveyUnread } from '../components/SurveyUnread';
import { useBuilderDirtyGuard } from '../components/builder/hooks/useBuilderDirtyGuard';
import { useSurveyHostTitle } from '../hooks/useSurveyHostTitle';
import {
  type SurveyDetailWithOutcomeLink,
  surveyKeys,
  useSurvey,
} from '../hooks/useSurveys';
import type { SurveyRead } from '../policy/resultsReadDenial';
import { useSurveyManageGate } from './SurveyPermissionGate';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { SURVEY_BUILDER_COPY } from '../../../lib/copy/survey-builder';
import { useManagedSystemNamesResult } from '../../../lib/cross-system/useManagedSystemNames';
import { useHostUnsavedGuard } from '../../../lib/host/host-seam';
import { useConfirmedQueryValue } from '../../../lib/query/useConfirmedQueryValue';
import { DirtyConfirmation, PermissionBlockedPanel } from '@ap/ui';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

export type SurveyBuilderLeaveGuard = ReturnType<typeof useBuilderDirtyGuard>;

export type SurveyBuilderScreenProps = {
  surveyId: string;
  /** Where Back (and a successful launch) goes; the host decides. */
  onBack: () => void;
  /** The host's own dirty guard, when it must read the draft state (the standalone route's router blocker). Absent = the screen keeps its own. */
  leaveGuard?: SurveyBuilderLeaveGuard;
};

export type SurveyBuilderViewProps = Omit<SurveyBuilderScreenProps, 'surveyId'> & {
  /** Optional Survey ID for gating before the first render with data. */
  surveyId?: string;
  /** The host's own read of the Survey. A host that already observes `useSurvey(surveyId)` passes it, so one key has one observer. */
  surveyQuery: ReturnType<typeof useSurvey>;
};

/** The screen over a Survey read the caller owns; calls no `useSurvey`. */
export function SurveyBuilderView({
  surveyId,
  surveyQuery: query,
  onBack,
  leaveGuard,
}: SurveyBuilderViewProps): React.ReactElement {
  const ownGuard = useBuilderDirtyGuard();
  const guard = leaveGuard ?? ownGuard;
  const gate = useSurveyManageGate(query.data?.primary_managed_system_id, query);
  const managedSystemNames = useManagedSystemNamesResult();
  const managedSystemNamesById = managedSystemNames.isSuccess
    ? managedSystemNames.namesById
    : undefined;
  useSurveyHostTitle(query, gate.canManage);
  const unread = useSurveyUnread(query);

  const effectiveId = surveyId ?? query.data?.id ?? '';
  const writeInFlight =
    useIsMutating({ mutationKey: surveyKeys.write(effectiveId) }) > 0;
  const selectSurvey = React.useCallback(
    (read: SurveyRead<SurveyDetailWithOutcomeLink>) => read.data,
    [],
  );
  const confirmed = useConfirmedQueryValue<
    SurveyRead<SurveyDetailWithOutcomeLink>,
    SurveyDetailWithOutcomeLink
  >(surveyKeys.detail(effectiveId), selectSurvey);
  // The cache drops the refused answer before the host's query observer can
  // deliver the error. Retire the editor as soon as that answer is withdrawn.
  const client = useQueryClient();
  const hasCachedAnswer = client.getQueryData(surveyKeys.detail(effectiveId)) !== undefined;

  const [openedId, setOpenedId] = React.useState<string | null>(null);
  const canStayOpen =
    hasCachedAnswer && !unread && Boolean(query.data) && gate.canManage && gate.gateState === undefined;
  if (!canStayOpen && openedId !== null) {
    setOpenedId(null);
  } else if (
    canStayOpen &&
    effectiveId &&
    openedId !== effectiveId &&
    !writeInFlight &&
    query.isFetchedAfterMount &&
    query.isSuccess &&
    confirmed.state === 'known' &&
    confirmed.value.id === effectiveId
  ) {
    setOpenedId(effectiveId);
  }

  const warmUnread = useSurveyUnread(query, {
    target: effectiveId,
    admitted: openedId === effectiveId,
  });
  const [focusEditorOnMount, setFocusEditorOnMount] = React.useState(false);
  if ((unread || (openedId !== effectiveId && warmUnread)) && !focusEditorOnMount) {
    setFocusEditorOnMount(true);
  }

  // A survey that settled without data is told first: its refusal moves the gate to a check that has no answer yet.
  if (unread) return <SurveyUnread query={query} />;
  if (!query.data || gate.gateState === 'loading') return <div className="p-6 text-sm text-text-muted">불러오는 중…</div>;
  if (!gate.canManage && gate.failure) {
    return <ReadFailed title={SURVEY_BUILDER_COPY.permissionCheckFailed} failure={gate.failure} />;
  }
  if (!gate.canManage)
    return (
      <div className="p-6">
        <PermissionBlockedPanel
          layout="card"
          state="blocked_not_requestable"
          category="설문 빌더"
          reason={PERMISSION_BLOCKED_REASONS.surveyBuilder}
        />
      </div>
    );

  // Do not open the editor while a write for this survey is running or before a fresh read is confirmed.
  if (openedId !== effectiveId) {
    if (warmUnread && !writeInFlight) {
      return <SurveyUnread query={query} />;
    }
    return <div className="p-6 text-sm text-text-muted">불러오는 중…</div>;
  }

  const effectiveFailure =
    gate.failure ??
    (confirmed.state === 'unknown' && !confirmed.pending && query.fetchStatus === 'paused'
      ? {
          count: query.errorUpdateCount,
          retrying: false,
          onRetry: () => {
            void query.refetch();
          },
        }
      : undefined);

  return (
    <BuilderEditor key={query.data.id} guard={guard} hostOwnsGuard={leaveGuard !== undefined} onBack={onBack}>
      {(handlers) => (
        <SurveyBuilder
          sharedRead={confirmed.state === 'known' ? confirmed : { ...confirmed, value: query.data }}
          writeInFlight={writeInFlight}
          canManage
          focusOnMount={focusEditorOnMount}
          {...(gate.gateState ? { gateState: gate.gateState } : {})}
          {...(effectiveFailure ? { failure: effectiveFailure } : {})}
          managedSystemNamesById={managedSystemNamesById}
          {...handlers}
        />
      )}
    </BuilderEditor>
  );
}

/**
 * The dirty state, the host guard and the Back confirmation live exactly as long as the mounted editor. Only a refusal of the Survey or
 * of its manage gate, another Survey or another Managed System of it unmounts it, and with it the draft, so nothing keeps asking about
 * a draft the person can no longer reach (#2533). A read that fails in passing leaves the editor, the draft and the leave question in place (#4791).
 */
function BuilderEditor({
  guard,
  hostOwnsGuard,
  onBack,
  children,
}: {
  guard: SurveyBuilderLeaveGuard;
  /** The host blocks leaving itself over `guard` (the standalone route); otherwise the draft is declared to the host seam's guard. */
  hostOwnsGuard: boolean;
  onBack: () => void;
  children: (handlers: { onBack: () => void; onDirtyChange: (dirty: boolean) => void }) => React.ReactElement;
}): React.ReactElement {
  const { dirtyRef, setDirty } = guard;
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [hostDirty, setHostDirty] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);
  useHostUnsavedGuard(hostDirty && !hostOwnsGuard);
  const onBackRef = React.useRef(onBack);
  React.useEffect(() => { onBackRef.current = onBack; });
  // A confirmed Back runs after the commit that dropped the host guard, so the shell does not ask a second time.
  React.useEffect(() => { if (leaving) { setLeaving(false); onBackRef.current(); } }, [leaving]);
  React.useEffect(() => () => setDirty(false), [setDirty]);
  const onDirtyChange = React.useCallback((next: boolean) => { setDirty(next); setHostDirty(next); }, [setDirty]);

  const handleBack = (): void => {
    if (dirtyRef.current) setConfirmOpen(true);
    else onBack();
  };
  const confirmBack = (): void => {
    setConfirmOpen(false);
    // Clears the guard first, so a host blocker lets the navigation through.
    setDirty(false);
    setHostDirty(false);
    setLeaving(true);
  };

  return (
    <>
      {children({ onBack: handleBack, onDirtyChange })}
      <DirtyConfirmation
        open={confirmOpen}
        onConfirm={confirmBack}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

/** The bridge entry: a host that owns no Survey read gets the view over its own `useSurvey`. */
export function SurveyBuilderScreen({
  surveyId,
  ...rest
}: SurveyBuilderScreenProps): React.ReactElement {
  return <SurveyBuilderView surveyId={surveyId} surveyQuery={useSurvey(surveyId)} {...rest} />;
}
