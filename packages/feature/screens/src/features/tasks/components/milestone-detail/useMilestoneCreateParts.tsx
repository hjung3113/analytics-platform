import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { createMilestone } from '../../../../lib/api/milestones';
import { useIdempotencyKey } from '../../../../lib/api/useIdempotencyKey';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { ApiError } from '../../../../lib/api/types';
import { MILESTONE_CREATE_COPY, MILESTONE_CREATE_SERVER_FIELD_COPY } from '../../../../lib/copy/tasks';
import type { ClosableDetailParts } from '../../../../lib/host/detail-parts';
import type { CreateMilestoneRequest, MilestoneDto } from '@ap/feature-shared';
import {
  Button,
  FormSurfaceSubmit,
  useFormSurface,
  type FormFieldControl,
  type ValidationErrors,
  DatePicker,
  FieldList,
  FieldRow,
  RequiredMark,
  FormField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '@ap/ui';
import { useMutation } from '@tanstack/react-query';
import * as React from 'react';
import { MilestonePanelSectionTitle } from '../MilestoneIdentity';

const NO_SELECTION = '__none__';

interface MilestoneCreateValues {
  title: string;
  why: string;
  managedSystemId: string;
  analyticsAreaId: string;
  ownerActorId: string;
  startDate: string;
  targetDate: string;
}

/** Server field paths of the create request → the form value they name and the copy key of their reasons. */
const SERVER_FIELDS = new Map<string, readonly [keyof MilestoneCreateValues, string]>([
  ['title', ['title', 'title']],
  ['why', ['why', 'why']],
  ['primary_managed_system_id', ['managedSystemId', 'primary_managed_system_id']],
  ['analytics_area_id', ['analyticsAreaId', 'analytics_area_id']],
  ['owner_actor_id', ['ownerActorId', 'owner_actor_id']],
  ['start_date', ['startDate', 'start_date']],
  ['target_date', ['targetDate', 'target_date']],
]);

function serverFieldErrors(error: unknown, fallback: string): ValidationErrors<MilestoneCreateValues> {
  const errors: ValidationErrors<MilestoneCreateValues> = {};
  if (!(error instanceof ApiError) || !Array.isArray(error.detail?.fields)) return errors;

  for (const issue of error.detail.fields as unknown[]) {
    if (!issue || typeof issue !== 'object' || !('path' in issue) || !('code' in issue)) continue;
    const { path, code } = issue;
    if (!Array.isArray(path) || path.length !== 1 || typeof path[0] !== 'string' || typeof code !== 'string') continue;
    const target = SERVER_FIELDS.get(path[0]);
    if (target === undefined) continue;
    const [field, copyKey] = target;

    const messages = MILESTONE_CREATE_SERVER_FIELD_COPY[copyKey];
    errors[field] ??= (messages && Object.hasOwn(messages, code) ? messages[code] : undefined) ?? fallback;
  }
  return errors;
}

function MilestoneCreateField({ label, required = false, wide = false, error, children }: {
  label: string;
  required?: boolean;
  wide?: boolean;
  error: string | undefined;
  children: (control: FormFieldControl) => React.ReactNode;
}) {
  return (
    <FieldRow
      wide={wide}
      className="grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)]"
      label={required ? <>{label}<RequiredMark mark="text" /></> : label}
    >
      <FormField
        label={label}
        required={required}
        showRequiredMark={false}
        error={error}
        className="grid-cols-1 text-left [&>label]:sr-only"
      >
        {children}
      </FormField>
    </FieldRow>
  );
}

export interface MilestoneCreatePanelProps {
  managedSystems: ReadonlyArray<{ id: string; name: string }>;
  /** Astra finding 4 — create options carry ownership/archive metadata: the
      API rejects an area of another Managed System (422 out_of_scope) and an
      archived area (409 parent_archived), so the panel offers only active
      areas of the selected system. Row display keeps its own lookups with
      archived entries; this list is create-specific. */
  analyticsAreas: ReadonlyArray<{
    id: string;
    name: string;
    managed_system_id: string;
    archived: boolean;
  }>;
  actors: ReadonlyArray<{ id: string; display_name: string }>;
  /** Concrete Managed System uuid to preselect; the `all` scope passes null. */
  defaultManagedSystemId: string | null;
  /** Called with the created milestone's id and its Managed System. */
  onCreated: (id: string, managedSystemId: string) => void;
  /** Share the create form's guarded exit with the list's row selection. */
  registerExit?: (request: ((proceed: () => void) => void) | null) => void;
  onCancel: () => void;
}

// #514 B2e — the same property block in a create state (§7 item 10): the
// New milestone toolbar control opens it in the existing ListShell detail
// slot; there is no separate create screen. Managed System is the required
// create input (A3/A8) and is submitted as primary_managed_system_id — the
// body never carries managed_system_id, and this form sends no status:
// omitted status stores the FO ADR-0050 column default 'planning', and status
// changes go through the detail panel's FO ADR-0050 status control.
export type MilestoneCreateParts = ClosableDetailParts & { kind: 'create' };

export function useMilestoneCreateParts({
  managedSystems,
  analyticsAreas,
  actors,
  defaultManagedSystemId,
  onCreated,
  registerExit,
  onCancel,
}: MilestoneCreatePanelProps): MilestoneCreateParts {
  const [title, setTitle] = React.useState('');
  const [managedSystemId, setManagedSystemId] = React.useState(defaultManagedSystemId ?? '');
  const [analyticsAreaId, setAnalyticsAreaId] = React.useState('');
  const [why, setWhy] = React.useState('');
  const [ownerActorId, setOwnerActorId] = React.useState('');
  const [startDate, setStartDate] = React.useState('');
  const [targetDate, setTargetDate] = React.useState('');
  const [formError, setFormError] = React.useState<string | null>(null);

  // Same literal field order every render, so retry equality below is sound.
  const payload: CreateMilestoneRequest = {
    title: title.trim(),
    why: why.trim(),
    primary_managed_system_id: managedSystemId,
    start_date: startDate,
    target_date: targetDate,
    // Optional fields stay off the body when unset: owner defaults to the
    // creator, Analytics Area stays null server-side.
    ...(ownerActorId !== '' ? { owner_actor_id: ownerActorId } : {}),
    ...(analyticsAreaId !== '' ? { analytics_area_id: analyticsAreaId } : {}),
  };
  const { key: idempotencyKey, markConsumed } = useIdempotencyKey();
  const lastAttemptFingerprintRef = React.useRef<string | null>(null);

  // Any deviation from the initial fields is an unsaved draft; derived from
  // the controlled state so no change path can bypass it.
  const dirty =
    title !== '' ||
    why !== '' ||
    managedSystemId !== (defaultManagedSystemId ?? '') ||
    analyticsAreaId !== '' ||
    ownerActorId !== '' ||
    startDate !== '' ||
    targetDate !== '';

  // Astra finding 4 — only active areas of the selected Managed System are
  // creatable; with no system selected none can be valid yet. The raw list
  // is kept for the change handler below so a selection can be checked
  // against the newly chosen system.
  const creatableAreas = React.useMemo(
    () =>
      analyticsAreas.filter((area) => !area.archived && area.managed_system_id === managedSystemId),
    [analyticsAreas, managedSystemId],
  );

  function handleManagedSystemChange(nextSystemId: string): void {
    setManagedSystemId(nextSystemId);
    // An area tied to the previous system cannot ride along — the API would
    // reject the create as out_of_scope — so an incompatible selection is
    // cleared and the user re-picks for the new system.
    const areaStillValid =
      analyticsAreaId !== '' &&
      analyticsAreas.some(
        (area) =>
          area.id === analyticsAreaId && !area.archived && area.managed_system_id === nextSystemId,
      );
    if (!areaStillValid) setAnalyticsAreaId('');
  }

  // R5 (Astra P2-1) — the mounted instance is the create session. React
  // Query may deliver the mutation result after the form was dismissed or
  // superseded; such a completion is stale and must not drive the route
  // (closing a newer create form or selecting the abandoned record). The
  // server-side create itself is not conflated with the UI dismissal.
  const sessionMountedRef = React.useRef(true);
  React.useEffect(() => {
    sessionMountedRef.current = true;
    return () => {
      sessionMountedRef.current = false;
    };
  }, []);

  const createMutation = useMutation<
    MilestoneDto,
    Error,
    { payload: CreateMilestoneRequest; idempotencyKey: string }
  >({
    mutationFn: ({ payload, idempotencyKey }) => createMilestone(payload, idempotencyKey),
    onSuccess: (created) => {
      // The creation completed: the form hands over to the detail panel, and
      // any later session must not inherit this key.
      lastAttemptFingerprintRef.current = null;
      markConsumed();
      // R5 — a completion arriving after dismissal/unmount is a stale
      // session: ignore it so it cannot close a newer create form or select
      // the abandoned record.
      if (!sessionMountedRef.current) return;
      surface.markSaved();
      onCreated(created.id, created.primary_managed_system_id);
    },
  });

  const validation: Partial<Record<keyof MilestoneCreateValues, string>> = {};
  if (title.trim() === '') validation.title = MILESTONE_CREATE_COPY.titleRequired;
  if (why.trim() === '') validation.why = MILESTONE_CREATE_COPY.whyRequired;
  if (managedSystemId === '') {
    validation.managedSystemId = MILESTONE_CREATE_COPY.systemRequired;
  } else if (!managedSystems.some(system => system.id === managedSystemId)) {
    // A scoped deep link can retain an archived system that the choices never offered.
    validation.managedSystemId = MILESTONE_CREATE_COPY.systemUnavailable;
  }
  if (startDate === '') validation.startDate = MILESTONE_CREATE_COPY.startDateRequired;
  if (targetDate === '') validation.targetDate = MILESTONE_CREATE_COPY.targetDateRequired;
  const surface = useFormSurface<MilestoneCreateValues>({
    values: { title, why, managedSystemId, analyticsAreaId, ownerActorId, startDate, targetDate },
    dirty,
    onRouteDiscard: onCancel,
    disabledReason: Object.values(validation)[0],
    validate: () => validation,
    onSubmitAttempt: () => setFormError(null),
    onSubmit: async () => {
      // Astra finding 3 — an uncertain create (the server may have committed the
      // row but the response was lost) leaves the form open with an error. Keep
      // the key and submitted fingerprint together so an identical retry replays
      // the stored response instead of creating a second Milestone. Rotate only
      // when a changed payload is submitted or a creation succeeds; reusing a key
      // with another body would be 409 conflict.idempotency_key_reuse.
      const fingerprint = JSON.stringify(payload);
      let key = idempotencyKey;
      if (
        lastAttemptFingerprintRef.current !== null &&
        lastAttemptFingerprintRef.current !== fingerprint
      ) {
        const k = markConsumed();
        key = k;
      }
      lastAttemptFingerprintRef.current = fingerprint;
      try {
        await createMutation.mutateAsync({ payload, idempotencyKey: key });
      } catch (error) {
        if (!sessionMountedRef.current) return;
        const message = mapUnknownError(error).message;
        const fieldErrors = serverFieldErrors(error, message);
        // Handle the refusal after the mutation settles so the rejected field can take focus.
        if (Object.keys(fieldErrors).length > 0) surface.setServerErrors(fieldErrors);
        else setFormError(message);
      }
    },
  });
  const { errors, clearError } = surface;
  const { requestExit } = surface;
  React.useLayoutEffect(() => {
    registerExit?.(requestExit);
    return () => registerExit?.(null);
  }, [registerExit, requestExit]);

  return {
    kind: 'create',
    requestClose: () => requestExit(onCancel),
    title: GLOSSARY.milestoneCreate,
    body: (
      <>
        <form {...surface.formProps}
          className="min-h-0 flex-1 overflow-y-auto"
          data-testid="milestone-create-panel"
        >
          <div className="px-4 pb-3 pt-4">
            <MilestonePanelSectionTitle>{GLOSSARY.milestoneCreate}</MilestonePanelSectionTitle>
          </div>
          <div className="border-t border-border-subtle py-2">
            <MilestonePanelSectionTitle className="px-4">속성</MilestonePanelSectionTitle>
            <FieldList columns>
              <MilestoneCreateField label="제목" required wide error={errors.title}>
                {(control) => (
                  <Input
                    {...control}
                    disabled={createMutation.isPending}
                    value={title}
                    onChange={(event) => {
                      setTitle(event.target.value);
                      clearError('title');
                    }}
                  />
                )}
              </MilestoneCreateField>
              <MilestoneCreateField label={GLOSSARY.whyThisMilestoneExists} required wide error={errors.why}>
                {(control) => (
                  <Textarea
                    {...control}
                    rows={3}
                    disabled={createMutation.isPending}
                    value={why}
                    onChange={(event) => {
                      setWhy(event.target.value);
                      clearError('why');
                    }}
                  />
                )}
              </MilestoneCreateField>
              <MilestoneCreateField label="시스템" required error={errors.managedSystemId}>
                {(control) => (
                  <Select
                    value={managedSystemId || NO_SELECTION}
                    disabled={createMutation.isPending}
                    onValueChange={(value) => {
                      handleManagedSystemChange(value === NO_SELECTION ? '' : value);
                      clearError('managedSystemId');
                      clearError('analyticsAreaId');
                      clearError('ownerActorId');
                    }}
                  >
                    <SelectTrigger {...control} value={managedSystemId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_SELECTION}>선택…</SelectItem>
                      {managedSystems.map((system) => (
                        <SelectItem key={system.id} value={system.id}>
                          {system.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </MilestoneCreateField>
              <MilestoneCreateField label="분석 영역" error={errors.analyticsAreaId}>
                {(control) => (
                  <Select
                    value={analyticsAreaId || NO_SELECTION}
                    disabled={createMutation.isPending}
                    onValueChange={(value) => {
                      setAnalyticsAreaId(value === NO_SELECTION ? '' : value);
                      clearError('analyticsAreaId');
                    }}
                  >
                    <SelectTrigger {...control} value={analyticsAreaId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_SELECTION}>—</SelectItem>
                      {creatableAreas.map((area) => (
                        <SelectItem key={area.id} value={area.id}>
                          {area.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </MilestoneCreateField>
              <MilestoneCreateField label={GLOSSARY.start} required error={errors.startDate}>
                {(control) => (
                  <DatePicker
                    {...control}
                    appearance="detail"
                    disabled={createMutation.isPending}
                    showValidation={errors.startDate !== undefined}
                    onInput={() => clearError('startDate')}
                    value={startDate}
                    onChange={(value) => {
                      setStartDate(value ?? '');
                      clearError('startDate');
                    }}
                  />
                )}
              </MilestoneCreateField>
              <MilestoneCreateField label={GLOSSARY.target} required error={errors.targetDate}>
                {(control) => (
                  <DatePicker
                    {...control}
                    appearance="detail"
                    disabled={createMutation.isPending}
                    showValidation={errors.targetDate !== undefined}
                    onInput={() => clearError('targetDate')}
                    value={targetDate}
                    onChange={(value) => {
                      setTargetDate(value ?? '');
                      clearError('targetDate');
                    }}
                  />
                )}
              </MilestoneCreateField>
              <MilestoneCreateField label={GLOSSARY.owner} error={errors.ownerActorId}>
                {(control) => (
                  <Select
                    value={ownerActorId || NO_SELECTION}
                    disabled={createMutation.isPending}
                    onValueChange={(value) => {
                      setOwnerActorId(value === NO_SELECTION ? '' : value);
                      clearError('ownerActorId');
                    }}
                  >
                    <SelectTrigger {...control} value={ownerActorId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_SELECTION}>—</SelectItem>
                      {actors.map((actor) => (
                        <SelectItem key={actor.id} value={actor.id}>
                          {actor.display_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </MilestoneCreateField>
            </FieldList>
          </div>
          <div className="flex items-center gap-2 border-t border-border-subtle px-4 py-3">
            <FormSurfaceSubmit {...surface.submitProps} variant="primary" size="sm">생성</FormSurfaceSubmit>
            <Button type="button" variant="subtle" size="sm" onClick={() => requestExit(onCancel)}>
              취소
            </Button>
            {formError !== null && <span role="alert" className="text-sm text-accent-danger">{formError}</span>}
          </div>
        </form>
        {surface.confirmation}
      </>
    ),
  };
}
