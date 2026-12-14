// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import type { ConceptMappingRow, ConceptSuggestion, ModelSpecData } from '../../../endpoints';
import { specMessages } from '../../../messages';
import SpecScreen from '../SpecScreen';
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
  events: [
    { id: 'e', moduleId: 'm', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: '이동 요청 시', detailDocRef: null },
    { id: 'e2', moduleId: 'm', eventKey: 'STOP', name: 'Stop', fields: [], triggerRule: '정지 요청 시', detailDocRef: null },
  ],
  relations: [],
};
const row = (id: string, patch: Partial<ConceptMappingRow> = {}): ConceptMappingRow => ({
  id, conceptId: 'c1', conceptLabel: '로봇 이동', kind: 'event', modelId, modelName: 'A-100', targetKind: 'event',
  targetKey: 'ROBOT/MOVE', targetName: 'Move', targetState: 'present', relationKind: 'equivalent', reviewState: 'proposed',
  origin: 'similarity', similarityScore: 0.9, similarityBasis: { name_trgm: 0.9 }, rejectReason: null,
  proposedBy: 'admin', proposedAt: '2026-11-01T00:00:00Z', reviewedBy: null, reviewedAt: null, version: 1, ...patch,
});
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;

let rows: ConceptMappingRow[] = [];
let suggestionRows: ConceptSuggestion[] = [];
let writes: MenuAction[] = [];
let nextAction: ((req: MenuAction) => ActionResponse<never> | undefined) | null = null;
let overrideMappingsRead: ((params: { modelId?: string; conceptId?: string; reviewState?: string; kind?: string; page?: number; pageSize?: number }) => Promise<ApiResponse<never>> | ApiResponse<never> | undefined) | null = null;
let holdProposedReload = false;
let releaseProposedReload: (() => void) | null = null;
let failProposedReload = false;
let restore: () => void;

const slow = { timeout: 2500 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  rows = [
    row('a'),
    row('b', { modelId: other, modelName: 'B-10' }),
    row('z', { conceptId: 'd', conceptLabel: '다른 제안', targetKey: 'ROBOT/STOP', targetName: 'Stop' }),
  ];
  suggestionRows = [];
  writes = [];
  nextAction = null;
  overrideMappingsRead = null;
  holdProposedReload = false;
  releaseProposedReload = null;
  failProposedReload = false;
  restore = stubCompactTableGeometry();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  restore();
  vi.restoreAllMocks();
});

function mount(search = '&tab=concept') {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&scopeId=MEM${search}`);
  const session = testSession(['platform:view', 'knowledge:spec-publish', 'knowledge:item-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      if (req.endpoint === 'logKnowledge.modelSpec') return ok(spec);
      if (req.endpoint === 'logKnowledge.conceptSuggestions') return ok({ rows: suggestionRows, total: suggestionRows.length });
      if (req.endpoint === 'logKnowledge.conceptMappings') {
        const p = req.params as { modelId?: string; conceptId?: string; reviewState?: string; kind?: string; page?: number; pageSize?: number };
        const custom = await overrideMappingsRead?.(p);
        if (custom) return custom;
        if (holdProposedReload && p.modelId === modelId && p.reviewState === 'proposed' && p.pageSize === 20) {
          await new Promise<void>(resolve => { releaseProposedReload = resolve; });
        }
        if (failProposedReload && p.modelId === modelId && p.reviewState === 'proposed' && p.pageSize === 20) {
          return { ...ok(null), outcome: 'error', recovery: { retryable: true } } as ApiResponse<never>;
        }
        const filtered = rows.filter(r =>
          (!p.modelId || r.modelId === p.modelId)
          && (!p.conceptId || r.conceptId === p.conceptId)
          && (!p.reviewState || r.reviewState === p.reviewState)
          && (!p.kind || r.kind === p.kind));
        const page = p.page ?? 0;
        const size = p.pageSize ?? 200;
        return ok({ rows: filtered.slice(page * size, (page + 1) * size), total: filtered.length });
      }
      return ok({ rows: [], total: 0 });
    },
    menuAction: async req => {
      writes.push(req);
      const custom = nextAction?.(req);
      if (custom) return custom;
      const input = req.input as { mappingId?: string; reason?: string };
      if (req.action === 'logKnowledge.conceptConfirm' || req.action === 'logKnowledge.conceptReject') {
        rows = rows.map(r => r.id === input.mappingId
          ? { ...r, reviewState: req.action.endsWith('Reject') ? 'rejected' : 'confirmed', rejectReason: input.reason ?? null, version: r.version + 1 }
          : r);
      }
      return { outcome: 'ok', data: {}, version: '2', fieldErrors: [] } as unknown as ActionResponse<never>;
    },
  });
  return mountWith({ registry, adapter, ui: <SpecScreen params={{ modelId }} />, slot: true });
}

describe('C2 · Computed review dual identity, unmount survival, and complete-pair check', () => {
  it('survives suggestion unmount after propose, confirms candidate first, refuses source, and leaves neither representation actionable while re-read is held', async () => {
    // Existing proposed source mapping (no partner yet) + computed suggestion for the same source & candidate.
    rows = [row('src-1', { conceptId: 'c1' })];
    suggestionRows = [{
      kind: 'event',
      source: { modelId, targetKey: 'ROBOT/MOVE', name: 'Move' },
      candidate: { modelId: other, modelName: 'B-10', targetKey: 'ROBOT/MOVE', name: 'Move' },
      score: 0.9,
      basis: { name_trgm: 1 },
      proposal: true,
    }];
    mount();

    const storedCard = await screen.findByRole('article', { name: '검토 src-1' }, slow);
    const suggestionCard = await screen.findByRole('article', { name: /검토 ROBOT\/MOVE · B-10/ }, slow);

    nextAction = req => {
      if (req.action === 'logKnowledge.conceptPropose') {
        // Candidate is newer, so membership read orders cand-1 BEFORE src-1.
        rows = [row('cand-1', { conceptId: 'c1', modelId: other, modelName: 'B-10', proposedAt: '2026-11-02T00:00:00Z' }), ...rows];
        return { outcome: 'ok', data: { conceptId: 'c1', mappingId: 'cand-1' }, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
      }
      if (req.action === 'logKnowledge.conceptConfirm') {
        const { mappingId } = req.input as { mappingId: string };
        if (mappingId === 'cand-1') {
          rows = rows.map(r => r.id === 'cand-1' ? { ...r, reviewState: 'confirmed', version: 2 } : r);
          return { outcome: 'ok', data: { mappingId: 'cand-1' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
        }
        // Source mapping becomes hidden/missing right as its confirm runs; hold the subsequent proposed re-read.
        rows = rows.filter(r => r.id !== 'src-1');
        holdProposedReload = true;
        return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
      }
      return undefined;
    };

    fireEvent.click(within(suggestionCard).getByRole('button', { name: '같은 개념으로 확정' }));

    // In-progress decision must survive the suggestion card unmounting after propose/invalidation.
    await waitFor(() => expect(writes.map(w => w.action)).toEqual([
      'logKnowledge.conceptPropose',
      'logKnowledge.conceptConfirm',
      'logKnowledge.conceptConfirm',
    ]), slow);
    expect(writes.slice(1).map(w => (w.input as { mappingId: string }).mappingId)).toEqual(['cand-1', 'src-1']);

    // While proposed re-read is held, NEITHER representation of the refused source has Confirm/Reject actions.
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    expect(within(storedCard).queryByRole('button', { name: /확정|거절/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /확정|거절/ })).toBeNull();

    // Release re-read: stale card disappears, notice stays in reviewResult.
    holdProposedReload = false;
    releaseProposedReload?.();
    await waitFor(() => expect(screen.queryByText('로봇 이동')).toBeNull(), slow);
    expect(screen.getByText(specMessages.reviewTargetNotFound.ko)).toBeTruthy();
  });

  it('does not claim pair completion when the post-propose membership read omits a saved or reused mapping ID', async () => {
    rows = [row('src-1', { conceptId: 'c1' })];
    suggestionRows = [{
      kind: 'event',
      source: { modelId, targetKey: 'ROBOT/MOVE', name: 'Move' },
      candidate: { modelId: other, modelName: 'B-10', targetKey: 'ROBOT/MOVE', name: 'Move' },
      score: 0.9,
      basis: { name_trgm: 1 },
      proposal: true,
    }];
    mount();
    const suggestionCard = await screen.findByRole('article', { name: /검토 ROBOT\/MOVE · B-10/ }, slow);

    let proposedDone = false;
    overrideMappingsRead = p => {
      if (proposedDone && p.conceptId === 'c1') {
        // Only cand-1 returned; reused src-1 is missing from the membership read.
        return ok({ rows: [row('cand-1', { conceptId: 'c1', modelId: other, modelName: 'B-10' })], total: 1 });
      }
      return undefined;
    };
    nextAction = req => {
      if (req.action === 'logKnowledge.conceptPropose') {
        proposedDone = true;
        return { outcome: 'ok', data: { conceptId: 'c1', mappingId: 'cand-1' }, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
      }
      return undefined;
    };

    fireEvent.click(within(suggestionCard).getByRole('button', { name: '같은 개념으로 확정' }));

    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.proposalConfirmed.ko)).toBeNull();
    expect(writes.map(w => w.action)).toEqual(['logKnowledge.conceptPropose']);
  });
});

describe('C3 · Scoped refusal state, restoration, conflict history, view changes, and focus', () => {
  it('restores a refused mapping ID as usable when a newer authoritative answer returns it', async () => {
    mount();
    const card = await screen.findByRole('article', { name: '검토 a' }, slow);
    holdProposedReload = true;
    nextAction = req => {
      if (req.action === 'logKnowledge.conceptConfirm') {
        // First confirm fails with not_found, but row 'a' is still returned in the next authoritative read (grant restored).
        nextAction = null;
        return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
      }
      return undefined;
    };

    fireEvent.click(within(card).getByRole('button', { name: '같은 개념으로 확정' }));
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: '같은 개념으로 확정' })).toBeNull();

    // Release authoritative re-read containing row 'a' again.
    holdProposedReload = false;
    releaseProposedReload?.();

    const restored = await screen.findByRole('article', { name: '검토 a' }, slow);
    const confirmBtn = await within(restored).findByRole('button', { name: '같은 개념으로 확정' }, slow);
    expect(screen.queryByText(specMessages.reviewTargetNotFound.ko)).toBeNull();
    // Restored card is actually usable again.
    fireEvent.click(confirmBtn);
    expect(await screen.findByText(specMessages.proposalConfirmed.ko, {}, slow)).toBeTruthy();
  });

  it('keeps origin/main conflict already_decided behavior: shows message, reloads, and renders the decided row in history without suppression', async () => {
    mount();
    const card = await screen.findByRole('article', { name: '검토 a' }, slow);
    nextAction = () => ({ outcome: 'conflict', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);

    fireEvent.click(within(card).getByRole('button', { name: '같은 개념으로 확정' }));
    const reloadBtn = await within(card).findByRole('button', { name: '최신 불러오기' }, slow);

    // Someone else confirmed row 'a' in the meantime; hold the reload to prove already_decided never suppresses the card.
    rows = rows.map(r => r.id === 'a' ? { ...r, reviewState: 'confirmed', version: 2 } : r);
    holdProposedReload = true;
    fireEvent.click(reloadBtn);

    expect(await screen.findByText(specMessages.proposalAlreadyReviewedOrGone.ko, {}, slow)).toBeTruthy();
    expect(within(card).getByText('확정됨')).toBeTruthy();
    expect(within(card).getByText('로봇 이동')).toBeTruthy();

    holdProposedReload = false;
    releaseProposedReload?.();
    const history = await screen.findByRole('region', { name: '확정·거절 이력' }, slow);
    const historyCard = await within(history).findByRole('article', { name: '검토 a' }, slow);
    expect(within(historyCard).getByText('확정됨')).toBeTruthy();
    expect(within(historyCard).getByText('로봇 이동')).toBeTruthy();
  });

  it('clears the refusal notice on filter clear, on page change, and on a later successful review', async () => {
    // 1) Filter clear clears refusal notice.
    mount('&tab=concept&event=ROBOT%2FMOVE');
    const filteredCard = await screen.findByRole('article', { name: '검토 a' }, slow);
    nextAction = () => {
      rows = rows.filter(r => r.id !== 'a');
      return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
    };
    fireEvent.click(within(filteredCard).getByRole('button', { name: '같은 개념으로 확정' }));
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 a' })).toBeNull(), slow);

    fireEvent.click(screen.getAllByRole('button', { name: '필터 해제' })[0]!);
    await waitFor(() => expect(screen.queryByText(specMessages.reviewTargetNotFound.ko)).toBeNull(), slow);
    cleanup();

    // 2) Page change clears refusal notice and returning does not bring it back.
    rows = Array.from({ length: 12 }, (_, i) => row(`p${i}`, { conceptId: `c${i}`, conceptLabel: `제안 ${i}` }));
    mount('&tab=concept');
    const firstPageCard = await screen.findByRole('article', { name: '검토 p0' }, slow);
    nextAction = () => {
      rows = rows.filter(r => r.id !== 'p0');
      return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
    };
    fireEvent.click(within(firstPageCard).getByRole('button', { name: '같은 개념으로 확정' }));
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 p0' })).toBeNull(), slow);

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(screen.queryByText(specMessages.reviewTargetNotFound.ko)).toBeNull(), slow);
    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    await screen.findByRole('article', { name: '검토 p1' }, slow);
    expect(screen.queryByText(specMessages.reviewTargetNotFound.ko)).toBeNull();
    cleanup();

    // 3) Later successful review clears the refusal notice.
    rows = [row('a'), row('z', { conceptId: 'd', conceptLabel: '다른 제안', targetKey: 'ROBOT/STOP', targetName: 'Stop' })];
    mount('&tab=concept');
    const cardA = await screen.findByRole('article', { name: '검토 a' }, slow);
    nextAction = req => {
      const { mappingId } = req.input as { mappingId?: string };
      if (mappingId === 'a') {
        rows = rows.filter(r => r.id !== 'a');
        return { outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
      }
      return undefined;
    };
    fireEvent.click(within(cardA).getByRole('button', { name: '같은 개념으로 확정' }));
    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 a' })).toBeNull(), slow);

    const cardZ = await screen.findByRole('article', { name: '검토 z' }, slow);
    fireEvent.click(within(cardZ).getByRole('button', { name: '같은 개념으로 확정' }));
    expect(await screen.findByText(specMessages.proposalConfirmed.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.reviewTargetNotFound.ko)).toBeNull();
  });

  it('moves lost focus immediately on not_found even when re-read fails, and strips stale card labels from suppressed article', async () => {
    mount();
    const cardA = await screen.findByRole('article', { name: '검토 a' }, slow);
    const cardZ = await screen.findByRole('article', { name: '검토 z' }, slow);
    const confirmA = within(cardA).getByRole('button', { name: '같은 개념으로 확정' });
    confirmA.focus();
    expect(document.activeElement).toBe(confirmA);

    failProposedReload = true;
    nextAction = () => ({ outcome: 'not_found', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>);

    fireEvent.click(confirmA);

    expect(await screen.findByText(specMessages.reviewTargetNotFound.ko, {}, slow)).toBeTruthy();
    // Focus moves to the nearest remaining card heading immediately even though the re-read failed.
    await waitFor(() => expect(document.activeElement).toBe(within(cardZ).getByRole('heading', { name: '다른 제안' })), slow);
    // Suppressed article does not keep the old card's label or id.
    expect(cardA.getAttribute('aria-label')).toBe(specMessages.review.ko);
    expect(cardA.getAttribute('aria-description')).toBeNull();

    // When the last remaining card is also refused with failed re-read, focus moves to the section heading.
    const confirmZ = within(cardZ).getByRole('button', { name: '같은 개념으로 확정' });
    confirmZ.focus();
    fireEvent.click(confirmZ);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: specMessages.conceptReview.ko })), slow);
  });
});
