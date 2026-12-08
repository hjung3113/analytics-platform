import { personLabel, StatusChangeControl, useCursorWalk, usePeopleSearch, type StatusChangeFields, type StatusChangeResult, type StatusChangeTarget, type StatusChangeValues } from '@ap/components';
import { isAnswered, isUuid, type PeopleSearch } from '@ap/contracts';
import { useActorLabels, useI18n, useMenuFetch, usePeopleNames, usePlatform } from '@ap/kernel';
import { Button, Combobox, FieldLabel, FormField, Input, Label, RadioGroup, RadioGroupItem, type ComboboxOption } from '@ap/ui';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ISSUE_STATE_TEXT, type Action } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { endpointNamed, type CursorPage, type IssueActivityPage, type IssueOccurrence, type ValidationIssueDetail, type ValidationIssueRow } from '../../endpoints';
import { issueText, stateChangeErrorText } from '../../messages';
import { stateChangeAnswer, stateChangeErrorMessage } from './issueStateAnswer';
import type { IssueApi } from './issueApi';

/** The menu's state messages carry labels only: every state shows calm, as the detail showed it before it could change. */
const STATE_TONE = 'neutral' as const;
/** The transition inputs the menu renders; `reason` is the control's own field. Order is the form's order. */
const PICKED_FIELDS = ['assigneeActorId', 'basisCommentId', 'occurrenceId', 'duplicateOfIssueId'] as const;
type PickedField = (typeof PICKED_FIELDS)[number];
type Requirements = ValidationIssueDetail['allowedTransitions'][number]['requirements'];
/** `VI-<n>`, the display form of `displayNo` (any case); the number must still be a safe integer. */
const ISSUE_NO = /^VI-([1-9]\d{0,15})$/i;
/** The server's page maximum of `validationIssues` (`VALIDATION_ISSUE_LIMITS.pageMax`): the VI-n walk reads as few pages as it can. */
const ISSUE_PAGE_MAX = 100;
/** Answers after which the Kernel re-reads the change's `invalidates` (`@ap/kernel` query/action.ts), so the detail reloads. */
const REREAD_OUTCOMES = new Set(['ok', 'conflict', 'unknown']);

export type IssueStateIssue = Pick<ValidationIssueDetail, 'id' | 'projectId' | 'state' | 'stateVersion' | 'assigneeActorId' | 'allowedTransitions'>;
/** The occurrence pages the detail already read; `more` reads the next page. */
export type OccurrenceChoices = { rows: readonly IssueOccurrence[]; roundLabels: ReadonlyMap<string, string>; more: (() => void) | undefined; loading: boolean };
type FieldContext = { api: IssueApi; issue: IssueStateIssue; actorId: string; binding: string; occurrences: OccurrenceChoices };
type Choice = { id: string; label: ReactNode };

/** A labelled single choice tied to its error; the chosen radio (or the first) carries `aria-invalid` so the control can focus it. */
function ChoiceField({ label, required, error, value, choices, disabled, onChange, children }: {
  label: string; required: boolean; error: string | undefined; value: string; choices: readonly Choice[];
  disabled: boolean; onChange(value: string): void; children?: ReactNode;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const invalidAt = error ? Math.max(0, choices.findIndex(choice => choice.id === value)) : -1;
  return <div className="grid gap-1.5">
    <FieldLabel id={`${id}-label`} {...(required ? { required: true } : {})}>{label}</FieldLabel>
    {choices.length ? <RadioGroup aria-labelledby={`${id}-label`} aria-describedby={error ? errorId : undefined} aria-required={required || undefined}
      value={value || null} onValueChange={onChange} disabled={disabled}>
      {choices.map((choice, index) => <div key={choice.id} className="flex min-w-0 items-start gap-2">
        <RadioGroupItem id={`${id}-${index}`} value={choice.id} aria-invalid={index === invalidAt || undefined} />
        <Label htmlFor={`${id}-${index}`} className="min-w-0 break-words">{choice.label}</Label>
      </div>)}
    </RadioGroup> : null}
    {children}
    {error ? <p id={errorId} className="break-keep text-xs text-text-danger-label">{error}</p> : null}
  </div>;
}

type AssigneeProps = { fields: StatusChangeFields; required: boolean } & Pick<FieldContext, 'issue' | 'actorId'>;

/**
 * «나» and the current assignee come first. With the platform people search (`usePlatform().searchPeople`, present when the
 * host has a saved-view store) anyone in the workspace can be searched and chosen; without it those two stay the only choices.
 */
function AssigneeField({ fields, required, issue, actorId }: AssigneeProps) {
  const { searchPeople } = usePlatform();
  const { t, tx } = useI18n();
  const current = issue.assigneeActorId;
  const names = usePeopleNames(current ? [current] : []);
  const label = useActorLabels(current ? [current] : []);
  const self = t('personSelf');
  // The viewer as the current assignee reads «나 · <name>», so the choice matches the 담당 row's name.
  const selfName = current === actorId ? names.get(actorId) : undefined;
  const choices: ComboboxOption[] = [{ value: actorId, label: current === actorId ? tx(issueText.currentAssignee(selfName ? `${self} · ${selfName}` : self)) : self }];
  if (current && current !== actorId) choices.push({ value: current, label: tx(issueText.currentAssignee(label(current))) });
  // The search hook needs a search to call, so the searching field is its own component (mounted only when there is one).
  if (searchPeople) return <AssigneeSearch fields={fields} required={required} choices={choices} search={searchPeople} />;
  return <ChoiceField label={tx(issueText.assignee)} required={required} error={fields.errors.assigneeActorId} value={fields.values.assigneeActorId ?? ''}
    choices={choices.map(choice => ({ id: choice.value, label: choice.label }))} disabled={fields.disabled} onChange={value => fields.setValue('assigneeActorId', value)} />;
}

/** The SDK combobox over the platform people search; the fixed choices stay first while the typed text searches the rest. */
function AssigneeSearch({ fields, required, choices, search }: Pick<AssigneeProps, 'fields' | 'required'> & { choices: readonly ComboboxOption[]; search: PeopleSearch }) {
  const { tx } = useI18n();
  const id = useId();
  const errorId = `${id}-error`;
  const [query, setQuery] = useState('');
  const people = usePeopleSearch(search, query);
  // A searched person stays named after the search text (and with it the results) is cleared.
  const [picked, setPicked] = useState<ComboboxOption | null>(null);
  const fixed = new Set(choices.map(choice => choice.value));
  const options = [...choices, ...people.results.filter(person => !fixed.has(person.userId))
    .map(person => ({ value: person.userId, label: personLabel(person, people.results) }))];
  const error = fields.errors.assigneeActorId;
  let status: string | undefined;
  if (people.status === 'loading') status = tx(issueText.peopleSearching);
  else if (people.status === 'ready' && people.results.length === 0) status = tx(issueText.peopleSearchEmpty);
  return <div className="grid gap-1.5">
    <FieldLabel htmlFor={id} {...(required ? { required: true } : {})}>{tx(issueText.assignee)}</FieldLabel>
    <Combobox id={id} options={options} value={fields.values.assigneeActorId || null} filterOptions={false} disabled={fields.disabled}
      getLabel={value => picked?.value === value ? picked.label : undefined} loading={people.status === 'loading'}
      onSearchChange={setQuery} onChange={value => { setPicked(options.find(option => option.value === value) ?? null); fields.setValue('assigneeActorId', value); }}
      placeholder={tx(issueText.assigneePlaceholder)} searchPlaceholder={tx(issueText.peopleSearchPlaceholder)} listboxLabel={tx(issueText.assignee)}
      emptyText={tx(issueText.peopleSearchEmpty)} loadingText={tx(issueText.peopleSearching)} footerText={status}
      aria-invalid={!!error} aria-required={required || undefined} aria-describedby={error ? errorId : undefined} />
    {people.status === 'error' ? <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="t-caption">{tx(issueText.peopleSearchError)}</p>
      <Button type="button" size="sm" variant="outline" onClick={people.retry}>{tx(issueText.retry)}</Button>
    </div> : null}
    {error ? <p id={errorId} className="break-keep text-xs text-text-danger-label">{error}</p> : null}
  </div>;
}

/** The item's comments, newest first, read through the same activity read as the stream (comments only). */
function BasisCommentField({ fields, required, api, issue, binding }: { fields: StatusChangeFields; required: boolean } & Omit<FieldContext, 'occurrences' | 'actorId'>) {
  const { tx } = useI18n();
  const params = { issueId: issue.id, categories: ['comment'] };
  const first = api.useRead<IssueActivityPage>('validationIssueActivity', params, true, binding);
  const pages = useCursorWalk({ binding, first, newestFirst: true,
    useNext: cursor => api.useRead<IssueActivityPage>('validationIssueActivity', { ...params, cursor }, cursor !== undefined, binding),
    select: page => ({ rows: page.rows, cursor: page.olderCursor }) });
  const comments = pages.rows.flatMap(entry => entry.kind === 'comment' ? [entry] : []).reverse();
  const label = useActorLabels(comments.map(comment => comment.actorId));
  const unreadable = first.denied || pages.blocked !== undefined || (first.status === 'done' && first.data === null);
  let status: ReactNode = null;
  if (first.status === 'loading') status = <p className="t-caption">{tx(issueText.basisCommentsLoading)}</p>;
  else if (first.status === 'error' || unreadable) status = <div className="flex flex-wrap items-center gap-2">
    <p className="t-caption">{tx(issueText.basisCommentsError)}</p>
    <Button type="button" size="sm" variant="outline" onClick={pages.restart}>{tx(issueText.retry)}</Button>
  </div>;
  else if (comments.length === 0) status = <p className="t-caption">{tx(issueText.noBasisComments)}</p>;
  return <ChoiceField label={tx(issueText.basisComment)} required={required} error={fields.errors.basisCommentId} value={fields.values.basisCommentId ?? ''}
    choices={comments.map(comment => ({ id: comment.id, label: <span className="line-clamp-2">{label(comment.actorId)} · {comment.body}</span> }))}
    disabled={fields.disabled} onChange={value => fields.setValue('basisCommentId', value)}>
    {status}
    {pages.error ? <p className="t-caption">{tx(issueText.activityOlderError)}</p> : null}
    {pages.cursor ? <Button type="button" className="justify-self-start" size="sm" variant="outline" disabled={pages.loading || fields.disabled}
      onClick={pages.error ? pages.retry : pages.load}>{tx(issueText.olderComments)}</Button> : null}
  </ChoiceField>;
}

function OccurrenceField({ fields, required, occurrences }: { fields: StatusChangeFields; required: boolean } & Pick<FieldContext, 'occurrences'>) {
  const { tx } = useI18n();
  const choices = occurrences.rows.map(row => ({
    id: row.id,
    label: `${occurrences.roundLabels.get(row.roundId) ?? tx(issueText.roundUnavailable)} · ${tx(row.ruleResultId ? issueText.ruleLinked : issueText.noRule)}`,
  }));
  return <ChoiceField label={tx(issueText.verifiedOccurrence)} required={required} error={fields.errors.occurrenceId} value={fields.values.occurrenceId ?? ''}
    choices={choices} disabled={fields.disabled} onChange={value => fields.setValue('occurrenceId', value)}>
    {choices.length === 0 ? <p className="t-caption">{tx(issueText.noOccurrenceChoices)}</p> : null}
    {occurrences.more ? <Button type="button" className="justify-self-start" size="sm" variant="outline" disabled={occurrences.loading || fields.disabled}
      onClick={occurrences.more}>{tx(issueText.moreOccurrences)}</Button> : null}
  </ChoiceField>;
}

function DuplicateField({ fields, required }: { fields: StatusChangeFields; required: boolean }) {
  const { tx } = useI18n();
  return <FormField label={tx(issueText.duplicateOf)} required={required} hint={tx(issueText.duplicateHint)} error={fields.errors.duplicateOfIssueId}>
    {control => <Input {...control} value={fields.values.duplicateOfIssueId ?? ''} disabled={fields.disabled}
      onChange={event => fields.setValue('duplicateOfIssueId', event.target.value)} />}
  </FormField>;
}

function TransitionFields({ fields, requirements, context }: { fields: StatusChangeFields; requirements: Requirements; context: FieldContext }) {
  const field = (name: PickedField) => {
    const required = requirements[name] === 'required';
    switch (name) {
      case 'assigneeActorId': return <AssigneeField key={name} fields={fields} required={required} issue={context.issue} actorId={context.actorId} />;
      case 'basisCommentId': return <BasisCommentField key={name} fields={fields} required={required} api={context.api} issue={context.issue} binding={context.binding} />;
      case 'occurrenceId': return <OccurrenceField key={name} fields={fields} required={required} occurrences={context.occurrences} />;
      case 'duplicateOfIssueId': return <DuplicateField key={name} fields={fields} required={required} />;
    }
  };
  return <>{PICKED_FIELDS.filter(name => requirements[name] !== 'forbidden').map(field)}</>;
}

type IssueNoLookup = { kind: 'found'; id: string } | { kind: 'not_found' | 'malformed' | 'error' };

/**
 * The state control of the properties area. Targets come only from the detail's `allowedTransitions`. `hidden` is set by
 * the detail while it re-reads after a write: the control stays mounted so the person's choice, input and answer survive,
 * but shows nothing of the previous answer.
 */
export function IssueStateControl({ api, issue, action, actorId, binding, occurrences, hidden }: Omit<FieldContext, 'issue'> & {
  issue: IssueStateIssue; action: Action; hidden: boolean;
}) {
  const { tx } = useI18n();
  const issues = useMenuFetch(endpointNamed('validationIssues'));
  const root = useRef<HTMLDivElement>(null);
  // Set from a send until the re-read it causes has shown the control again (or the answer causes none).
  const restoreFocus = useRef(false);
  const context: FieldContext = { api, issue, actorId, binding, occurrences };
  const targets: StatusChangeTarget[] = issue.allowedTransitions.map(({ toState, requirements }) => ({
    id: toState, label: tx(ISSUE_STATE_TEXT[toState]), tone: STATE_TONE, reason: requirements.reason,
    renderFields: fields => <TransitionFields fields={fields} requirements={requirements} context={context} />,
  }));

  // A hidden control loses the browser's focus; the drawer then parks it on itself. Put it back where the control would.
  useLayoutEffect(() => {
    const node = root.current;
    if (hidden || !restoreFocus.current || !node) return;
    restoreFocus.current = false;
    const { activeElement, body } = node.ownerDocument;
    if (activeElement !== body && activeElement !== node.closest('[role="dialog"]')) return;
    const next = node.querySelector<HTMLElement>('button[type="submit"]')
      ?? node.querySelector<HTMLElement>('button[aria-expanded]') ?? node.querySelector<HTMLElement>('[tabindex="-1"]');
    next?.focus();
  }, [hidden]);

  /** `VI-<n>` of the same project, walked page by page; every page read is kept until the number is found or the list ends. */
  async function findIssueNo(text: string): Promise<IssueNoLookup> {
    const match = ISSUE_NO.exec(text);
    const no = match ? Number(match[1]) : Number.NaN;
    if (!Number.isSafeInteger(no)) return { kind: 'malformed' };
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const answer = await issues.fetch({ projectId: issue.projectId, limit: ISSUE_PAGE_MAX, ...(cursor === undefined ? {} : { cursor }) });
      if (!isAnswered(answer.outcome)) return { kind: 'error' };
      const page = answer.data as CursorPage<ValidationIssueRow> | null;
      if (!page) return { kind: 'not_found' };
      const row = page.rows.find(candidate => candidate.displayNo === no);
      if (row) return { kind: 'found', id: row.id };
      cursor = page.nextCursor;
      // A cursor that repeats would loop forever: the list cannot be read to its end.
      if (cursor !== undefined && seen.has(cursor)) return { kind: 'error' };
      if (cursor !== undefined) seen.add(cursor);
    } while (cursor !== undefined);
    return { kind: 'not_found' };
  }

  async function submit(targetId: string, values: StatusChangeValues): Promise<StatusChangeResult> {
    const move = issue.allowedTransitions.find(candidate => candidate.toState === targetId);
    if (!move) return { fieldErrors: {}, targetError: tx(stateChangeErrorText.toState.illegal_transition) };
    const input: Record<string, unknown> = { issueId: issue.id, toState: move.toState, ...(values.reason === undefined ? {} : { reason: values.reason }) };
    const missing: Record<string, string> = {};
    for (const name of PICKED_FIELDS) {
      const value = values[name]?.trim();
      const requirement = move.requirements[name];
      if (requirement === 'forbidden') continue;
      const required = requirement === 'required' ? stateChangeErrorMessage(name, 'required') : undefined;
      if (value) input[name] = value;
      else if (required) missing[name] = tx(required);
    }
    if (Object.keys(missing).length > 0) return { fieldErrors: missing };
    const duplicate = input.duplicateOfIssueId;
    if (typeof duplicate === 'string' && !isUuid(duplicate)) {
      const found = await findIssueNo(duplicate);
      if (found.kind === 'error') return { fieldErrors: {} };
      if (found.kind !== 'found') return { fieldErrors: { duplicateOfIssueId: tx(stateChangeErrorText.duplicateOfIssueId[found.kind]) } };
      input.duplicateOfIssueId = found.id;
    }
    restoreFocus.current = true;
    try {
      const result = await action.run(input, { expectedVersion: issue.stateVersion });
      if (!REREAD_OUTCOMES.has(result.outcome)) restoreFocus.current = false;
      return stateChangeAnswer(result, tx);
    } catch (error) {
      // A delivery the Kernel rejects (session or host replaced) causes no re-read; the control shows its generic error.
      restoreFocus.current = false;
      throw error;
    }
  }

  return <div ref={root}>
    <StatusChangeControl key={issue.id} current={{ label: hidden ? '' : tx(ISSUE_STATE_TEXT[issue.state]), tone: STATE_TONE }}
      // A typed state change is not lost by accident: 취소, Escape or the trigger asks first, as on the knowledge Item (rq11b Q45).
      targets={targets} onSubmit={submit} messages={{ conflict: tx(issueText.stateConflict) }} confirmDiscard />
  </div>;
}
