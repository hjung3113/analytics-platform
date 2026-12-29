import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../../../../lib/api/types';
import { SURVEY_BUILDER_COPY } from '../../../../../../lib/copy/survey-builder';
import type { Survey, SurveyQuestion } from '../../../../types';
import {
  type BuilderEvent,
  type BuilderState,
  builderReducer,
  createInitialBuilderState,
} from '../builderReducer';
import { type DraftEdit, draftFromSurvey } from '../draftState';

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

function makeDirtyEdit(basedOn = V1, title = '수정한 제목'): NonNullable<DraftEdit> {
  const base = makeSurvey({ updated_at: basedOn });
  return {
    basedOn,
    baseLinkId: null,
    draft: { ...draftFromSurvey(base), title },
    saveMayLand: false,
  };
}

type StateKey =
  | 'editing_clean'
  | 'editing_dirty'
  | 'choosing'
  | 'asking_clean'
  | 'asking_dirty'
  | 'waiting_save_only_running'
  | 'waiting_save_only_settled'
  | 'waiting_save_start_running'
  | 'waiting_save_start_settled'
  | 'waiting_open_running'
  | 'waiting_open_settled'
  | 'leaving';

type EventKey =
  | 'edit_draft'
  | 'press_save'
  | 'press_start'
  | 'confirm_start'
  | 'cancel_start'
  | 'open_comparison'
  | 'close_comparison'
  | 'use_stored_draft'
  | 'save_mine_from_comparison'
  | 'show_stored'
  | 'back'
  | 'write_ended_ok'
  | 'write_ended_lost'
  | 'read_succeeded_matching_draft'
  | 'read_succeeded_moved_draft'
  | 'read_succeeded_open'
  | 'read_succeeded_closed'
  | 'read_failed';

const SURVEY_V1 = makeSurvey({ updated_at: V1 });
const SURVEY_V2_MATCHING = makeSurvey({ updated_at: V2, title: '수정한 제목' });
const SURVEY_V2_MOVED = makeSurvey({ updated_at: V2, title: '다른 창 제목' });
const SURVEY_OPEN = makeSurvey({ status: 'open', updated_at: V2, opened_at: V2 });
const SURVEY_CLOSED = makeSurvey({ status: 'closed', updated_at: V2, closed_at: V2 });

function buildState(key: StateKey): BuilderState {
  const base = createInitialBuilderState();
  const dirty = makeDirtyEdit(V1, '수정한 제목');
  const saveWrite = {
    kind: 'running' as const,
    write: 'save' as const,
    id: 1,
    body: {
      title: '수정한 제목',
      description: '원본 설명',
      questions: [{ id: Q1_ID, kind: 'text' as const, prompt: '질문 1', is_required: false }],
    },
    ifMatch: V1,
  };
  const openWrite = {
    kind: 'running' as const,
    write: 'open' as const,
    id: 1,
    ifMatch: V1,
  };

  switch (key) {
    case 'editing_clean':
      return base;
    case 'editing_dirty':
      return { ...base, edit: dirty };
    case 'choosing':
      return { ...base, step: { kind: 'choosing', version: V2 }, edit: dirty };
    case 'asking_clean':
      return { ...base, step: { kind: 'asking', version: V1 }, edit: null };
    case 'asking_dirty':
      return { ...base, step: { kind: 'asking', version: V1 }, edit: dirty };
    case 'waiting_save_only_running':
      return {
        ...base,
        step: { kind: 'waiting', sent: 'save', thenStart: false },
        edit: dirty,
        sentWrite: saveWrite,
        nextWriteId: 2,
      };
    case 'waiting_save_only_settled':
      return {
        ...base,
        step: { kind: 'waiting', sent: 'save', thenStart: false },
        edit: dirty,
        sentWrite: { kind: 'none' },
        nextWriteId: 2,
      };
    case 'waiting_save_start_running':
      return {
        ...base,
        step: { kind: 'waiting', sent: 'save', thenStart: true },
        edit: dirty,
        sentWrite: saveWrite,
        nextWriteId: 2,
      };
    case 'waiting_save_start_settled':
      return {
        ...base,
        step: { kind: 'waiting', sent: 'save', thenStart: true },
        edit: dirty,
        sentWrite: { kind: 'none' },
        nextWriteId: 2,
      };
    case 'waiting_open_running':
      return {
        ...base,
        step: { kind: 'waiting', sent: 'open', version: V1 },
        edit: null,
        sentWrite: openWrite,
        nextWriteId: 2,
      };
    case 'waiting_open_settled':
      return {
        ...base,
        step: { kind: 'waiting', sent: 'open', version: V1 },
        edit: null,
        sentWrite: { kind: 'none' },
        nextWriteId: 2,
      };
    case 'leaving':
      return { ...base, step: { kind: 'leaving' }, edit: null, sentWrite: { kind: 'none' } };
  }
}

function buildEvent(key: EventKey): BuilderEvent {
  switch (key) {
    case 'edit_draft':
      return {
        type: 'edit_draft',
        survey: SURVEY_V1,
        confirmed: true,
        update: (draft) => ({ ...draft, title: '새 입력' }),
      };
    case 'press_save':
      return { type: 'press_save', survey: SURVEY_V1, sendLocked: false, valid: true };
    case 'press_start':
      return {
        type: 'press_start',
        survey: SURVEY_V1,
        sendLocked: false,
        hasQuestions: true,
        valid: true,
      };
    case 'confirm_start':
      return { type: 'confirm_start', sendLocked: false };
    case 'cancel_start':
      return { type: 'cancel_start' };
    case 'open_comparison':
      return { type: 'open_comparison', survey: SURVEY_V2_MOVED };
    case 'close_comparison':
      return { type: 'close_comparison' };
    case 'use_stored_draft':
      return { type: 'use_stored_draft', sendLocked: false };
    case 'save_mine_from_comparison':
      return {
        type: 'save_mine_from_comparison',
        survey: SURVEY_V2_MOVED,
        sendLocked: false,
        valid: true,
      };
    case 'show_stored':
      return { type: 'show_stored' };
    case 'back':
      return { type: 'back' };
    case 'write_ended_ok':
      return { type: 'write_ended', write: 'save', id: 1, outcome: 'ok' };
    case 'write_ended_lost':
      return {
        type: 'write_ended',
        write: 'save',
        id: 1,
        outcome: 'lost',
        cause: new ApiError(503, { code: 'internal.unexpected', message: 'boom' }),
      };
    case 'read_succeeded_matching_draft':
      return { type: 'read_succeeded', survey: SURVEY_V2_MATCHING };
    case 'read_succeeded_moved_draft':
      return { type: 'read_succeeded', survey: SURVEY_V2_MOVED };
    case 'read_succeeded_open':
      return { type: 'read_succeeded', survey: SURVEY_OPEN };
    case 'read_succeeded_closed':
      return { type: 'read_succeeded', survey: SURVEY_CLOSED };
    case 'read_failed':
      return { type: 'read_failed' };
  }
}

type CellExpectation = {
  stepKind: BuilderState['step']['kind'];
  thenStart?: boolean;
  sent?: 'save' | 'open';
  editPresent?: boolean;
  saveMayLand?: boolean;
  sentWriteKind?: BuilderState['sentWrite']['kind'];
  sentWriteType?: 'save' | 'open';
  notice?: string | null;
};

const ALL_STATES: StateKey[] = [
  'editing_clean',
  'editing_dirty',
  'choosing',
  'asking_clean',
  'asking_dirty',
  'waiting_save_only_running',
  'waiting_save_only_settled',
  'waiting_save_start_running',
  'waiting_save_start_settled',
  'waiting_open_running',
  'waiting_open_settled',
  'leaving',
];

const ALL_EVENTS: EventKey[] = [
  'edit_draft',
  'press_save',
  'press_start',
  'confirm_start',
  'cancel_start',
  'open_comparison',
  'close_comparison',
  'use_stored_draft',
  'save_mine_from_comparison',
  'show_stored',
  'back',
  'write_ended_ok',
  'write_ended_lost',
  'read_succeeded_matching_draft',
  'read_succeeded_moved_draft',
  'read_succeeded_open',
  'read_succeeded_closed',
  'read_failed',
];

const TABLE: Record<StateKey, Record<EventKey, CellExpectation>> = {
  editing_clean: {
    edit_draft: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    press_save: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    press_start: { stepKind: 'asking', editPresent: false, sentWriteKind: 'none' },
    confirm_start: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    cancel_start: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    open_comparison: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    close_comparison: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    use_stored_draft: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    save_mine_from_comparison: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    show_stored: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    back: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    write_ended_ok: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    write_ended_lost: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    read_succeeded_matching_draft: { stepKind: 'editing', editPresent: false },
    read_succeeded_moved_draft: { stepKind: 'editing', editPresent: false },
    read_succeeded_open: { stepKind: 'editing', editPresent: false },
    read_succeeded_closed: { stepKind: 'editing', editPresent: false },
    read_failed: { stepKind: 'editing', editPresent: false },
  },
  editing_dirty: {
    edit_draft: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    press_save: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running', sentWriteType: 'save' },
    press_start: { stepKind: 'asking', editPresent: true, sentWriteKind: 'none' },
    confirm_start: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    cancel_start: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    open_comparison: { stepKind: 'choosing', editPresent: true, sentWriteKind: 'none' },
    close_comparison: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    use_stored_draft: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    save_mine_from_comparison: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    show_stored: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    back: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    write_ended_ok: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    write_ended_lost: { stepKind: 'editing', editPresent: true, sentWriteKind: 'none' },
    read_succeeded_matching_draft: { stepKind: 'editing', editPresent: false },
    read_succeeded_moved_draft: { stepKind: 'editing', editPresent: true },
    read_succeeded_open: { stepKind: 'editing', editPresent: true },
    read_succeeded_closed: { stepKind: 'editing', editPresent: true },
    read_failed: { stepKind: 'editing', editPresent: true },
  },
  choosing: {
    edit_draft: { stepKind: 'choosing', editPresent: true },
    press_save: { stepKind: 'choosing', editPresent: true },
    press_start: { stepKind: 'choosing', editPresent: true },
    confirm_start: { stepKind: 'choosing', editPresent: true },
    cancel_start: { stepKind: 'choosing', editPresent: true },
    open_comparison: { stepKind: 'choosing', editPresent: true },
    close_comparison: { stepKind: 'editing', editPresent: true },
    use_stored_draft: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    save_mine_from_comparison: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running', sentWriteType: 'save' },
    show_stored: { stepKind: 'choosing', editPresent: true },
    back: { stepKind: 'choosing', editPresent: true },
    write_ended_ok: { stepKind: 'choosing', editPresent: true },
    write_ended_lost: { stepKind: 'choosing', editPresent: true },
    read_succeeded_matching_draft: { stepKind: 'editing', editPresent: false },
    read_succeeded_moved_draft: { stepKind: 'choosing', editPresent: true },
    read_succeeded_open: { stepKind: 'editing', editPresent: true },
    read_succeeded_closed: { stepKind: 'editing', editPresent: true },
    read_failed: { stepKind: 'choosing', editPresent: true },
  },
  asking_clean: {
    edit_draft: { stepKind: 'asking', editPresent: false },
    press_save: { stepKind: 'asking', editPresent: false },
    press_start: { stepKind: 'asking', editPresent: false },
    confirm_start: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running', sentWriteType: 'open' },
    cancel_start: { stepKind: 'editing', editPresent: false },
    open_comparison: { stepKind: 'asking', editPresent: false },
    close_comparison: { stepKind: 'asking', editPresent: false },
    use_stored_draft: { stepKind: 'asking', editPresent: false },
    save_mine_from_comparison: { stepKind: 'asking', editPresent: false },
    show_stored: { stepKind: 'asking', editPresent: false },
    back: { stepKind: 'asking', editPresent: false },
    write_ended_ok: { stepKind: 'asking', editPresent: false },
    write_ended_lost: { stepKind: 'asking', editPresent: false },
    read_succeeded_matching_draft: { stepKind: 'editing', editPresent: false, notice: SURVEY_BUILDER_COPY.startMovedNotice },
    read_succeeded_moved_draft: { stepKind: 'editing', editPresent: false, notice: SURVEY_BUILDER_COPY.startMovedNotice },
    read_succeeded_open: { stepKind: 'editing', editPresent: false, notice: null },
    read_succeeded_closed: { stepKind: 'editing', editPresent: false, notice: null },
    read_failed: { stepKind: 'asking', editPresent: false },
  },
  asking_dirty: {
    edit_draft: { stepKind: 'asking', editPresent: true },
    press_save: { stepKind: 'asking', editPresent: true },
    press_start: { stepKind: 'asking', editPresent: true },
    confirm_start: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running', sentWriteType: 'save' },
    cancel_start: { stepKind: 'editing', editPresent: true },
    open_comparison: { stepKind: 'asking', editPresent: true },
    close_comparison: { stepKind: 'asking', editPresent: true },
    use_stored_draft: { stepKind: 'asking', editPresent: true },
    save_mine_from_comparison: { stepKind: 'asking', editPresent: true },
    show_stored: { stepKind: 'asking', editPresent: true },
    back: { stepKind: 'asking', editPresent: true },
    write_ended_ok: { stepKind: 'asking', editPresent: true },
    write_ended_lost: { stepKind: 'asking', editPresent: true },
    read_succeeded_matching_draft: { stepKind: 'editing', editPresent: false, notice: SURVEY_BUILDER_COPY.startMovedNotice },
    read_succeeded_moved_draft: { stepKind: 'editing', editPresent: true, notice: null },
    read_succeeded_open: { stepKind: 'editing', editPresent: true, notice: null },
    read_succeeded_closed: { stepKind: 'editing', editPresent: true, notice: null },
    read_failed: { stepKind: 'asking', editPresent: true },
  },
  waiting_save_only_running: {
    edit_draft: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    press_save: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    press_start: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    confirm_start: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    cancel_start: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    open_comparison: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    close_comparison: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    use_stored_draft: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    save_mine_from_comparison: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    show_stored: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    back: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    write_ended_ok: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'none' },
    write_ended_lost: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, saveMayLand: true, sentWriteKind: 'failed' },
    read_succeeded_matching_draft: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    read_succeeded_moved_draft: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    read_succeeded_open: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    read_succeeded_closed: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
    read_failed: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running' },
  },
  waiting_save_only_settled: {
    edit_draft: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    press_save: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    press_start: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    confirm_start: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    cancel_start: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    open_comparison: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    close_comparison: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    use_stored_draft: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    save_mine_from_comparison: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    show_stored: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    back: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    write_ended_ok: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    write_ended_lost: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
    read_succeeded_matching_draft: { stepKind: 'editing', editPresent: false, sentWriteKind: 'none' },
    read_succeeded_moved_draft: { stepKind: 'editing', editPresent: true },
    read_succeeded_open: { stepKind: 'editing', editPresent: true },
    read_succeeded_closed: { stepKind: 'editing', editPresent: true },
    read_failed: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true },
  },
  waiting_save_start_running: {
    edit_draft: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    press_save: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    press_start: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    confirm_start: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    cancel_start: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    open_comparison: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    close_comparison: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    use_stored_draft: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    save_mine_from_comparison: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    show_stored: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    back: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, sentWriteKind: 'running', notice: SURVEY_BUILDER_COPY.startCancelledByBackNotice },
    write_ended_ok: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'none' },
    write_ended_lost: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, saveMayLand: true, sentWriteKind: 'failed' },
    read_succeeded_matching_draft: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    read_succeeded_moved_draft: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    read_succeeded_open: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    read_succeeded_closed: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
    read_failed: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true, sentWriteKind: 'running' },
  },
  waiting_save_start_settled: {
    edit_draft: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    press_save: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    press_start: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    confirm_start: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    cancel_start: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    open_comparison: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    close_comparison: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    use_stored_draft: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    save_mine_from_comparison: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    show_stored: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    back: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, notice: SURVEY_BUILDER_COPY.startCancelledByBackNotice },
    write_ended_ok: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    write_ended_lost: { stepKind: 'waiting', sent: 'save', thenStart: true, editPresent: true },
    read_succeeded_matching_draft: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running', sentWriteType: 'open', notice: null },
    read_succeeded_moved_draft: { stepKind: 'editing', editPresent: true, notice: SURVEY_BUILDER_COPY.startDroppedByDraftChangeNotice },
    read_succeeded_open: { stepKind: 'editing', editPresent: true, notice: null },
    read_succeeded_closed: { stepKind: 'editing', editPresent: true, notice: SURVEY_BUILDER_COPY.startDroppedByClosedNotice },
    read_failed: { stepKind: 'waiting', sent: 'save', thenStart: false, editPresent: true, notice: SURVEY_BUILDER_COPY.startDroppedByReadErrorNotice },
  },
  waiting_open_running: {
    edit_draft: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    press_save: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    press_start: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    confirm_start: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    cancel_start: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    open_comparison: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    close_comparison: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    use_stored_draft: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    save_mine_from_comparison: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    show_stored: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    back: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    // write_ended_ok/lost here are for write: 'save', so waiting_open_running ignores them!
    write_ended_ok: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    write_ended_lost: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    read_succeeded_matching_draft: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    read_succeeded_moved_draft: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    read_succeeded_open: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    read_succeeded_closed: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
    read_failed: { stepKind: 'waiting', sent: 'open', editPresent: false, sentWriteKind: 'running' },
  },
  waiting_open_settled: {
    edit_draft: { stepKind: 'waiting', sent: 'open', editPresent: false },
    press_save: { stepKind: 'waiting', sent: 'open', editPresent: false },
    press_start: { stepKind: 'waiting', sent: 'open', editPresent: false },
    confirm_start: { stepKind: 'waiting', sent: 'open', editPresent: false },
    cancel_start: { stepKind: 'waiting', sent: 'open', editPresent: false },
    open_comparison: { stepKind: 'waiting', sent: 'open', editPresent: false },
    close_comparison: { stepKind: 'waiting', sent: 'open', editPresent: false },
    use_stored_draft: { stepKind: 'waiting', sent: 'open', editPresent: false },
    save_mine_from_comparison: { stepKind: 'waiting', sent: 'open', editPresent: false },
    show_stored: { stepKind: 'waiting', sent: 'open', editPresent: false },
    back: { stepKind: 'waiting', sent: 'open', editPresent: false },
    write_ended_ok: { stepKind: 'waiting', sent: 'open', editPresent: false },
    write_ended_lost: { stepKind: 'waiting', sent: 'open', editPresent: false },
    read_succeeded_matching_draft: { stepKind: 'editing', editPresent: false, notice: SURVEY_BUILDER_COPY.startMovedNotice },
    read_succeeded_moved_draft: { stepKind: 'editing', editPresent: false, notice: SURVEY_BUILDER_COPY.startMovedNotice },
    read_succeeded_open: { stepKind: 'leaving', editPresent: false, sentWriteKind: 'none', notice: null },
    read_succeeded_closed: { stepKind: 'editing', editPresent: false, notice: null },
    read_failed: { stepKind: 'waiting', sent: 'open', editPresent: false },
  },
  leaving: {
    edit_draft: { stepKind: 'leaving', editPresent: false },
    press_save: { stepKind: 'leaving', editPresent: false },
    press_start: { stepKind: 'leaving', editPresent: false },
    confirm_start: { stepKind: 'leaving', editPresent: false },
    cancel_start: { stepKind: 'leaving', editPresent: false },
    open_comparison: { stepKind: 'leaving', editPresent: false },
    close_comparison: { stepKind: 'leaving', editPresent: false },
    use_stored_draft: { stepKind: 'leaving', editPresent: false },
    save_mine_from_comparison: { stepKind: 'leaving', editPresent: false },
    show_stored: { stepKind: 'leaving', editPresent: false },
    back: { stepKind: 'leaving', editPresent: false },
    write_ended_ok: { stepKind: 'leaving', editPresent: false },
    write_ended_lost: { stepKind: 'leaving', editPresent: false },
    read_succeeded_matching_draft: { stepKind: 'leaving', editPresent: false },
    read_succeeded_moved_draft: { stepKind: 'leaving', editPresent: false },
    read_succeeded_open: { stepKind: 'leaving', editPresent: false },
    read_succeeded_closed: { stepKind: 'leaving', editPresent: false },
    read_failed: { stepKind: 'leaving', editPresent: false },
  },
};

describe('builderReducer — complete state x event table (ADVISOR17)', () => {
  const cases: Array<[StateKey, EventKey, CellExpectation]> = [];
  for (const stateKey of ALL_STATES) {
    for (const eventKey of ALL_EVENTS) {
      cases.push([stateKey, eventKey, TABLE[stateKey][eventKey]]);
    }
  }

  it.each(cases)('%s + %s', (stateKey, eventKey, expected) => {
    const next = builderReducer(buildState(stateKey), buildEvent(eventKey));
    expect(next.step.kind).toBe(expected.stepKind);
    if (expected.sent !== undefined && next.step.kind === 'waiting') {
      expect(next.step.sent).toBe(expected.sent);
    }
    if (expected.thenStart !== undefined && next.step.kind === 'waiting' && next.step.sent === 'save') {
      expect(next.step.thenStart).toBe(expected.thenStart);
    }
    if (expected.editPresent !== undefined) {
      expect(next.edit !== null).toBe(expected.editPresent);
    }
    if (expected.saveMayLand !== undefined) {
      expect(next.edit?.saveMayLand).toBe(expected.saveMayLand);
    }
    if (expected.sentWriteKind !== undefined) {
      expect(next.sentWrite.kind).toBe(expected.sentWriteKind);
    }
    if (expected.sentWriteType !== undefined && next.sentWrite.kind === 'running') {
      expect(next.sentWrite.write).toBe(expected.sentWriteType);
    }
    if (expected.notice !== undefined) {
      expect(next.startNotice).toBe(expected.notice);
    }
  });

  it('waiting_open_running settles its own open write_ended (ok and rejected) and ignores stale write IDs', () => {
    const s = buildState('waiting_open_running');
    // Stale id ignored
    const stale = builderReducer(s, { type: 'write_ended', write: 'open', id: 99, outcome: 'ok' });
    expect(stale.sentWrite.kind).toBe('running');

    // Matching ok settles sentWrite, keeps waiting_open until read confirms
    const ok = builderReducer(s, { type: 'write_ended', write: 'open', id: 1, outcome: 'ok' });
    expect(ok.step).toEqual({ kind: 'waiting', sent: 'open', version: V1 });
    expect(ok.sentWrite).toEqual({ kind: 'none' });

    // Matching rejection records failure cause, keeps waiting_open until read confirms
    const cause = new ApiError(422, { code: 'validation.failed', message: 'bad' });
    const rej = builderReducer(s, { type: 'write_ended', write: 'open', id: 1, outcome: 'rejected', cause });
    expect(rej.step).toEqual({ kind: 'waiting', sent: 'open', version: V1 });
    expect(rej.sentWrite).toEqual({ kind: 'failed', write: 'open', cause });
  });
});
