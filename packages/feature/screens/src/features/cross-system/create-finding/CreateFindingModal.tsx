// CreateFindingModal — small modal form for creating a Finding from a VOC.
// Fields: title, summary, severity. Mirrors EditDescriptionModal pattern.
// On success: selects the new Finding in /findings and keeps the VOC origin.

import { errorMapper } from '../../../lib/api/errorMapper';
import type { ApiError } from '../../../lib/api/types';
import { useIdempotencyKey } from '../../../lib/api/useIdempotencyKey';
import { FINDING_SEVERITY_LABELS } from '../../../lib/copy/enum-labels';
import { analyticsAreasCatalogQuery } from '../../../lib/cross-system/analyticsAreasCatalog';
import { useHostHere, useHostNavigate, useHostSeam } from '../../../lib/host/host-seam';
import { searchHref } from '../../../lib/host/search';
import {
  type CreateFindingRequest,
  type FindingSeverity,
  createFindingRequestSchema,
  findingSeveritySchema,
} from '@ap/feature-shared';
import { AnalyticsAreaPicker } from '../../../ui/index';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  useFormSurface,
} from '@ap/ui';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useCreateFindingFromVocMutation } from './useCreateFindingFromVocMutation';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface CreateFindingModalProps {
  vocId: string;
  managedSystemId: string;
  sourceAnalyticsAreaId: string | null;
  defaultTitle?: string;
  defaultSeverity?: FindingSeverity;
  open: boolean;
  onClose: () => void;
  onCreated?: () => void;
}

// ── Severity options ──────────────────────────────────────────────────────────

const SEVERITY_OPTIONS = findingSeveritySchema.options.map((value) => ({
  value,
  label: FINDING_SEVERITY_LABELS[value],
}));

type TextFieldName = 'title' | 'summary';
type TextFieldInteraction = 'untouched' | 'edited' | 'edited-blurred';

const INITIAL_TEXT_FIELD_INTERACTION: Record<TextFieldName, TextFieldInteraction> = {
  title: 'untouched',
  summary: 'untouched',
};

// ── Component ─────────────────────────────────────────────────────────────────

export function CreateFindingModal({
  vocId,
  managedSystemId,
  sourceAnalyticsAreaId,
  defaultTitle = '',
  defaultSeverity = 'medium',
  open,
  onClose,
  onCreated,
}: CreateFindingModalProps): React.ReactElement {
  const navigate = useHostNavigate();
  const here = useHostHere();
  const { canLink, hostCarriesReturn, notifyError, notifySuccess } = useHostSeam();
  const [editedFields, setEditedFields] = React.useState(INITIAL_TEXT_FIELD_INTERACTION);
  const { key: idempotencyKey, markConsumed } = useIdempotencyKey();

  // The Triage queue advances its selection the moment Finding 만들기 opens
  // this modal, so location.href at submit time already points at the NEXT
  // queue item, not the source VOC. Snapshot the return link when the modal
  // opens and pin `selected` to the source vocId; off /vocs there is no
  // return link. (The /findings side re-validates this URL on render.)
  const returnToRef = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    if (!open) return;
    try {
      const url = new URL(here, 'http://platform.local');
      if (url.pathname !== '/vocs' || url.hash) {
        returnToRef.current = undefined;
        return;
      }
      url.searchParams.set('selected', vocId);
      returnToRef.current = `${url.pathname}${url.search}`;
    } catch {
      returnToRef.current = undefined;
    }
  }, [open, here, vocId]);

  const mutation = useCreateFindingFromVocMutation({ idempotencyKey });

  const defaultValues = {
    title: defaultTitle,
    summary: '',
    severity: defaultSeverity,
    analytics_area_id: sourceAnalyticsAreaId ?? undefined,
  };
  const form = useForm<CreateFindingRequest>({
    resolver: zodResolver(createFindingRequestSchema),
    defaultValues,
    mode: 'onBlur',
  });
  // An owner may keep the closed form mounted while the VOC changes. The form opens with the VOC of now and holds it until it closes.
  const fillFromVoc = React.useEffectEvent(() => form.reset(defaultValues));
  React.useLayoutEffect(() => {
    if (open) fillFromVoc();
  }, [open]);
  const showTitleError = Boolean(
    editedFields.title === 'edited-blurred' || form.formState.isSubmitted,
  );
  const showSummaryError = Boolean(
    editedFields.summary === 'edited-blurred' || form.formState.isSubmitted,
  );
  const showSeverityError = Boolean(
    form.formState.touchedFields.severity || form.formState.isSubmitted,
  );
  const showAnalyticsAreaError = Boolean(
    form.formState.touchedFields.analytics_area_id || form.formState.isSubmitted,
  );
  const titleError = showTitleError
    ? form.formState.errors.title?.type === 'too_big'
      ? '제목은 200자 이내로 입력해 주세요.'
      : form.formState.errors.title
        ? '제목을 입력해 주세요.'
        : undefined
    : undefined;
  const summaryError =
    showSummaryError && form.formState.errors.summary ? '요약을 입력해 주세요.' : undefined;
  const severityError =
    showSeverityError && form.formState.errors.severity ? '심각도를 선택해 주세요.' : undefined;
  const analyticsAreaError =
    showAnalyticsAreaError && form.formState.errors.analytics_area_id
      ? '올바른 분석 영역을 선택해 주세요.'
      : undefined;

  const analyticsAreasQuery = useQuery({
    ...analyticsAreasCatalogQuery(managedSystemId),
    enabled: open,
  });
  const shownAreas = analyticsAreasQuery.data;
  const selectedArea = form.watch('analytics_area_id');
  const analyticsAreaOptions = React.useMemo(
    () =>
      (shownAreas?.items ?? [])
        .filter(
          (area) =>
            area.managed_system_id === managedSystemId &&
            (area.archived_at === null || area.id === sourceAnalyticsAreaId),
        )
        .map((area) => ({
          id: area.id,
          label: area.archived_at === null ? area.name : `${area.name} (보관됨)`,
          archived: area.archived_at !== null,
        })),
    [shownAreas?.items, managedSystemId, sourceAnalyticsAreaId],
  );
  const canUseArea = analyticsAreasQuery.isSuccess &&
    analyticsAreaOptions.some((option) => option.id === selectedArea);
  const titleRegistration = form.register('title');
  const summaryRegistration = form.register('summary');

  function closeAndReset(): void {
    form.reset();
    setEditedFields(INITIAL_TEXT_FIELD_INTERACTION);
    mutation.reset();
    onClose();
  }

  function handleSubmit(values: CreateFindingRequest): void {
    if (values.analytics_area_id && !canUseArea) return;
    mutation.mutate(
      { vocId, body: values },
      {
        onSuccess: (finding) => {
          markConsumed();
          surface.markSaved();
          form.reset();
          setEditedFields(INITIAL_TEXT_FIELD_INTERACTION);
          mutation.reset();
          onCreated?.();
          onClose();
          const returnTo = hostCarriesReturn ? undefined : returnToRef.current;
          const findingHref = searchHref('/findings', {
            selected: finding.id,
            ...(returnTo !== undefined ? { returnTo } : {}),
          });
          // Where the host cannot take the actor to the Finding, the creation is still confirmed (platform ADR-0071 d10).
          if (canLink(findingHref)) navigate(findingHref);
          else notifySuccess('Finding이 생성되었습니다.');
        },
        onError: (err: ApiError) => {
          notifyError(errorMapper(err.envelope).message);
        },
      },
    );
  }

  const isSubmitting = mutation.isPending;
  const [title, summary] = form.watch(['title', 'summary']);
  // Only text counts: a picked severity or area is chosen again in one click.
  const surface = useFormSurface({
    values: null,
    dirty: title.trim() !== (form.formState.defaultValues?.title ?? '').trim() || summary.trim() !== '',
    active: open,
    modal: true,
    onClose: closeAndReset,
    onSubmit: () => form.handleSubmit(handleSubmit)(),
  });

  return (
    <>
    <Dialog open={open} onOpenChange={surface.onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Finding 생성</DialogTitle>
        </DialogHeader>

        <form {...surface.formProps}
          id="create-finding-form"
          className="flex flex-col gap-4"
        >
          {/* Title */}
          <div className="flex flex-col gap-1.5">
            <FieldLabel required htmlFor="finding-title">
              제목
            </FieldLabel>
            <Input
              id="finding-title"
              placeholder="Finding을 한 줄로 요약하세요."
              {...titleRegistration}
              onChange={(event) => {
                void titleRegistration.onChange(event);
                setEditedFields((current) => ({ ...current, title: 'edited' }));
              }}
              onBlur={(event) => {
                void titleRegistration.onBlur(event);
                setEditedFields((current) => ({
                  ...current,
                  title: current.title === 'edited' ? 'edited-blurred' : current.title,
                }));
              }}
              aria-invalid={titleError !== undefined}
            />
            {titleError && (
              <p className="text-xs text-text-danger" role="alert">
                {titleError}
              </p>
            )}
          </div>

          {/* Summary */}
          <div className="flex flex-col gap-1.5">
            <FieldLabel required htmlFor="finding-summary">
              요약
            </FieldLabel>
            <Textarea
              id="finding-summary"
              placeholder="어떤 문제가 있고 왜 실행해야 하는지 설명하세요."
              rows={4}
              {...summaryRegistration}
              onChange={(event) => {
                void summaryRegistration.onChange(event);
                setEditedFields((current) => ({ ...current, summary: 'edited' }));
              }}
              onBlur={(event) => {
                void summaryRegistration.onBlur(event);
                setEditedFields((current) => ({
                  ...current,
                  summary: current.summary === 'edited' ? 'edited-blurred' : current.summary,
                }));
              }}
              aria-invalid={summaryError !== undefined}
            />
            {summaryError && (
              <p className="text-xs text-text-danger" role="alert">
                {summaryError}
              </p>
            )}
          </div>

          {/* Severity */}
          <div className="flex flex-col gap-1.5">
            <FieldLabel required htmlFor="finding-severity">
              심각도
            </FieldLabel>
            <Select
              defaultValue={defaultSeverity}
              onValueChange={(val) =>
                form.setValue('severity', val as FindingSeverity, { shouldValidate: true })
              }
            >
              <SelectTrigger id="finding-severity" aria-invalid={severityError !== undefined}>
                <SelectValue placeholder="심각도 선택" />
              </SelectTrigger>
              <SelectContent>
                {SEVERITY_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {severityError && (
              <p className="text-xs text-text-danger" role="alert">
                {severityError}
              </p>
            )}
          </div>

          {/* Analytics Area */}
          <div className="flex flex-col gap-1.5">
            <FieldLabel>분석 영역 (선택)</FieldLabel>
            {analyticsAreasQuery.isError && (
              <div role="alert" className="flex items-center gap-2">
                <p className="text-xs text-text-danger">분석 영역을 불러오지 못했습니다.</p>
                <Button type="button" size="sm" variant="secondary" onClick={() => void analyticsAreasQuery.refetch()}>다시 시도</Button>
              </div>
            )}
            {analyticsAreasQuery.isLoading ? (
              <p className="text-xs text-text-muted">분석 영역을 불러오는 중입니다.</p>
            ) : shownAreas === undefined ? null : analyticsAreaOptions.length === 0 ? (
              <p className="text-xs text-text-muted">
                이 시스템에 선택할 수 있는 분석 영역이 없습니다.
              </p>
            ) : (
              <Controller
                control={form.control}
                name="analytics_area_id"
                render={({ field }) => (
                  <AnalyticsAreaPicker
                    options={analyticsAreaOptions}
                    value={field.value ?? null}
                    onChange={(id) => field.onChange(id ?? undefined)}
                    placeholder="분석 영역 선택"
                    testId="create-finding-aa-picker"
                  />
                )}
              />
            )}
            <p className="text-xs text-text-muted">
              소스 VOC의 분석 영역을 승계하며 생성 전에 변경할 수 있습니다.
            </p>
            {analyticsAreaError && (
              <p className="text-xs text-text-danger" role="alert">
                {analyticsAreaError}
              </p>
            )}
          </div>
        </form>

        <DialogFooter spacing="compact">
          <Button type="button" variant="secondary" onClick={() => surface.requestExit()} disabled={isSubmitting}>
            취소
          </Button>
          <Button type="submit" form="create-finding-form" disabled={isSubmitting || (!!selectedArea && !canUseArea)}>
            Finding 생성
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {surface.confirmation}
    </>
  );
}
