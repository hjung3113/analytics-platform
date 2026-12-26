// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { KernelFormSurfaceHost } from '@ap/components';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { FORM_SURFACE_MESSAGES } from '@ap/ui';
import type { ConceptMappingRow, ModelSpecData } from '../../../endpoints';
import SpecScreen from '../SpecScreen';
import { knowledgeRegistry, mountWith } from '../../test-support';

function LeavePresenter() {
  const request = useLeaveRequest();
  if (!request) return null;
  return (
    <div role="alertdialog" aria-label={FORM_SURFACE_MESSAGES.title.ko}>
      <button type="button" onClick={request.cancel}>{FORM_SURFACE_MESSAGES.keep.ko}</button>
      <button type="button" onClick={request.confirm}>{FORM_SURFACE_MESSAGES.discard.ko}</button>
    </div>
  );
}

function TestHost({ children }: { children: React.ReactNode }) {
  return <KernelFormSurfaceHost>{children}<LeavePresenter /></KernelFormSurfaceHost>;
}

const modelId = '00000003-0000-4000-8000-000000000008';
const otherModelId = '00000003-0000-4000-8000-000000000009';
const revId = '00000007-0000-4000-8000-000000000001';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], {
  description: { ko: '로그 개발', en: 'Log development' },
  homeMenuId: 'log-knowledge-models',
});
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'unsent-test' }) as ApiResponse<never>;
const spec: ModelSpecData = {
  revision: {
    id: revId, modelId, revisionNo: 1, state: 'published', schemaVersion: 1,
    sourceDocRef: { docLabel: 'Spec', docVersion: '1' },
    contentSha256: 'a'.repeat(64), publishedAt: '2026-11-01T00:00:00Z', publishedBy: 'admin',
  },
  modules: [{ id: 'm1', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }],
  events: [{ id: 'e1', moduleId: 'm1', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: 'on move', detailDocRef: null }],
  relations: [],
};
const makeRow = (id: string, patch: Partial<ConceptMappingRow> = {}): ConceptMappingRow => ({
  id, conceptId: `c-${id}`, conceptLabel: `개념 ${id}`, kind: 'event', modelId, modelName: 'A-100',
  targetKind: 'event', targetKey: 'ROBOT/MOVE', targetName: 'Move', targetState: 'present',
  relationKind: 'equivalent', reviewState: 'proposed', origin: 'similarity',
  similarityScore: 0.9, similarityBasis: { name_trgm: 0.9 }, rejectReason: null,
  proposedBy: 'admin', proposedAt: '2026-11-01T00:00:00Z', reviewedBy: null, reviewedAt: null, version: 1, ...patch,
});

let restoreGeometry: () => void;
let navigateTo: (url: string) => boolean = () => false;
let changeScope: (scope: string) => void = () => {};

function Probe() {
  const platform = usePlatform();
  navigateTo = url => platform.navigate(url);
  changeScope = scope => platform.setGlobal({ scopeId: scope });
  return null;
}

function dispatchBeforeUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  restoreGeometry = stubCompactTableGeometry();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  restoreGeometry();
  vi.restoreAllMocks();
});

describe('ConceptReview unsent rejection reason (#4801)', () => {
  function mountConcept({
    count = 1,
    historyCount = 0,
    eventFilter,
    rejectOutcome = 'ok',
  }: { count?: number; historyCount?: number; eventFilter?: string; rejectOutcome?: 'ok' | 'error' | 'not_found' } = {}) {
    let rows = Array.from({ length: count }, (_, i) => makeRow(`r${i + 1}`));
    const historyRows = Array.from({ length: historyCount }, (_, i) =>
      makeRow(`h${i + 1}`, { reviewState: 'confirmed' }),
    );
    const partners = [...rows, ...historyRows].map(r => makeRow(`p-${r.id}`, { conceptId: r.conceptId, modelId: otherModelId, modelName: 'B-10' }));
    const eventQuery = eventFilter ? `&event=${encodeURIComponent(eventFilter)}` : '';
    window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&scopeId=MEM&tab=concept${eventQuery}`);
    const session = testSession(['platform:view', 'knowledge:spec-publish']);
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async req => {
        if (req.endpoint === 'logKnowledge.modelSpec') return ok(spec);
        if (req.endpoint === 'logKnowledge.softwareVersions') return ok({ rows: [], total: 0 });
        if (req.endpoint === 'logKnowledge.specChanges') return ok({ rows: [], total: 0 });
        if (req.endpoint === 'logKnowledge.modelSpecRevisions') return ok({ rows: [], total: 0 });
        if (req.endpoint === 'logKnowledge.conceptSuggestions') return ok({ rows: [], total: 0 });
        if (req.endpoint === 'logKnowledge.conceptMappings') {
          const params = req.params as { conceptId?: string; reviewState?: string };
          if (params.conceptId) {
            const match = [...rows, ...historyRows, ...partners].filter(r => r.conceptId === params.conceptId);
            return ok({ rows: match, total: match.length });
          }
          if (params.reviewState === 'proposed') return ok({ rows, total: rows.length });
          if (params.reviewState === 'confirmed') return ok({ rows: historyRows, total: historyRows.length });
          return ok({ rows: [], total: 0 });
        }
        return ok(null);
      },
      menuAction: async (req: MenuAction) => {
        if (req.action === 'logKnowledge.conceptReject') {
          const input = req.input as { mappingId: string };
          if (rejectOutcome === 'ok') {
            rows = rows.filter(r => r.id !== input.mappingId);
            return { outcome: 'ok', data: {}, version: '2', fieldErrors: [] } as unknown as ActionResponse<never>;
          }
          if (rejectOutcome === 'not_found') {
            rows = rows.filter(r => r.id !== input.mappingId);
            return { outcome: 'not_found', fieldErrors: [] } as unknown as ActionResponse<never>;
          }
          return { outcome: 'error', fieldErrors: [] } as unknown as ActionResponse<never>;
        }
        return { outcome: 'ok', data: {}, fieldErrors: [] } as unknown as ActionResponse<never>;
      },
    });
    return mountWith({
      registry,
      adapter,
      ui: <TestHost><SpecScreen params={{ modelId }} /><Probe /></TestHost>,
      slot: true,
    });
  }

  async function openAndType(text = '서로 다른 동작') {
    const card = within(await screen.findByRole('article', { name: '검토 r1' }));
    fireEvent.click(card.getByRole('button', { name: '거절' }));
    const field = card.getByLabelText(/거절 사유/) as HTMLTextAreaElement;
    if (text) fireEvent.change(field, { target: { value: text } });
    return { card, field };
  }

  it('asks before cancelling or pressing Escape with typed text, keeps on 계속 작성, discards once on 버리기', async () => {
    mountConcept();
    const { card, field } = await openAndType();

    fireEvent.click(card.getByRole('button', { name: '취소' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '계속 작성' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(field.value).toBe('서로 다른 동작');

    fireEvent.keyDown(field, { key: 'Escape' });
    const dialog2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(card.queryByLabelText(/거절 사유/)).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(card.getByRole('button', { name: '거절' })));
  });

  it('does not ask when nothing or only whitespace was typed', async () => {
    mountConcept();
    const { card } = await openAndType('   ');
    expect(dispatchBeforeUnload()).toBe(false);
    fireEvent.click(card.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(card.queryByLabelText(/거절 사유/)).toBeNull();
  });

  it('asks before paging away with typed text', async () => {
    mountConcept({ count: 12 });
    const { field } = await openAndType();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '계속 작성' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(field.value).toBe('서로 다른 동작');

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const dialog2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 r1' })).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('drops discarded drafts when clearing the event filter', async () => {
    mountConcept({ count: 1, eventFilter: 'ROBOT/MOVE' });
    const { card } = await openAndType();

    fireEvent.click(screen.getByRole('button', { name: '필터 해제' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '버리기' }));

    await waitFor(() => expect(card.queryByLabelText(/거절 사유/)).toBeNull());
    expect(dispatchBeforeUnload()).toBe(false);
  });

  it('asks before turning the history pager when text is typed and drops drafts on 버리기', async () => {
    mountConcept({ count: 1, historyCount: 12 });
    const { card, field } = await openAndType();

    const historySection = screen.getByRole('region', { name: '확정·거절 이력' });
    fireEvent.click(within(historySection).getByRole('button', { name: '다음' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '계속 작성' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(field.value).toBe('서로 다른 동작');

    fireEvent.click(within(historySection).getByRole('button', { name: '다음' }));
    const dialog2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(card.queryByLabelText(/거절 사유/)).toBeNull());
    expect(dispatchBeforeUnload()).toBe(false);
  });

  it('asks on another tab, another menu and reload, but not on Scope change', async () => {
    mountConcept();
    await openAndType();

    expect(dispatchBeforeUnload()).toBe(true);

    const before = window.location.href;
    let moved = true;
    act(() => { moved = navigateTo('/logDev/log-knowledge-models'); });
    expect(moved).toBe(false);
    expect(window.location.href).toBe(before);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '계속 작성' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // Scope change (ADR-0115) is never held.
    act(() => { changeScope('FAB2'); });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // Switching tab asks, and confirming proceeds once.
    const specTab = screen.getByRole('tab', { name: '명세' });
    fireEvent.mouseDown(specTab);
    fireEvent.click(specTab);
    const tabDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(tabDialog).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(window.location.search).toContain('tab=spec'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not ask after a successful reject', async () => {
    mountConcept({ rejectOutcome: 'ok' });
    const { card } = await openAndType();
    fireEvent.click(card.getByRole('button', { name: '거절하기' }));
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 r1' })).toBeNull());
    expect(dispatchBeforeUnload()).toBe(false);
    let moved = false;
    act(() => { moved = navigateTo('/logDev/log-knowledge-models'); });
    expect(moved).toBe(true);
  });

  it('keeps text on passing failure and withdraws on 404 refusal without asking afterwards', async () => {
    mountConcept({ rejectOutcome: 'error' });
    const { card, field } = await openAndType();
    fireEvent.click(card.getByRole('button', { name: '거절하기' }));
    await waitFor(() => expect(field.value).toBe('서로 다른 동작'));
    expect(dispatchBeforeUnload()).toBe(true);

    cleanup();
    mountConcept({ rejectOutcome: 'not_found' });
    const second = await openAndType('사라진 제안');
    fireEvent.click(second.card.getByRole('button', { name: '거절하기' }));
    await waitFor(() => expect(screen.queryByRole('article', { name: '검토 r1' })).toBeNull());
    expect(dispatchBeforeUnload()).toBe(false);
  });
});

describe('DraftDrawer unsent rejection reason (#4801)', () => {
  function mountDraft({ rejectOutcome = 'ok' }: { rejectOutcome?: 'ok' | 'error' | 'not_found' } = {}) {
    window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&scopeId=MEM&drawer=draft&revision=${revId}`);
    const session = testSession(['platform:view', 'knowledge:spec-publish']);
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async req => {
        if (req.endpoint === 'logKnowledge.modelSpec') return ok(spec);
        if (req.endpoint === 'logKnowledge.softwareVersions') return ok({ rows: [], total: 0 });
        if (req.endpoint === 'logKnowledge.specChanges') return ok({ rows: [], total: 0 });
        if (req.endpoint === 'logKnowledge.modelSpecRevisions') return ok({ rows: [{ id: revId, revisionNo: 2, state: 'draft', version: 1 }], total: 1 });
        if (req.endpoint === 'logKnowledge.specDraft') return ok({ ...spec, revision: { ...spec.revision, state: 'draft', version: 1 } });
        return ok(null);
      },
      menuAction: async (req: MenuAction) => {
        if (req.action === 'logKnowledge.specReject') {
          if (rejectOutcome === 'ok') return { outcome: 'ok', data: { revisionId: revId }, fieldErrors: [] } as unknown as ActionResponse<never>;
          return { outcome: rejectOutcome, fieldErrors: [] } as unknown as ActionResponse<never>;
        }
        return { outcome: 'ok', data: {}, fieldErrors: [] } as unknown as ActionResponse<never>;
      },
    });
    return mountWith({
      registry,
      adapter,
      ui: <TestHost><SpecScreen params={{ modelId }} /><Probe /></TestHost>,
      slot: true,
    });
  }

  async function typeRejectReason(text: string) {
    await screen.findByLabelText('명세 TSV');
    // The field shows before the draft is read into the editor; until then the button is disabled and a click does nothing.
    await waitFor(() => expect((screen.getByRole('button', { name: '반려' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '반려' }));
    const dialog = await screen.findByRole('dialog', { name: '초안 반려' });
    fireEvent.change(within(dialog).getByLabelText('반려 사유'), { target: { value: text } });
    return dialog;
  }

  it('keeps reason when closing the small reject dialog, then asks when closing DraftEditor or leaving', async () => {
    mountDraft();
    const dialog = await typeRejectReason('명세 수정 필요');
    // Closing the small reject dialog keeps the text without asking.
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '초안 반려' })).toBeNull());
    // Publish button stays enabled because the draft content itself has no unsaved edits.
    expect((screen.getByRole('button', { name: '발행' }) as HTMLButtonElement).disabled).toBe(false);

    // Reload and other-menu navigation ask.
    expect(dispatchBeforeUnload()).toBe(true);
    let moved = true;
    act(() => { moved = navigateTo('/logDev/log-knowledge-models'); });
    expect(moved).toBe(false);
    const leaveDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '계속 작성' }));

    // Closing DraftEditor asks.
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    const discardDialog = await screen.findByRole('dialog', { name: '저장하지 않은 입력을 버릴까요?' });
    fireEvent.click(within(discardDialog).getByRole('button', { name: '계속 편집' }));
    expect(screen.queryByRole('dialog', { name: '저장하지 않은 입력을 버릴까요?' })).toBeNull();

    // Confirming discard closes once.
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    const discardDialog2 = await screen.findByRole('dialog', { name: '저장하지 않은 입력을 버릴까요?' });
    fireEvent.click(within(discardDialog2).getByRole('button', { name: '버리고 닫기' }));
    await waitFor(() => expect(window.location.search).not.toContain('drawer=draft'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not ask when reject reason is empty or whitespace-only', async () => {
    mountDraft();
    const dialog = await typeRejectReason('   ');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(dispatchBeforeUnload()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('dialog', { name: '저장하지 않은 입력을 버릴까요?' })).toBeNull();
    await waitFor(() => expect(window.location.search).not.toContain('drawer=draft'));
  });

  it('does not ask after a successful reject', async () => {
    mountDraft({ rejectOutcome: 'ok' });
    const dialog = await typeRejectReason('반려 승인');
    fireEvent.click(within(dialog).getByRole('button', { name: '반려 확인' }));
    await waitFor(() => expect(window.location.search).not.toContain('drawer=draft'));
    expect(dispatchBeforeUnload()).toBe(false);
  });

  it('withdraws reject reason on 404 refusal and keeps it on passing error', async () => {
    mountDraft({ rejectOutcome: 'not_found' });
    const dialog = await typeRejectReason('이미 없는 초안');
    fireEvent.click(within(dialog).getByRole('button', { name: '반려 확인' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '초안 반려' })).toBeNull());
    expect(dispatchBeforeUnload()).toBe(false);

    cleanup();
    mountDraft({ rejectOutcome: 'error' });
    const dialog2 = await typeRejectReason('일시 오류');
    fireEvent.click(within(dialog2).getByRole('button', { name: '반려 확인' }));
    await waitFor(() => expect((within(dialog2).getByLabelText('반려 사유') as HTMLTextAreaElement).value).toBe('일시 오류'));
    expect(dispatchBeforeUnload()).toBe(true);
  });
});
