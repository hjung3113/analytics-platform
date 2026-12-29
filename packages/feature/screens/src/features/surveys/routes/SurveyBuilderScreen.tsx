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
import { surveyKeys, useSurvey } from '../hooks/useSurveys';
import { useSurveyManageGate } from './SurveyPermissionGate';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { SURVEY_BUILDER_COPY } from '../../../lib/copy/survey-builder';
import { SURVEY_READ_COPY } from '../../../lib/copy/survey-read';
import { useManagedSystemNamesResult } from '../../../lib/cross-system/useManagedSystemNames';
import { useHostUnsavedGuard } from '../../../lib/host/host-seam';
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
  /** The host's own read of the Survey. A host that already observes `useSurvey(surveyId)` passes it, so one key has one observer. */
  surveyQuery: ReturnType<typeof useSurvey>;
};

/** The screen over a Survey read the caller owns; calls no `useSurvey`. */
export function SurveyBuilderView({
  surveyQuery: query,
  onBack,
  leaveGuard,
}: SurveyBuilderViewProps): React.ReactElement {
  const ownGuard = useBuilderDirtyGuard();
  const guard = leaveGuard ?? ownGuard;
  const queryClient = useQueryClient();
  const activeSurveyId = query.data?.id;
  const isSavingSurvey =
    useIsMutating({
      mutationKey: activeSurveyId ? surveyKeys.save(activeSurveyId) : ['surveys', '__none__', 'save'],
      exact: true,
    }) > 0;
  const isInvalidated = activeSurveyId
    ? (queryClient.getQueryState(surveyKeys.detail(activeSurveyId))?.isInvalidated ?? false)
    : false;
  const [openedSurveyId, setOpenedSurveyId] = React.useState<string | null>(null);
  const gate = useSurveyManageGate(query.data?.primary_managed_system_id, query);
  const managedSystemNames = useManagedSystemNamesResult();
  const managedSystemNamesById = managedSystemNames.isSuccess
    ? managedSystemNames.namesById
    : undefined;
  useSurveyHostTitle(query, gate.canManage);
  const unread = useSurveyUnread(query);

  // A survey that settled without data is told first: its refusal moves the gate to a check that has no answer yet.
  if (unread) {
    if (openedSurveyId !== null) setOpenedSurveyId(null);
    return <SurveyUnread query={query} />;
  }
  if (!query.data || gate.gateState === 'loading') {
    if (openedSurveyId !== null) setOpenedSurveyId(null);
    return <div className="p-6 text-sm text-text-muted">불러오는 중…</div>;
  }
  if (!gate.canManage && gate.failure) {
    if (openedSurveyId !== null) setOpenedSurveyId(null);
    return <ReadFailed title={SURVEY_BUILDER_COPY.permissionCheckFailed} failure={gate.failure} />;
  }
  if (!gate.canManage) {
    if (openedSurveyId !== null) setOpenedSurveyId(null);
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
  }

  // Wait for any in-flight save and a post-write read before opening the editor for the first time.
  // An editor that is already open stays open so a passing background read failure keeps the draft (#4791).
  if (openedSurveyId !== query.data.id) {
    if (isSavingSurvey) {
      return <div className="p-6 text-sm text-text-muted">불러오는 중…</div>;
    }
    if (isInvalidated) {
      if (query.isError && query.isFetchedAfterMount) {
        return (
          <ReadFailed
            title={SURVEY_READ_COPY.loadFailed}
            failure={{
              count: query.errorUpdateCount,
              retrying: query.isFetching,
              onRetry: () => void query.refetch(),
            }}
          />
        );
      }
      return <div className="p-6 text-sm text-text-muted">불러오는 중…</div>;
    }
    setOpenedSurveyId(query.data.id);
  }

  return (
    <BuilderEditor key={query.data.id} guard={guard} hostOwnsGuard={leaveGuard !== undefined} onBack={onBack}>
      {(handlers) => (
        <SurveyBuilder
          survey={query.data}
          canManage
          {...(gate.gateState ? { gateState: gate.gateState } : {})}
          {...(gate.failure ? { failure: gate.failure } : {})}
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
  return <SurveyBuilderView surveyQuery={useSurvey(surveyId)} {...rest} />;
}
