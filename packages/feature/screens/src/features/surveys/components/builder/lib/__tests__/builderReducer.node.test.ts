import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../../../../lib/api/types';
import { SURVEY_BUILDER_COPY } from '../../../../../../lib/copy/survey-builder';
import type { Survey, SurveyQuestion } from '../../../../types';
import {
  type BuilderEvent,
  type BuilderState,
  type WriteOutcome,
  canOpenComparison,
  builderReducer,
  createInitialBuilderState,
} from '../builderReducer';
import { draftFromSurvey, holdSurvey } from '../draftState';

const SURVEY_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const Q1_ID = '11111111-1111-4111-8111-111111111201';
const V1 = '2026-07-02T00:00:01.000Z';
const V2 = '2026-07-02T00:00:02.000Z';

function makeQuestion(prompt = '질문 1'): SurveyQuestion {
  return {
    id: Q1_ID,
    survey_id: SURVEY_ID,
    kind: 'text',
    prompt,
    is_required: false,
    options: null,
    rating_min: null,
    rating_max: null,
    rating_low_label: null,
    rating_high_label: null,
    sort_order: 0,
    branch_depth: 0,
    branch_parent_question_id: null,
    branch_trigger_option_key: null,
  };
}

function makeSurvey(overrides?: Partial<Survey>): Survey {
  return {
    id: SURVEY_ID,
    workspace_id: '9a1b2c3d-0000-4111-8222-333344445555',
    display_id: 'SRV-1',
    type: 'discovery',
    status: 'draft',
    title: '원본 제목',
    description: '원본 설명',
    primary_managed_system_id: '3a1b2c3d-0000-4111-8222-333344445555',
    analytics_area_id: null,
    operator_actor_id: null,
    responses_identity_protected: true,
    created_by: '4a1b2c3d-0000-4111-8222-333344445555',
    opened_at: null,
    closed_at: null,
    created_at: '2026-06-30T00:00:00.000Z',
    updated_at: V1,
    questions: [makeQuestion()],
    outcome_task_link: null,
    ...overrides,
  };
}

const original = makeSurvey();
const localTitle = '수정한 제목';
const matching = makeSurvey({ updated_at: V2, title: localTitle });
const moved = makeSurvey({ updated_at: V2, title: '다른 창 제목' });
const opened = makeSurvey({ status: 'open', updated_at: V2, opened_at: V2 });
const closed = makeSurvey({ status: 'closed', updated_at: V2, closed_at: V2 });
const clean = createInitialBuilderState();
const editTitle: BuilderEvent = {
  type: 'edit_draft',
  survey: original,
  confirmed: true,
  update: (draft) => ({ ...draft, title: localTitle }),
};
const dirty = builderReducer(clean, editTitle);
const savedEdit = { basedOn: V1, baseLinkId: null, draft: { ...draftFromSurvey(original), title: localTitle }, saveMayLand: false };
const save: BuilderEvent = { type: 'press_save', survey: original, sendLocked: false, valid: true };
const start: BuilderEvent = { type: 'press_start', survey: original, sendLocked: false, hasQuestions: true, valid: true };
const confirm: BuilderEvent = { type: 'confirm_start', sendLocked: false };
const compare: BuilderEvent = { type: 'open_comparison', survey: moved };
const useStored: BuilderEvent = { type: 'use_stored_draft', sendLocked: false };
const useMine: BuilderEvent = { type: 'save_mine_from_comparison', sendLocked: false, valid: true };
const remove: BuilderEvent = { type: 'remove_question', id: Q1_ID, survey: original, confirmed: true };
const showStored: BuilderEvent = { type: 'show_stored', survey: opened };
const askingClean = builderReducer(clean, start);
const askingDirty = builderReducer(dirty, start);
const choosing = builderReducer(dirty, compare);
const saving = builderReducer(dirty, save);
const savingToStart = builderReducer(askingDirty, confirm);
const opening = builderReducer(askingClean, confirm);
const rejected = new ApiError(422, { code: 'validation.failed', message: 'rejected' });
const lost = new ApiError(503, { code: 'internal.unexpected', message: 'lost' });
const retry: BuilderEvent = { type: 'retry_confirmation' };

function settle(id: number, write: WriteOutcome, survey?: Survey): BuilderEvent {
  return {
    type: 'attempt_settled',
    id,
    write,
    read: survey ? { kind: 'ok', survey } : { kind: 'failed' },
  };
}
const waitingAfterFailure = builderReducer(savingToStart, settle(1, { kind: 'rejected', cause: rejected }));
const retryingSave = builderReducer(waitingAfterFailure, retry);
const leaving = builderReducer(opening, settle(1, { kind: 'ok' }, opened));
const noAttempt = null;

const commandBody = {
  title: localTitle,
  description: '원본 설명',
  questions: [{ id: Q1_ID, kind: 'text', prompt: '질문 1', is_required: false }],
};

describe('builder reducer decisions', () => {
  const linked = {
    ...original,
    type: 'outcome',
    outcome_task_link: {
      id: Q1_ID,
      source_type: 'survey',
      target_type: 'task',
      relation_type: 'measures_outcome_of',
      status: 'active',
      managed_system_id: original.primary_managed_system_id,
      created_by: original.created_by,
      created_at: V1,
      updated_at: null,
      visibility_state: 'hidden',
    },
    result_availability: 'visible',
  } as const;
  const linkedAsking = builderReducer(clean, { ...start, survey: linked });
  const linkedWaiting = builderReducer(linkedAsking, confirm);
  const linkedDirty = builderReducer(clean, { ...editTitle, survey: linked });

  it.each([
    ['asking', linkedAsking],
    ['choosing', builderReducer(linkedDirty, { ...compare, survey: { ...linked, updated_at: V2 } })],
    ['waiting', builderReducer(linkedDirty, { ...save, survey: linked })],
    ['waiting', linkedWaiting],
    ['leaving', builderReducer(linkedWaiting, settle(1, { kind: 'ok' }, { ...linked, status: 'open' }))],
  ] as const)('%s keeps the link id without the link or results disclosure', (kind, current) => {
    expect(current.step.kind).toBe(kind);
    expect(current.step).toHaveProperty('survey');
    expect(current.step).not.toHaveProperty('survey.outcome_task_link');
    expect(current.step).not.toHaveProperty('survey.result_availability');
    expect(current.step).toHaveProperty('survey.linkId', Q1_ID);
  });

  const inertEvents: Array<[string, BuilderEvent]> = [
    ['edit', editTitle],
    ['remove', remove],
    ['save', save],
    ['Start', start],
    ['confirm Start', confirm],
    ['cancel Start', { type: 'cancel_start' }],
    ['compare', compare],
    ['close comparison', { type: 'close_comparison' }],
    ['use stored', useStored],
    ['use mine', useMine],
    ['show stored', showStored],
    ['ambient draft', { type: 'stored_changed', survey: matching }],
    ['ambient open', { type: 'stored_changed', survey: opened }],
    ['retry', retry],
    ['stale attempt', settle(99, { kind: 'ok' }, matching)],
  ];

  it.each([
    ['saving', saving],
    ['saving to Start', savingToStart],
    ['opening', opening],
    ['retrying', retryingSave],
    ['leaving', leaving],
  ] as const)('%s ignores events owned by another step or attempt', (_label, current) => {
    for (const [name, event] of inertEvents) expect(builderReducer(current, event), name).toBe(current);
  });

  it.each([
    ['clean Start', askingClean],
    ['dirty Start', askingDirty],
    ['comparison', choosing],
  ] as const)('%s ignores draft edits and question removals while the dialog owns the step', (_label, current) => {
    const queuedEdit: BuilderEvent = {
      ...editTitle,
      update: (draft) => ({ ...draft, title: '다시 수정한 제목' }),
    };
    expect.soft(builderReducer(current, queuedEdit), 'edit_draft').toBe(current);
    expect.soft(builderReducer(current, remove), 'remove_question').toBe(current);
  });

  it.each([
    ['no edit to save', clean, save],
    ['locked Save', dirty, { ...save, sendLocked: true }],
    ['invalid Save', dirty, { ...save, valid: false }],
    ['locked Start', dirty, { ...start, sendLocked: true }],
    ['invalid Start', dirty, { ...start, valid: false }],
    ['Start without questions', dirty, { ...start, hasQuestions: false }],
    ['confirmation without a dialog', dirty, confirm],
    ['locked confirmation', askingDirty, { ...confirm, sendLocked: true }],
    ['locked stored choice', choosing, { ...useStored, sendLocked: true }],
    ['locked local choice', choosing, { ...useMine, sendLocked: true }],
    ['view stored while still a draft', dirty, { ...showStored, survey: original }],
    ['missing question', dirty, { ...remove, id: 'missing' }],
    ['retry before failure', saving, retry],
    ['duplicate completion', waitingAfterFailure, settle(1, { kind: 'ok' }, matching)],
    ['same version while asking', askingDirty, { type: 'stored_changed', survey: original }],
    ['same version while choosing', choosing, { type: 'stored_changed', survey: moved }],
    ['Back after departure', leaving, { type: 'back' }],
  ] satisfies Array<[string, BuilderState, BuilderEvent]>)('ignores %s', (_label, current, event) => {
    expect(builderReducer(current, event)).toBe(current);
  });

  it.each([
    ['Save', dirty, save, false, original],
    ['confirmed dirty Start', askingDirty, confirm, true, original],
    ['save mine', choosing, useMine, false, moved],
  ] as const)('%s emits one Save carrying its version and the exact edited body', (_label, current, event, thenStart, survey) => {
    const next = builderReducer(current, event);
    const ifMatch = survey.updated_at;
    expect(next.step).toEqual({ kind: 'waiting', sent: 'save', thenStart, survey: holdSurvey(survey) });
    expect(next.edit).toEqual({ ...savedEdit, basedOn: ifMatch });
    expect(next.attempt).toEqual({ kind: 'save', id: 1, ifMatch, body: commandBody });
    expect(next.nextAttemptId).toBe(2);
  });

  it('confirms a clean Start against the version that was asked about', () => {
    expect(opening.step).toEqual({ kind: 'waiting', sent: 'open', survey: holdSurvey(original) });
    expect(opening.edit).toBeNull();
    expect(opening.attempt).toEqual({ kind: 'open', id: 1, ifMatch: V1 });
  });

  it.each([
    ['Save', { ...save, survey: moved }],
    ['Start', { ...start, survey: moved }],
    ['Compare', compare],
  ] satisfies Array<[string, BuilderEvent]>)('offers and accepts comparison through %s only in editing', (_label, event) => {
    expect(canOpenComparison(dirty, moved)).toBe(true);
    expect(canOpenComparison(saving, moved)).toBe(false);
    expect(builderReducer(dirty, event)).toEqual(choosing);
    expect(choosing.step).toEqual({ kind: 'choosing', survey: holdSurvey(moved) });
    expect(choosing.edit).toEqual(savedEdit);
    expect(choosing.attempt).toEqual(noAttempt);
  });

  it.each([
    ['cancel Start', askingDirty, { type: 'cancel_start' }, savedEdit],
    ['close comparison', choosing, { type: 'close_comparison' }, savedEdit],
    ['invalid local choice', choosing, { ...useMine, valid: false }, savedEdit],
    ['use stored choice', choosing, useStored, null],
    ['view stored non-draft', dirty, showStored, null],
  ] satisfies Array<[string, BuilderState, BuilderEvent, BuilderState['edit']]>)('%s returns to editing with the expected draft', (_label, current, event, edit) => {
    const next = builderReducer(current, event);
    expect(next.step).toEqual({ kind: 'editing' });
    expect(next.edit).toEqual(edit);
    expect(next.attempt).toEqual(noAttempt);
  });

  it.each([
    ['remote match', dirty, matching, null, null],
    ['remote conflict', dirty, moved, savedEdit, null],
    ['moved clean confirmation', askingClean, moved, null, SURVEY_BUILDER_COPY.startMovedNotice],
    ['moved matching confirmation', askingDirty, matching, null, SURVEY_BUILDER_COPY.startMovedNotice],
    ['moved conflicting confirmation', askingDirty, moved, savedEdit, null],
    ['remote Start', askingDirty, opened, savedEdit, null],
    ['remote Close', choosing, closed, savedEdit, null],
    ['new comparison version', choosing, { ...moved, updated_at: '2026-07-02T00:00:03.000Z' }, savedEdit, null],
  ] satisfies Array<[string, BuilderState, Survey, BuilderState['edit'], string | null]>)('%s only reconciles editing and its dialogs', (_label, current, survey, edit, notice) => {
    const next = builderReducer(current, { type: 'stored_changed', survey });
    expect(next.step).toEqual({ kind: 'editing' });
    expect(next.edit).toEqual(edit);
    expect(next.startNotice).toBe(notice);
    expect(next.attempt).toEqual(noAttempt);
  });

  it('removes by ID and detaches children without mutating a replayed draft', () => {
    const child = { ...makeQuestion('분기 질문'), id: 'child', sort_order: 1, branch_depth: 1, branch_parent_question_id: Q1_ID, branch_trigger_option_key: 'yes' };
    const survey = { ...original, questions: [makeQuestion(), child] };
    const event = { ...remove, survey };
    const next = builderReducer(clean, event);
    expect(next.edit?.draft.questions).toEqual([{
      ...child, sort_order: 0, branch_depth: 0, branch_parent_question_id: null, branch_trigger_option_key: null,
    }]);
    expect(builderReducer(clean, event)).toEqual(next);
    expect(survey.questions[1]).toEqual(child);
  });

  it('matching confirmation emits Start using the read version and a new attempt ID', () => {
    const next = builderReducer(savingToStart, settle(1, { kind: 'lost', cause: lost }, matching));
    expect(next.step).toEqual({ kind: 'waiting', sent: 'open', survey: holdSurvey(matching) });
    expect(next.edit).toBeNull();
    expect(next.savedAt).toBe(V2);
    expect(next.attempt).toEqual({ kind: 'open', id: 2, ifMatch: V2 });
    expect(builderReducer(next, settle(1, { kind: 'ok' }, matching))).toBe(next);
  });

  it.each([
    ['same-version mismatch', original, SURVEY_BUILDER_COPY.startDroppedBySaveErrorNotice],
    ['newer mismatch', moved, SURVEY_BUILDER_COPY.startDroppedByDraftChangeNotice],
    ['remote Start', opened, null],
    ['remote Close', closed, SURVEY_BUILDER_COPY.startDroppedByClosedNotice],
  ] as const)('%s retires the Start intent but keeps the edit and the rejection', (_label, survey, notice) => {
    const next = builderReducer(savingToStart, settle(1, { kind: 'rejected', cause: rejected }, survey));
    expect(next.step).toEqual({ kind: 'editing' });
    expect(next.edit).toEqual(savedEdit);
    expect(next.startNotice).toBe(notice);
    expect(next.attempt).toEqual(noAttempt);
    expect(next.writeFailure).toEqual({ write: 'save', cause: rejected });
  });

  it.each([
    ['failed read', waitingAfterFailure, SURVEY_BUILDER_COPY.startDroppedByReadErrorNotice],
    ['Back', builderReducer(savingToStart, { type: 'back' }), SURVEY_BUILDER_COPY.startCancelledByBackNotice],
  ] as const)('%s removes the intent but retains the Save lock', (_label, current, notice) => {
    expect(current.step).toEqual({ kind: 'waiting', sent: 'save', thenStart: false, survey: holdSurvey(original) });
    expect(current.edit).toEqual(savedEdit);
    expect(current.startNotice).toBe(notice);
  });

  it('Retry owns a new read only, retains rejection on mismatch, and never starts on a match', () => {
    expect(retryingSave.attempt).toEqual({ kind: 'retry', id: 2 });
    const mismatch = builderReducer(retryingSave, settle(2, { kind: 'skipped' }, moved));
    expect(mismatch.step).toEqual({ kind: 'editing' });
    expect(mismatch.edit).toEqual(savedEdit);
    expect(mismatch.writeFailure).toEqual({ write: 'save', cause: rejected });
    expect(mismatch.attempt).toEqual(noAttempt);
    const match = builderReducer(retryingSave, settle(2, { kind: 'skipped' }, matching));
    expect(match.step).toEqual({ kind: 'editing' });
    expect(match.edit).toBeNull();
    expect(match.attempt).toEqual(noAttempt);
    expect(match.savedAt).toBe(V2);
    expect(match.confirmationFailures).toBe(0);
  });

  it('a lost Save at its old version keeps the edit marked as able to land', () => {
    const next = builderReducer(saving, settle(1, { kind: 'lost', cause: lost }, original));
    expect(next.step).toEqual({ kind: 'editing' });
    expect(next.edit).toEqual({ ...savedEdit, saveMayLand: true });
    expect(next.attempt).toEqual(noAttempt);
  });

  it.each([
    ['succeeded', { kind: 'ok' }, null],
    ['rejected', { kind: 'rejected', cause: rejected }, rejected],
    ['lost', { kind: 'lost', cause: lost }, lost],
  ] satisfies Array<[string, WriteOutcome, ApiError | null]>)('Start %s with a failed read stays locked until its own retry', (_label, write, cause) => {
    const waiting = builderReducer(opening, settle(1, write));
    expect(waiting.step).toEqual({ kind: 'waiting', sent: 'open', survey: holdSurvey(original) });
    expect(waiting.attempt).toEqual(noAttempt);
    expect(waiting.writeFailure).toEqual(cause ? { write: 'open', cause } : null);
    const reread = builderReducer(waiting, retry);
    expect(reread.attempt).toEqual({ kind: 'retry', id: 2 });
    const next = builderReducer(reread, settle(2, { kind: 'skipped' }, opened));
    expect(next.step).toEqual({ kind: 'leaving', survey: holdSurvey(opened) });
    expect(next.attempt).toEqual(noAttempt);
  });

  it.each([
    ['same draft', original, null],
    ['new draft', moved, SURVEY_BUILDER_COPY.startMovedNotice],
    ['closed survey', closed, null],
  ] as const)('Start confirmed as %s stays in editing', (_label, survey, notice) => {
    const next = builderReducer(opening, settle(1, { kind: 'ok' }, survey));
    expect(next.step).toEqual({ kind: 'editing' });
    expect(next.edit).toBeNull();
    expect(next.attempt).toEqual(noAttempt);
    expect(next.startNotice).toBe(notice);
  });
});
