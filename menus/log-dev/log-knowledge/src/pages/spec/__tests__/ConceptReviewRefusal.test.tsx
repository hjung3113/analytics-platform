// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import type { ConceptMappingRow, ConceptSuggestion, ModelSpecData, SoftwareRow } from '../../../endpoints';
import { specMessages } from '../../../messages';
import { ChangeDrawer } from '../ChangeDrawer';
import SpecScreen from '../SpecScreen';
import { reviewOutcome } from '../conceptModel';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008';
const other = '00000003-0000-4000-8000-000000000009';
const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:spec-publish', 'knowledge:item-publish'], {
  description: { ko: '로그', en: 'Log' },
  homeMenuId: 'log-knowledge-models',
});
const spec: ModelSpecData = {
  revision: { id: 'r', modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: null, publishedAt: null, publishedBy: null },
  modules: [{ id: 'm', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }],
  events: [{ id: 'e', moduleId: 'm', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: '이동 요청 시', detailDocRef: null }],
  relations: [],
};
const row = (id: string, patch: Partial<ConceptMappingRow> = {}): ConceptMappingRow => ({
  id, conceptId: 'c', conceptLabel: '로봇 이동', kind: 'event', modelId, modelName: 'A-100', targetKind: 'event',
  targetKey: 'ROBOT/MOVE', targetName: 'Move', targetState: 'present', relationKind: 'equivalent', reviewState: 'proposed',
  origin: 'similarity', similarityScore: 0.9, similarityBasis: { name_trgm: 0.9 }, rejectReason: null,
  proposedBy: 'admin', proposedAt: '2026-11-01T00:00:00Z', reviewedBy: null, reviewedAt: null, version: 1, ...patch,
});
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;

let rows: ConceptMappingRow[] = [];
let suggestionRows: ConceptSuggestion[] = [];
let reads: MenuQuery[] = [];
let writes: MenuAction[] = [];
let nextAction: ((req: MenuAction) => ActionResponse<never> | undefined) | null = null;
let holdMappingsReload = false;
let releaseMappingsReload: (() => void) | null = null;
let failMappingsReload = false;
let restore: () => void;

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  rows = [row('a'), row('b', { modelId: other, modelName: 'B-10' }), row('z', { conceptId: 'd', conceptLabel: '다른 제안', targetKey: 'ARM/STOP' })];
  suggestionRows = [];
  reads = [];
  writes = [];
  nextAction = null;
  holdMappingsReload = false;
  releaseMappingsReload = null;
  failMappingsReload = false;
  restore = stubCompactTableGeometry();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  restore();
  vi.restoreAllMocks();
});

function mount(search = '&tab=concept', child?: React.ReactNode) {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&scopeId=MEM${search}`);
  const session = testSession(['platform:view', 'knowledge:spec-publish', 'knowledge:item-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async req => {
      reads.push(req);
      if (req.endpoint === 'logKnowledge.modelSpec') return ok(spec);
      if (req.endpoint === 'logKnowledge.conceptSuggestions') return ok({ rows: suggestionRows, total: suggestionRows.length });
      if (req.endpoint === 'logKnowledge.conceptMappings') {
        const p = req.params as { modelId?: string; conceptId?: string; reviewState?: string; kind?: string };
        if (holdMappingsReload && p.modelId === modelId && p.reviewState === 'proposed') {
          await new Promise<void>(resolve => { releaseMappingsReload = resolve; });
        }
        if (failMappingsReload && p.modelId === modelId && p.reviewState === 'proposed') {
          return { ...ok(null), outcome: 'error', recovery: { retryable: true } } as ApiResponse<never>;
        }
        const filtered = rows.filter(r =>
          (!p.modelId || r.modelId === p.modelId)
          && (!p.conceptId || r.conceptId === p.conceptId)
          && (!p.reviewState || r.reviewState === p.reviewState)
          && (!p.kind || r.kind === p.kind));
        return ok({ rows: filtered, total: filtered.length });
      }
      return ok({ rows: [], total: 0 });
    },
    menuAction: async req => {
      writes.push(req);
      const custom = nextAction?.(req);
      if (custom) return custom;
      return { outcome: 'ok', data: {}, version: '2', fieldErrors: [] } as unknown as ActionResponse<never>;
    },
  });
  return mountWith({ registry, adapter, ui: child ?? <SpecScreen params={{ modelId }} />, slot: true });
}

const proposedReads = () => reads.filter(r =>
  r.endpoint === 'logKnowledge.conceptMappings' && (r.params as { reviewState?: string }).reviewState === 'proposed').length;

describe('concept review not_found handling (#4191)', () => {
  it('maps not_found to its own ReviewOutcome kind and keeps error/unknown as failed', () => {
    expect(reviewOutcome({ outcome: 'not_found', fieldErrors: [] })).toEqual({ kind: 'not_found', message: specMessages.reviewTargetNotFound });
    expect(reviewOutcome({ outcome: 'error', fieldErrors: [] })).toEqual({ kind: 'failed', message: specMessages.conceptResultUnknown });
    expect(reviewOutcome({ outcome: 'unknown', fieldErrors: [] })).toEqual({ kind: 'failed', message: specMessages.conceptResultUnknown });
  });

  it('handles not_found on confirm: shows target-gone message, re-reads mappings, and leaves no stale card or buttons usable', async () => {
    mount();
    const card = await screen.findByRole('article', { name: '검토 a' }, slow);
    const beforeReads = proposedReads();
    holdMappingsReload = true;
    nextAction = () => {
      rows = rows.filter(r => r.id !== 'a');
      return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
    };

    fireEvent.click(within(card).getByRole('button', { name: '같은 개념으로 확정' }));

    // Even while re-read is pending, the stale card content and buttons are gone.
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.conceptResultUnknown.ko)).toBeNull();
    expect(screen.queryByText(specMessages.reviewResultUnknown.ko)).toBeNull();
    expect(within(card).queryByText('로봇 이동')).toBeNull();
    expect(within(card).queryByRole('button', { name: /확정|거절|취소/ })).toBeNull();
    await waitFor(() => expect(proposedReads()).toBeGreaterThan(beforeReads), slow);

    // Once re-read finishes and removes row 'a', the message remains in the review region and no stale card/buttons remain.
    holdMappingsReload = false;
    releaseMappingsReload?.();
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 a' })).toBeNull(), slow);
    expect(screen.getByText(specMessages.reviewTargetNotFound.ko)).toBeTruthy();
    expect(screen.getByRole('article', { name: '검토 z' })).toBeTruthy();
  });

  it('handles not_found on reject with the rejection form open and reload failing: hides stale card and all action buttons', async () => {
    mount();
    const card = await screen.findByRole('article', { name: '검토 a' }, slow);
    fireEvent.click(within(card).getByRole('button', { name: '거절' }));
    fireEvent.change(within(card).getByLabelText(/거절 사유/), { target: { value: '조건 다름' } });
    failMappingsReload = true;
    nextAction = () => ({ outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);

    fireEvent.click(within(card).getByRole('button', { name: '거절하기' }));

    expect(await within(card).findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    expect(within(card).queryByText('로봇 이동')).toBeNull();
    expect(within(card).queryByLabelText(/거절 사유/)).toBeNull();
    expect(within(card).queryByRole('button', { name: /확정|거절|취소/ })).toBeNull();
  });

  it('reuses gone handling in recover() when a conflicted row is already gone on re-read', async () => {
    mount();
    const card = await screen.findByRole('article', { name: '검토 a' }, slow);
    nextAction = () => ({ outcome: 'conflict', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);
    fireEvent.click(within(card).getByRole('button', { name: '같은 개념으로 확정' }));
    const reloadBtn = await within(card).findByRole('button', { name: '최신 불러오기' }, slow);

    const beforeReads = proposedReads();
    holdMappingsReload = true;
    rows = rows.filter(r => r.id !== 'a');
    fireEvent.click(reloadBtn);

    expect(await within(card).findByText(specMessages.proposalAlreadyReviewedOrGone.ko, {}, slow)).toBeTruthy();
    expect(within(card).queryByText('로봇 이동')).toBeNull();
    expect(within(card).queryByRole('button', { name: /확정|거절|최신 불러오기/ })).toBeNull();
    await waitFor(() => expect(proposedReads()).toBeGreaterThan(beforeReads), slow);
    holdMappingsReload = false;
    releaseMappingsReload?.();
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 a' })).toBeNull(), slow);
    expect(screen.getByText(specMessages.proposalAlreadyReviewedOrGone.ko)).toBeTruthy();
  });

  it('handles not_found on propose when materializing a computed suggestion', async () => {
    rows = [];
    suggestionRows = [{
      kind: 'event',
      source: { modelId, targetKey: 'ROBOT/MOVE', name: 'Move' },
      candidate: { modelId: other, modelName: 'B-10', targetKey: 'ROBOT/MOVE', name: 'Move' },
      score: 0.8,
      basis: { name_trgm: 1 },
      proposal: true,
    }];
    mount();
    const card = await screen.findByRole('article', { name: /검토 ROBOT\/MOVE/ }, slow);
    const beforeReads = proposedReads();
    nextAction = req => {
      if (req.action === 'logKnowledge.conceptPropose') {
        suggestionRows = [];
        return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
      }
      return undefined;
    };

    fireEvent.click(within(card).getByRole('button', { name: '같은 개념으로 확정' }));

    await waitFor(() => expect(writes.map(w => w.action)).toEqual(['logKnowledge.conceptPropose']), slow);
    await waitFor(() => expect(proposedReads()).toBeGreaterThan(beforeReads), slow);
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.proposalWriteFailed.ko)).toBeNull();
    expect(screen.queryByRole('button', { name: /확정|거절/ })).toBeNull();
  });

  it('handles the pair case when the first row confirms ok and the second returns not_found', async () => {
    rows = [];
    suggestionRows = [{
      kind: 'event',
      source: { modelId, targetKey: 'ROBOT/MOVE', name: 'Move' },
      candidate: { modelId: other, modelName: 'B-10', targetKey: 'ROBOT/MOVE', name: 'Move' },
      score: 0.8,
      basis: { name_trgm: 1 },
      proposal: true,
    }];
    mount();
    const card = await screen.findByRole('article', { name: /검토 ROBOT\/MOVE/ }, slow);
    const beforeReads = proposedReads();
    let confirmCount = 0;
    nextAction = req => {
      if (req.action === 'logKnowledge.conceptPropose') {
        rows = [row('new-a', { conceptId: 'new-c' }), row('new-b', { conceptId: 'new-c', modelId: other, modelName: 'B-10' })];
        return { outcome: 'ok', data: { conceptId: 'new-c', mappingId: 'new-a', pairMappingId: 'new-b' }, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
      }
      if (req.action === 'logKnowledge.conceptConfirm') {
        confirmCount += 1;
        if (confirmCount === 1) {
          rows = rows.map(r => r.id === 'new-a' ? { ...r, reviewState: 'confirmed', version: 2 } : r);
          return { outcome: 'ok', data: { mappingId: 'new-a' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
        }
        rows = rows.filter(r => r.id !== 'new-b');
        suggestionRows = [];
        return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
      }
      return undefined;
    };

    fireEvent.click(within(card).getByRole('button', { name: '같은 개념으로 확정' }));

    await waitFor(() => expect(writes.map(w => w.action)).toEqual([
      'logKnowledge.conceptPropose',
      'logKnowledge.conceptConfirm',
      'logKnowledge.conceptConfirm',
    ]), slow);
    await waitFor(() => expect(proposedReads()).toBeGreaterThan(beforeReads), slow);
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /같은 개념으로 확정|거절/ })).toBeNull();
    // The first row's saved confirmation is shown after the re-read in review history.
    const history = screen.getByRole('region', { name: '확정·거절 이력' });
    expect(await within(history).findByRole('article', { name: '검토 new-a' }, slow)).toBeTruthy();
  });

  it('handles sibling not_found in EventConceptProposer without falling back to retry', async () => {
    rows = [];
    mount('&tab=spec&event=ROBOT%2FMOVE');
    const drawer = await screen.findByRole('complementary', {}, slow);
    fireEvent.click(within(drawer).getByRole('button', { name: '개념 제안' }));
    fireEvent.change(within(drawer).getByLabelText(/새 개념 이름/), { target: { value: '새 개념' } });
    nextAction = () => ({ outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);

    fireEvent.click(within(drawer).getByRole('button', { name: '제안 추가' }));

    expect(await within(drawer).findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    expect(within(drawer).queryByText(specMessages.proposalWriteFailed.ko)).toBeNull();
  });

  it('handles sibling not_found in ChangeDrawer without falling back to unknown', async () => {
    const sw: SoftwareRow = { id: '00000004-0000-4000-8000-000000000001', modelId, code: '1.0', versionLabel: '1.0', name: 'v1', active: true, releaseOrder: 1, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', version: '1' };
    mount('', <ChangeDrawer modelId={modelId} software={[sw]} mode="add" selectedSoftware={null} onClose={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText(/대상 \(JSON\)/), { target: { value: '{"module":"ROBOT","event":"MOVE"}' } });
    fireEvent.change(screen.getByLabelText(/메모/), { target: { value: '메모' } });
    nextAction = () => ({ outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);

    fireEvent.click(screen.getByRole('button', { name: '추가' }));

    expect(await screen.findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.conceptResultUnknown.ko)).toBeNull();
  });
});
