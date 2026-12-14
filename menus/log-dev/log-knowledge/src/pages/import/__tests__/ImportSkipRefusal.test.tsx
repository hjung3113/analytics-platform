// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, type ImportRowView } from '../../../endpoints';
import { catalogMessages, importMessages } from '../../../messages';
import { ImportWizard } from '../ImportWizard';
import { clearDraft } from '../importDraft';
import { knowledgeRegistry, mountWith } from '../../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage'], {
  description: { ko: '목적', en: 'Purpose' },
  homeMenuId: 'log-knowledge-catalog',
  permission: CATALOG_MANAGE_PERMISSION,
});
const session = testSession(['knowledge:catalog-manage', 'platform:view'], {
  user: { id: 'admin', name: 'admin', title: { ko: '관리자', en: 'Admin' } },
});
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const answer = (over: Partial<ActionResponse<unknown>>): ActionResponse<never> =>
  ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test', ...over }) as ActionResponse<never>;

const conflictRow: ImportRowView = {
  rowNo: 2,
  raw: { 설비사명: 'M2', 공정명: '', 모델명: 'Model 2' },
  normalized: null,
  errors: [{ field: 'model_name', code: 'ambiguous_name' }],
  planState: 'conflict',
  targetId: 'abc',
  targetVersion: null,
  resolution: null,
  mapTargetId: null,
  applyStatus: null,
  applyError: null,
  resultTargetId: null,
  creates: null,
};

let resolveOutcome: ActionResponse<never>['outcome'] = 'ok';
let restoreGeometry: () => void;

const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint === 'logKnowledge.importDetail') {
      return ok({
        job: { id: 'job-1', status: 'review_required', planVersion: 1, rowVersion: 1, mapping: null, headers: [] },
        rows: [conflictRow],
        total: 1,
        applyCounts: { applied: 0, unchanged: 0, skipped: 0, excluded: 0, unresolved: 1, conflict: 1, failed: 0 },
      });
    }
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => {
    if (req.action === 'logKnowledge.importPaste') return answer({ data: { jobId: 'job-1', rowCount: 1, status: 'mapped' } });
    if (req.action === 'logKnowledge.importValidate') return answer({ data: { jobId: 'job-1', status: 'review_required', planVersion: 1 }, version: '1' });
    if (req.action === 'logKnowledge.importResolve') return answer({ outcome: resolveOutcome });
    return answer({});
  },
});

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  resolveOutcome = 'ok';
  clearDraft();
  restoreGeometry = stubCompactTableGeometry();
});

afterEach(() => {
  cleanup();
  restoreGeometry();
});

describe('import skip refusal handling (#4191 sibling)', () => {
  it.each([
    ['forbidden', catalogMessages.forbidden.ko],
    ['not_found', importMessages.jobNotFound.ko],
  ] as const)('shows %s refusal text instead of skipSaveFailed when importResolve returns %s', async (outcome, expectedText) => {
    window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
    mountWith({ registry, adapter, ui: <ImportWizard onExit={vi.fn()} /> });

    const maker = await screen.findByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' }, slow);
    const model = screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' });
    fireEvent.change(maker, { target: { value: 'M2' } });
    fireEvent.change(model, { target: { value: 'Model 2' } });
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    fireEvent.click(await screen.findByRole('button', { name: '다음 단계' }, slow));

    resolveOutcome = outcome;
    fireEvent.click(await screen.findByRole('button', { name: '모두 건너뛰기' }, slow));

    expect(await screen.findByText(expectedText, {}, slow)).toBeTruthy();
    expect(screen.queryByText(importMessages.skipSaveFailed.ko)).toBeNull();
  });
});
