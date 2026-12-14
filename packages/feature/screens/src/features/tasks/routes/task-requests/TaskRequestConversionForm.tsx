import { TASK_PRIORITY_LABELS } from '../../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { TASK_REQUEST_COPY } from '../../../../lib/copy/task-requests';
import { MILESTONE_LABEL, RESPONSIBILITY_COPY, TASK_MILESTONE_COPY } from '../../../../lib/copy/tasks';
import { shortId } from '../../../../lib/identity';
import type { TaskPriority } from '@ap/feature-shared';
import {
  Button,
  DatePicker,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  personFallbackLabel,
  useImeEnterGuard,
} from '@ap/ui';
import * as React from 'react';

import { useResponsibilityIdentityNames } from '../../components/ResponsibilityEditor';

import type { NameMaps } from './TaskRequestRow';
import { TASK_PRIORITIES, type UseTaskRequestConversionResult } from './useTaskRequestConversion';

const NO_SELECTION = '__none__';
const UNRESOLVED_ANALYTICS_AREA = '__analytics_area_unresolved__';
const ANALYTICS_AREA_HINT_ID = 'task-request-convert-analytics-area-hint';

function CandidateTeamOptions({ ids, names }: { ids: readonly string[]; names: NameMaps }) {
  const identity = useResponsibilityIdentityNames(null, ids);
  return ids.map((id) => (
    <SelectItem key={id} value={id}>
      {identity.teamName(id) ?? names.teamsById?.[id]?.name ?? `팀 ${shortId(id)}`}
    </SelectItem>
  ));
}

type AutomaticTarget =
  | { kind: 'actor'; id: string }
  | { kind: 'team'; id: string; source: 'managed_system' | 'analytics_area' }
  | { kind: 'unassigned' }
  | { kind: 'unknown' };

function resolveAutomaticTarget(
  conversion: UseTaskRequestConversionResult,
  names: NameMaps,
): AutomaticTarget {
  const system = names.managedSystemsById[conversion.managedSystemId];
  if (!system) return { kind: 'unknown' };
  const hasOwnerActor = Boolean(system.defaultOwnerActorId);
  const hasOwnerTeam = Boolean(system.defaultOwnerTeamId);
  // Matches server resolveTaskResponsibility(workflow='task'): Managed System owner (exclusive actor or team) → Analytics Area owner team → unassigned.
  if (hasOwnerActor !== hasOwnerTeam) {
    if (system.defaultOwnerActorId) return { kind: 'actor', id: system.defaultOwnerActorId };
    if (system.defaultOwnerTeamId) {
      return { kind: 'team', id: system.defaultOwnerTeamId, source: 'managed_system' };
    }
  }
  if (conversion.analyticsAreaSelection.kind === 'active') {
    if (conversion.analyticsAreas === undefined) return { kind: 'unknown' };
    const activeAreaId = conversion.analyticsAreaSelection.id;
    const area = conversion.analyticsAreas.find((candidate) => candidate.id === activeAreaId);
    if (area?.owner_team_id) {
      return { kind: 'team', id: area.owner_team_id, source: 'analytics_area' };
    }
  }
  return { kind: 'unassigned' };
}

function AutomaticAssigneePreview({
  conversion,
  names,
}: {
  conversion: UseTaskRequestConversionResult;
  names: NameMaps;
}) {
  const target = resolveAutomaticTarget(conversion, names);
  const identity = useResponsibilityIdentityNames(
    target.kind === 'actor' ? target.id : null,
    target.kind === 'team' ? [target.id] : [],
  );
  if (target.kind === 'unknown') return null;

  let text: string;
  switch (target.kind) {
    case 'actor': {
      const name =
        identity.actorName(target.id) ?? names.actorsById[target.id]?.display_name ?? GLOSSARY.unknownUser;
      text = TASK_REQUEST_COPY.automaticTargetActor(name);
      break;
    }
    case 'team': {
      const name =
        identity.teamName(target.id) ?? names.teamsById?.[target.id]?.name ?? TASK_REQUEST_COPY.unknownTeam;
      text =
        target.source === 'managed_system'
          ? TASK_REQUEST_COPY.automaticTargetSystemTeam(name)
          : TASK_REQUEST_COPY.automaticTargetAreaTeam(name);
      break;
    }
    case 'unassigned':
      text = TASK_REQUEST_COPY.automaticTargetUnassigned;
      break;
  }

  return (
    <p className="text-xs text-text-secondary" data-testid="task-request-convert-automatic-target">
      {text}
    </p>
  );
}

function AssigneePicker({ conversion }: { conversion: UseTaskRequestConversionResult }) {
  const { assigneeCandidates } = conversion;
  const [retryStarted, setRetryStarted] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const retryButton = React.useRef<HTMLButtonElement>(null);
  const picker = React.useRef<HTMLButtonElement>(null);
  const lookupErrorId = React.useId();
  const ready = assigneeCandidates.kind === 'ready';
  const failed = assigneeCandidates.kind === 'error';
  const loading = assigneeCandidates.kind === 'loading';
  const canShowPicker = ready || (loading && assigneeCandidates.hasCachedResult && !retryStarted);
  const [hasShownPicker, setHasShownPicker] = React.useState(canShowPicker);
  const showPicker = hasShownPicker || canShowPicker;

  if (canShowPicker && !hasShownPicker) setHasShownPicker(true);
  if (!ready && open) setOpen(false);

  React.useLayoutEffect(() => {
    if (!retryStarted || assigneeCandidates.kind !== 'ready') return;
    // Retry stays mounted until the picker is available, so focus can move directly between them.
    if (retryButton.current === retryButton.current?.ownerDocument.activeElement) {
      picker.current?.focus();
    }
    setRetryStarted(false);
  }, [assigneeCandidates.kind, retryStarted]);

  return (
    <>
      <output className={loading && !showPicker ? 'text-xs text-text-muted' : 'sr-only'}>
        {loading ? TASK_REQUEST_COPY.assigneesLoading : null}
      </output>
      {showPicker && (
        <Select
          open={ready && open}
          onOpenChange={(next) => setOpen(ready && next)}
          value={ready ? conversion.assigneeId || NO_SELECTION : ''}
          onValueChange={(value) => {
            if (ready) conversion.setAssigneeId(value === NO_SELECTION ? '' : value);
          }}
        >
          <SelectTrigger
            ref={picker}
            aria-label={RESPONSIBILITY_COPY.actor}
            aria-disabled={!ready || undefined}
            aria-busy={loading || undefined}
            aria-describedby={failed ? lookupErrorId : undefined}
          >
            <SelectValue placeholder={loading ? TASK_REQUEST_COPY.assigneesLoading : RESPONSIBILITY_COPY.selectActor} />
          </SelectTrigger>
          {ready && (
            <SelectContent>
              <SelectItem value={NO_SELECTION}>{RESPONSIBILITY_COPY.selectActor}</SelectItem>
              {assigneeCandidates.actors.map((actor) => (
                <SelectItem key={actor.id} value={actor.id}>
                  {personFallbackLabel({
                    id: actor.id,
                    displayName: actor.display_name,
                    email: actor.email,
                  })}
                </SelectItem>
              ))}
              {conversion.assigneeSelectionUnavailable && conversion.assigneeId !== '' && (
                <SelectItem value={conversion.assigneeId} disabled>
                  확인할 수 없음
                </SelectItem>
              )}
            </SelectContent>
          )}
        </Select>
      )}
      {(failed || retryStarted) && (
        <div className="flex items-center gap-2">
          {failed && (
            <p id={lookupErrorId} role="alert" className="text-xs text-accent-danger">
              {TASK_REQUEST_COPY.assigneesLoadFailed}
            </p>
          )}
          <Button
            ref={retryButton}
            type="button"
            size="sm"
            aria-disabled={!failed || undefined}
            aria-busy={loading || undefined}
            onClick={() => {
              if (!failed) return;
              setRetryStarted(true);
              assigneeCandidates.retry();
            }}
          >
            {TASK_REQUEST_COPY.retry}
          </Button>
        </div>
      )}
    </>
  );
}

export function TaskRequestConversionForm({
  conversion,
  teamCandidates,
  names,
}: {
  conversion: UseTaskRequestConversionResult;
  /** Team ids already known in context (Managed System defaults, queue teams). */
  teamCandidates: readonly string[];
  names: NameMaps;
}) {
  const ime = useImeEnterGuard();
  React.useEffect(() => {
    conversion.titleInputRef.current?.focus();
  }, [conversion.titleInputRef]);
  const candidateTeamIds = [
    ...new Set([...teamCandidates, ...(conversion.teamId ? [conversion.teamId] : [])]),
  ];
  const analyticsAreaValue =
    conversion.analyticsAreaSelection.kind === 'active'
      ? conversion.analyticsAreaSelection.id
      : conversion.analyticsAreaSelection.kind === 'none'
        ? NO_SELECTION
        : UNRESOLVED_ANALYTICS_AREA;
  const analyticsAreaHint =
    conversion.analyticsAreaUnresolvedReason === 'source-unavailable'
      ? '원본 Finding의 분석 영역이 보관되어 있습니다. 다른 분석 영역을 선택하거나 없음을 선택하세요.'
      : conversion.analyticsAreaUnresolvedReason === 'selection-unavailable'
        ? '선택한 분석 영역을 더 이상 사용할 수 없습니다. 다른 분석 영역을 선택하거나 없음을 선택하세요.'
        : null;

  return (
    <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
      className="flex flex-col gap-2 rounded border border-border-subtle bg-surface-card p-3"
      onSubmit={conversion.submit}
    >
      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor="task-request-convert-title-input">제목</FieldLabel>
        <input
          id="task-request-convert-title-input"
          ref={conversion.titleInputRef}
          className="rounded border border-border-subtle bg-surface-detail px-2 py-1.5 text-sm text-text-primary"
          value={conversion.title}
          aria-invalid={conversion.titleError !== null}
          aria-describedby={
            conversion.titleError
              ? 'task-request-convert-title-count task-request-convert-title-error'
              : 'task-request-convert-title-count'
          }
          data-testid="task-request-convert-title-input"
          onChange={(event) => conversion.setTitle(event.target.value)}
        />
        <span
          id="task-request-convert-title-count"
          className="text-xs text-text-muted"
          data-testid="task-request-convert-title-count"
        >
          {conversion.title.length}/{conversion.titleMaxLength}
        </span>
        {conversion.titleError && (
          <span
            id="task-request-convert-title-error"
            role="alert"
            className="text-xs text-accent-danger"
            data-testid="task-request-convert-title-error"
          >
            {conversion.titleError}
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor="task-request-convert-priority">우선순위</FieldLabel>
          <Select
            value={conversion.priority}
            onValueChange={(value) => conversion.setPriority(value as TaskPriority)}
          >
            <SelectTrigger id="task-request-convert-priority" aria-label="우선순위">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TASK_PRIORITIES.map((priority) => (
                <SelectItem key={priority} value={priority}>
                  {TASK_PRIORITY_LABELS[priority]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor="task-request-convert-due-date">마감일</FieldLabel>
          <DatePicker
            id="task-request-convert-due-date"
            aria-label="마감일"
            appearance="detail"
            value={conversion.dueDate}
            onChange={(value) => conversion.setDueDate(value ?? '')}
          />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor="task-request-convert-assignee">담당자</FieldLabel>
        <Select
          value={conversion.responsibilityMode}
          onValueChange={(value) =>
            conversion.setResponsibilityMode(value as typeof conversion.responsibilityMode)
          }
        >
          <SelectTrigger id="task-request-convert-assignee" aria-label="담당자">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(RESPONSIBILITY_COPY.modes).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {conversion.responsibilityMode === 'automatic' && (
          <>
            <p className="text-xs text-text-muted">{TASK_REQUEST_COPY.automaticNote}</p>
            <AutomaticAssigneePreview conversion={conversion} names={names} />
          </>
        )}
        {conversion.responsibilityMode === 'actor' && <AssigneePicker conversion={conversion} />}
        {conversion.responsibilityMode === 'actor' &&
          (conversion.assigneeError !== null || conversion.assigneeSelectionUnavailable) && (
            <p
              role="alert"
              className="text-xs text-accent-danger"
              data-testid="task-request-convert-assignee-error"
            >
              {conversion.assigneeError ?? RESPONSIBILITY_COPY.ineligibleForSystem}
            </p>
          )}
        {conversion.responsibilityMode === 'team' && (
          <Select
            value={conversion.teamId || NO_SELECTION}
            onValueChange={(value) => conversion.setTeamId(value === NO_SELECTION ? '' : value)}
          >
            <SelectTrigger aria-label={RESPONSIBILITY_COPY.selectTeam}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_SELECTION}>{RESPONSIBILITY_COPY.selectTeam}</SelectItem>
              {candidateTeamIds.length > 0 && (
                <CandidateTeamOptions ids={candidateTeamIds} names={names} />
              )}
            </SelectContent>
          </Select>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor="task-request-convert-analytics-area">분석 영역</FieldLabel>
        <Select
          value={analyticsAreaValue}
          onValueChange={(value) => {
            // Radix Select ≥2.3 replays its hidden native select's change on a value change; while the
            // unresolved placeholder option is not registered yet that reads as "" and would erase it.
            if (value === '') return;
            conversion.setAnalyticsAreaId(value === NO_SELECTION ? '' : value);
          }}
        >
          <SelectTrigger
            id="task-request-convert-analytics-area"
            aria-label="분석 영역"
            {...(analyticsAreaHint === null ? {} : { 'aria-describedby': ANALYTICS_AREA_HINT_ID })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_SELECTION}>없음</SelectItem>
            {conversion.analyticsAreaSelection.kind === 'unresolved' && (
              <SelectItem value={UNRESOLVED_ANALYTICS_AREA} disabled>
                분석 영역 선택 필요
              </SelectItem>
            )}
            {conversion.analyticsAreas?.map((area) => (
              <SelectItem key={area.id} value={area.id}>
                {area.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {analyticsAreaHint !== null && (
          <p id={ANALYTICS_AREA_HINT_ID} className="text-xs text-text-muted" aria-live="polite">
            {analyticsAreaHint}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor="task-request-convert-milestone">{MILESTONE_LABEL}</FieldLabel>
        <Select
          value={conversion.milestoneId || NO_SELECTION}
          onValueChange={(value) => conversion.setMilestoneId(value === NO_SELECTION ? '' : value)}
        >
          <SelectTrigger
            id="task-request-convert-milestone"
            aria-label={MILESTONE_LABEL}
            value={conversion.milestoneId}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_SELECTION}>없음</SelectItem>
            {conversion.milestones?.map((milestone) => (
              <SelectItem key={milestone.id} value={milestone.id}>
                {milestone.title}
              </SelectItem>
            ))}
            {/* R2 + R4 (midreview/Astra) — keep the unavailable value identity-free and allow None. */}
            {(conversion.milestonePickerError !== null ||
              conversion.milestoneSelectionUnavailable) &&
              conversion.milestoneId !== '' && (
                <SelectItem value={conversion.milestoneId} disabled>
                  확인할 수 없음
                </SelectItem>
              )}
          </SelectContent>
        </Select>
        {/* A settled picker error wins over retained options, while the held value remains hidden. */}
        {conversion.milestonePickerError !== null && (
          <span
            className={
              conversion.milestonePickerError.denied
                ? 'text-xs text-accent-danger'
                : 'text-xs text-text-muted'
            }
          >
            {conversion.milestonePickerError.denied
              ? conversion.milestonePickerError.message
              : TASK_MILESTONE_COPY.choicesUnavailable}
          </span>
        )}
      </div>
      <Button
        type="submit"
        variant="primary"
        size="sm"
        loading={conversion.isPending}
        disabled={!conversion.canSubmit}
        data-testid="task-request-convert-submit"
      >
        {TASK_REQUEST_COPY.createTask}
      </Button>
    </form>
  );
}
