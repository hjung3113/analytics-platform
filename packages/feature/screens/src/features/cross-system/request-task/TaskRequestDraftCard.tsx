import {
  type CreateTaskRequestRequest,
  type TaskRequestSourceType,
  createTaskRequestRequestSchema,
} from '@ap/feature-shared';
import { OutlineBadge } from '../../../ui/index';
import { Button, FieldLabel, type FormExitRef, Textarea, useFormSurface } from '@ap/ui';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, ClipboardList, X } from 'lucide-react';
import * as React from 'react';
import { useForm } from 'react-hook-form';

import { fetchAllTaskRequests } from '../../../lib/api/list-all';
import { TASK_REQUEST_COPY } from '../../../lib/copy/task-requests';
import { koreanZodErrorMap } from '../../../lib/forms/zodIssueMessage';
import { HostLink } from '../../../lib/host/host-seam';

export interface TaskRequestDraftCardProps {
  sourceKind: 'VOC' | '반복 VOC' | 'Finding';
  sourceDisplayId: string;
  evidenceSummaryDefault: string;
  isSubmitting: boolean;
  canSubmit?: boolean;
  onClose: () => void;
  onSubmit: (values: CreateTaskRequestRequest) => void;
  source?: { type: TaskRequestSourceType; id: string } | undefined;
  /** Holds the draft's exit request while the draft is open. */
  leave?: FormExitRef | undefined;
  /** Releases and clears this draft when its parent surface has already confirmed a discard. */
  discard?: { current: (() => void) | null } | undefined;
}

export function TaskRequestDraftCard({
  sourceKind,
  sourceDisplayId,
  evidenceSummaryDefault,
  isSubmitting,
  canSubmit = true,
  onClose,
  onSubmit,
  source,
  leave,
  discard,
}: TaskRequestDraftCardProps): React.ReactElement {
  const form = useForm<CreateTaskRequestRequest>({
    resolver: zodResolver(createTaskRequestRequestSchema, { errorMap: koreanZodErrorMap }),
    defaultValues: {
      evidence_summary: evidenceSummaryDefault,
      requested_outcome: '',
    },
    mode: 'onBlur',
  });

  const baseId = React.useId();
  const summaryId = `${baseId}-evidence-summary`;
  const outcomeId = `${baseId}-requested-outcome`;

  const { setFocus } = form;
  React.useEffect(() => {
    const opener = document.activeElement;
    setFocus('evidence_summary');
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus();
      }
    };
  }, [setFocus]);

  const pendingRequests = useQuery({
    queryKey: ['task-requests', 'pending-source', source?.type, source?.id] as const,
    queryFn: ({ signal }) => fetchAllTaskRequests({ status: 'pending_review', signal }),
    enabled: source !== undefined,
  });
  const pendingRequest = pendingRequests.data?.items?.find(
    (request) => request.source_type === source?.type && request.source_id === source?.id,
  );

  function resetDraft(): void {
    form.reset({
      evidence_summary: evidenceSummaryDefault,
      requested_outcome: '',
    });
  }

  const [evidenceSummary, requestedOutcome] = form.watch(['evidence_summary', 'requested_outcome']);
  const surface = useFormSurface({
    values: null,
    dirty:
      evidenceSummary.trim() !== (form.formState.defaultValues?.evidence_summary ?? '').trim() ||
      requestedOutcome.trim() !== '',
    // The card itself moves the focus and closes on Escape, also outside its fields.
    modal: true,
    onClose,
    onSubmit: () => {
      if (!canSubmit) return;
      return form.handleSubmit(onSubmit)();
    },
  });

  const { requestExit, markSaved } = surface;
  React.useLayoutEffect(() => {
    if (!leave) return;
    // The card can outlive the exit (a list tab, while the list is not read), so the discarded text goes here.
    leave.current = (proceed) =>
      requestExit(() => {
        resetDraft();
        proceed();
      });
    return () => {
      leave.current = null;
    };
  });

  React.useLayoutEffect(() => {
    if (!discard) return;
    discard.current = () => {
      markSaved();
      resetDraft();
      onClose();
    };
    return () => {
      discard.current = null;
    };
  });

  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape' && !isSubmitting) {
      event.preventDefault();
      surface.requestExit();
    }
  }

  return (
    <>
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the card handles Escape bubbling from its focusable form controls (focus and Escape behavior contract); it exposes no interaction of its own */}
    <section
      aria-label="Task 요청 초안"
      className={[
        'mt-3 flex flex-col gap-3 rounded-md',
        // eslint-disable-next-line shadcn/no-arbitrary-values -- the queued-request edge blends selected and subtle borders at the 52% mix drawn in docs/design/history/feedbackops-prototype/flow-drafts.jsx:101
        'border border-[color-mix(in_oklch,rgb(var(--border-selected))_52%,rgb(var(--border-subtle)))]',
        // eslint-disable-next-line shadcn/no-arbitrary-values -- the draft card keeps the 8% gradient drawn in docs/design/history/feedbackops-prototype/flow-drafts.jsx:102
        'bg-[linear-gradient(180deg,color-mix(in_oklch,rgb(var(--border-selected))_8%,rgb(var(--surface-card))),rgb(var(--surface-card)))]',
        'p-3',
      ].join(' ')}
      data-testid="request-task-draft"
      onKeyDown={handleKeyDown}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <OutlineBadge>
            <ClipboardList aria-hidden className="h-3.5 w-3.5" />
            Task 요청 초안
          </OutlineBadge>
          <h3 className="text-sm font-semibold text-text-primary">Task 요청 초안 작성</h3>
          <p className="text-xs text-text-muted">
            출처 <span className="font-mono">{sourceDisplayId}</span> · {sourceKind}
          </p>
        </div>
        <Button
          aria-label="초안 닫기"
          className="shrink-0"
          disabled={isSubmitting}
          onClick={() => surface.requestExit()}
          padding="compact"
          size="sm"
          title="초안 닫기"
          type="button"
          variant="ghost"
        >
          <X aria-hidden className="h-4 w-4" />
        </Button>
      </header>

      {pendingRequest && (
        <p
          className="rounded-md border border-border-subtle bg-surface-card px-3 py-2 text-sm text-text-primary"
          data-testid="request-task-pending-notice"
        >
          {TASK_REQUEST_COPY.pendingForSource}{' '}
          <HostLink
            className="text-accent-primary underline underline-offset-2"
            to={`/tasks?view=requests&param=${pendingRequest.id}`}
          >
            {pendingRequest.display_id}
          </HostLink>
        </p>
      )}

      <form className="flex flex-col gap-3" {...surface.formProps}>
        <div className="flex flex-col gap-1.5">
          <FieldLabel required htmlFor={summaryId}>
            근거 요약
          </FieldLabel>
          <Textarea
            id={summaryId}
            rows={4}
            placeholder="Task 검토자가 볼 근거 요약을 입력하세요."
            {...form.register('evidence_summary')}
            aria-describedby={
              form.formState.errors.evidence_summary
                ? `${summaryId}-help ${summaryId}-error`
                : `${summaryId}-help`
            }
            aria-invalid={Boolean(form.formState.errors.evidence_summary)}
            data-testid="request-task-evidence-summary-input"
          />
          <p className="text-xs text-text-muted" id={`${summaryId}-help`}>
            왜 필요한가를 설명하는 근거를 작성하세요.
          </p>
          {form.formState.errors.evidence_summary?.message && (
            <p className="text-xs text-text-danger-label" id={`${summaryId}-error`} role="alert">
              {form.formState.errors.evidence_summary.message}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <FieldLabel required htmlFor={outcomeId}>
            요청 결과
          </FieldLabel>
          <Textarea
            id={outcomeId}
            rows={3}
            placeholder="기대하는 실행 결과를 입력하세요."
            {...form.register('requested_outcome')}
            aria-describedby={
              form.formState.errors.requested_outcome
                ? `${outcomeId}-help ${outcomeId}-error`
                : `${outcomeId}-help`
            }
            aria-invalid={Boolean(form.formState.errors.requested_outcome)}
            data-testid="request-task-requested-outcome-input"
          />
          <p className="text-xs text-text-muted" id={`${outcomeId}-help`}>
            승인되면 무엇이 달성돼야 하는지 작성하세요.
          </p>
          {form.formState.errors.requested_outcome?.message && (
            <p className="text-xs text-text-danger-label" id={`${outcomeId}-error`} role="alert">
              {form.formState.errors.requested_outcome.message}
            </p>
          )}
        </div>

        {/* docs/product/features/06-task-project-system.md owns request fields; its contract overrides the prototype selectors. */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={!canSubmit || isSubmitting}
            data-testid="request-task-submit"
            size="sm"
            type="submit"
            variant="primary"
          >
            <Check aria-hidden className="h-3.5 w-3.5" />
            요청 등록
          </Button>
          <Button asChild size="sm" variant="secondary">
            <HostLink to="/tasks?view=requests">
              <ArrowRight aria-hidden className="h-3.5 w-3.5" />
              Task 요청에서 검토
            </HostLink>
          </Button>
          <Button
            disabled={isSubmitting}
            onClick={resetDraft}
            size="sm"
            type="button"
            variant="subtle"
          >
            초기화
          </Button>
        </div>
        <p className="text-xs text-text-muted">제출 후 Task 요청에서 리뷰됩니다.</p>
      </form>
    </section>
    {surface.confirmation}
    </>
  );
}
