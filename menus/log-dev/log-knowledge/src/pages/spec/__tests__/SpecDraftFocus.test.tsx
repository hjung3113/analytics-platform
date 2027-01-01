// @vitest-environment jsdom
// #4523 C1: a late publish or reject must not steal focus from a surviving control the user moved to,
// while leaving focus in the departing editor or confirmation (or synchronous cancel) hands focus to the page heading.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { ModelSpecData, SpecDraftData } from '../../../endpoints';
import SpecScreen from '../SpecScreen';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008';
const sw = '00000004-0000-4000-8000-00000000000e';
const rev = '00000007-0000-4000-8000-000000000001';
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'focus-test' }) as ApiResponse<never>;
const spec: ModelSpecData = {
  revision: { id: rev, modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: 'a'.repeat(64), publishedAt: '2026-11-01T00:00:00Z', publishedBy: 'admin' },
  modules: [{ id: 'm1', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }],
  events: [{ id: 'e1', moduleId: 'm1', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: 'on move', detailDocRef: null }],
  relations: [],
};
const draftData: SpecDraftData = {
  revision: { id: rev, modelId, revisionNo: 2, state: 'draft', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '2' }, version: 1, createdAt: '2026-11-02T00:00:00Z', createdBy: 'admin' },
  modules: spec.modules,
  events: spec.events,
  relations: [],
};
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-knowledge-models' });

let restoreGeometry: () => void;
beforeEach(() => { restoreGeometry = stubCompactTableGeometry(); HTMLElement.prototype.scrollIntoView = () => {}; });
afterEach(() => { cleanup(); restoreGeometry(); });

function mountSpec() {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&drawer=draft&revision=${rev}`);
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  let resolveAction: ((res: ActionResponse<never>) => void) | null = null;
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      if (req.endpoint === 'logKnowledge.modelSpec') return ok(spec);
      if (req.endpoint === 'logKnowledge.softwareVersions') return ok({ rows: [{ id: sw, versionLabel: 'v1.0', releaseOrder: 1 }], total: 1 });
      if (req.endpoint === 'logKnowledge.specChanges') return ok({ rows: [], total: 0 });
      if (req.endpoint === 'logKnowledge.modelSpecRevisions') return ok({ rows: [{ id: rev, revisionNo: 2, state: 'draft', version: 1, eventCount: 1, publishedAt: null, publishedBy: null, contentSha256: null }], total: 1 });
      if (req.endpoint === 'logKnowledge.specDraft') return ok(draftData);
      return ok(null);
    },
    menuAction: (req: MenuAction) => new Promise<ActionResponse<never>>(resolve => {
      resolveAction = resolve;
      void req;
    }),
  });
  mountWith({
    registry,
    adapter,
    slot: true,
    ui: <><button type="button">살아남는 바깥 버튼</button><SpecScreen params={{ modelId }} /></>,
  });
  const finishAction = (data: unknown) => act(async () => {
    resolveAction?.({ outcome: 'ok', data, version: null, fieldErrors: [], replayed: false, correlationId: 'focus-test' } as unknown as ActionResponse<never>);
  });
  return { finishAction };
}

describe('SpecScreen draft close focus ownership (#4523 C1)', () => {
  it('keeps focus on a surviving control when a slow publish succeeds after dismissing confirmation', async () => {
    const { finishAction } = mountSpec();
    const publishButton = await screen.findByRole('button', { name: '발행' });
    await waitFor(() => expect((publishButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(publishButton);

    const confirmDialog = await screen.findByRole('dialog', { name: '명세 발행 확인' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '확인하고 발행' }));
    // Dismiss the confirmation while publish is still pending, then move focus to a surviving control.
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '명세 발행 확인' })).toBeNull());

    const surviving = screen.getByRole('button', { name: '살아남는 바깥 버튼' });
    surviving.focus();
    expect(document.activeElement).toBe(surviving);

    await finishAction({ revisionId: rev, revisionNo: 2, contentSha256: 'b'.repeat(64) });
    await waitFor(() => expect(screen.queryByRole('region', { name: '명세 초안 편집' })).toBeNull());
    expect(document.activeElement).toBe(surviving);
  });

  it('hands focus to the page heading when a slow publish succeeds while focus remains in the editor', async () => {
    const { finishAction } = mountSpec();
    const publishButton = await screen.findByRole('button', { name: '발행' });
    await waitFor(() => expect((publishButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(publishButton);

    const confirmDialog = await screen.findByRole('dialog', { name: '명세 발행 확인' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '확인하고 발행' }));
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '명세 발행 확인' })).toBeNull());

    // Keep focus inside the departing editor (the editor heading stays focusable while publish is pending).
    const editorHeading = within(screen.getByRole('region', { name: '명세 초안 편집' })).getByRole('heading', { name: '명세 초안 편집' });
    editorHeading.focus();
    expect(document.activeElement).toBe(editorHeading);

    await finishAction({ revisionId: rev, revisionNo: 2, contentSha256: 'b'.repeat(64) });
    await waitFor(() => expect(screen.queryByRole('region', { name: '명세 초안 편집' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
  });

  it('keeps focus on a surviving control when a slow reject succeeds after dismissing confirmation', async () => {
    const { finishAction } = mountSpec();
    const rejectButton = await screen.findByRole('button', { name: '반려' });
    await waitFor(() => expect((rejectButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(rejectButton);

    const rejectDialog = await screen.findByRole('dialog', { name: '초안 반려' });
    fireEvent.change(within(rejectDialog).getByLabelText('반려 사유'), { target: { value: 'superseded' } });
    fireEvent.click(within(rejectDialog).getByRole('button', { name: '반려 확인' }));
    fireEvent.click(within(rejectDialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '초안 반려' })).toBeNull());

    const surviving = screen.getByRole('button', { name: '살아남는 바깥 버튼' });
    surviving.focus();
    expect(document.activeElement).toBe(surviving);

    await finishAction({ revisionId: rev });
    await waitFor(() => expect(screen.queryByRole('region', { name: '명세 초안 편집' })).toBeNull());
    expect(document.activeElement).toBe(surviving);
  });

  it('hands focus to the page heading on synchronous cancel', async () => {
    mountSpec();
    const editor = await screen.findByRole('region', { name: '명세 초안 편집' });
    const cancelInsideEditor = within(editor).getByRole('button', { name: '취소' });
    await waitFor(() => expect((cancelInsideEditor as HTMLButtonElement).disabled).toBe(false));
    cancelInsideEditor.focus();
    fireEvent.click(cancelInsideEditor);

    await waitFor(() => expect(screen.queryByRole('region', { name: '명세 초안 편집' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
  });
});
