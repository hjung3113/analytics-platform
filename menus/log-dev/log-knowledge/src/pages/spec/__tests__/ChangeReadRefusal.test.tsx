// @vitest-environment jsdom
// Failed re-checks of a change after a conflict (#3930): their own state, no value copied from the earlier row, the person's edits stay.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { ModelSpecData, SoftwareRow, SpecChangeRow } from '../../../endpoints';
import { ChangeDrawer } from '../ChangeDrawer';
import SpecScreen from '../SpecScreen';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', sw = '00000004-0000-4000-8000-00000000000e';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const failure = (outcome: string): ApiResponse<never> => ({ ...ok(null), outcome, ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
const spec: ModelSpecData = {
  revision: { id: 'r', modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: null, publishedAt: null, publishedBy: null },
  modules: [{ id: 'm', moduleKey: 'ARM', name: 'Arm', parentModuleId: null }], events: [{ id: 'e', moduleId: 'm', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: null, detailDocRef: null }], relations: [],
};
const software = [{ id: sw, versionLabel: 'v1.0', releaseOrder: 1 }] as unknown as SoftwareRow[];
const change = (word: string, version: number): SpecChangeRow => ({
  id: '00000007-0000-4000-8000-000000000002', softwareId: sw, softwareLabel: 'v1.0', endsBeforeSoftwareId: null, endsBeforeLabel: null, targetKind: 'event', targetKey: 'ARM/MOVE', changeKind: 'changed',
  change: { before: { name: `${word}Before` }, after: { name: `${word}After` } }, note: `${word} note`, evidenceRef: `${word} evidence`, basedOnRevNo: 1, needsRevalidation: true, revalidationRevNo: 2,
  retiredAt: null, retiredBy: null, retiredByChangeId: null, createdAt: '2026-11-01T00:00:00Z', createdBy: 'admin', version,
});
let fail: Record<string, string>, stored: SpecChangeRow, outcome: ActionResponse<never>['outcome'], hold: Promise<void> | null, writes: MenuAction[], restore = () => {};
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); HTMLElement.prototype.scrollIntoView = vi.fn(); fail = {}; stored = change('Server', 1); outcome = 'conflict'; hold = null; writes = []; });
afterEach(() => { cleanup(); restore(); });

const TITLE: Record<string, string> = { forbidden: '이 Scope에 접근 권한이 없습니다', too_large: '조회 범위가 너무 큽니다', error: '데이터를 불러오지 못했습니다' };
const CASES = [['forbidden', false], ['too_large', false], ['error', true]] as const;
const CONFLICT = /다른 변경이 먼저 완료됐습니다/;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const after = () => screen.queryByLabelText<HTMLTextAreaElement>(/^변경 후/);
const shown = () => [document.body.textContent, ...[...document.querySelectorAll<HTMLInputElement>('input,textarea')].map(el => el.value)].join('\n');
function mount(search: string, ui: React.ReactNode) {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      const name = req.endpoint.replace('logKnowledge.', ''), bad = fail[name];
      if (hold) await hold;
      if (bad) return failure(bad);
      if (name === 'modelSpec') return ok(spec);
      if (name === 'softwareVersions') return ok({ rows: software, total: 1 });
      if (name === 'specChanges') return ok({ rows: [stored], total: 1 });
      return ok(name === 'modelSpecRevisions' ? { rows: [], total: 0 } : null);
    },
    menuAction: async (req: MenuAction) => {
      writes.push(req);
      return { outcome, data: outcome === 'ok' ? { changeId: stored.id } : null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
    },
  });
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1${search}`);
  mountWith({ registry, adapter, ui, slot: true });
}
const drawer = (mode: 'retire' | 'confirm') => mount('', <ChangeDrawer modelId={modelId} software={software} row={change('Server', 1)} mode={mode} selectedSoftware={null} onClose={() => {}} />);

it.each(CASES.flatMap(([kind, retry]) => (['modelSpec', 'specChanges'] as const).map(read => [kind, read, retry] as const)))(
  'a %s re-check of %s shows its state, keeps the edit and checks again with reads only', async (kind, read, retry) => {
    drawer('retire');
    fireEvent.click(await screen.findByRole('checkbox', {}, slow));
    fireEvent.change(after()!, { target: { value: '{"name":"TypedAfter"}' } });
    fireEvent.click(button('확인'));
    const recheck = await screen.findByRole('button', { name: '최신 확인 후 다시 검토' }, slow);
    fail = { [read]: kind };
    fireEvent.click(recheck);
    expect(await screen.findByText(TITLE[kind]!, {}, slow)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 시도' }) !== null).toBe(retry);
    expect(screen.getByText(CONFLICT)).toBeTruthy();
    expect(after()?.value).toBe('{"name":"TypedAfter"}');
    if (retry) expect(shown()).toContain('Server note');
    else expect(shown()).not.toMatch(/Server|ARM|v1\.0/);
    expect(button('확인').disabled).toBe(true);
    let release = () => {};
    hold = new Promise(resolve => { release = resolve; });
    fail = {}; stored = change('Fresh', 4);
    fireEvent.click(retry ? button('다시 시도') : button('최신 확인 후 다시 검토'));
    await screen.findByRole('button', { name: '처리 중…' });
    if (!retry) expect(shown()).not.toMatch(/Server|ARM|v1\.0/);
    release(); hold = null;
    await waitFor(() => expect(button('확인').disabled).toBe(false), slow);
    expect(writes).toHaveLength(1);
    outcome = 'ok';
    fireEvent.click(button('확인'));
    await waitFor(() => expect(writes).toHaveLength(2), slow);
    expect(writes[1]).toMatchObject({ expectedVersion: '4', input: { replacement: { softwareId: sw, targetKind: 'event', changeKind: 'changed', change: { after: { name: 'TypedAfter' } } } } });
    // What was withdrawn comes from the row the person can read now, never from the refused one and never empty.
    if (!retry) expect(writes[1]!.input).toMatchObject({ replacement: { change: { before: { name: 'FreshBefore' } }, note: 'Fresh note', evidenceRef: 'Fresh evidence' } });
  });

it('keeps the comparison withdrawn when the next check fails for a passing reason', async () => {
  drawer('confirm');
  fireEvent.click(await screen.findByRole('button', { name: '확인' }, slow));
  fail = { specChanges: 'forbidden' };
  fireEvent.click(await screen.findByRole('button', { name: '최신 확인 후 다시 검토' }, slow));
  await screen.findByText(TITLE['forbidden']!, {}, slow);
  expect(shown()).not.toMatch(/Server/);
  fail = { specChanges: 'error' };
  fireEvent.click(button('최신 확인 후 다시 검토'));
  await screen.findByText(TITLE['error']!, {}, slow);
  expect(shown()).not.toMatch(/Server/);
});

// The conflict re-reads the specification by itself; the add form used to leave the screen with it.
it.each(CASES)('keeps the typed new change when the screen re-reads its specification as %s', async (kind) => {
  mount('&tab=changes&drawer=add', <SpecScreen params={{ modelId }} />);
  const target = await screen.findByLabelText<HTMLTextAreaElement>(/대상 \(JSON\)/, {}, slow);
  fireEvent.change(target, { target: { value: '{"module":"Typed","event":"MOVE"}' } });
  fireEvent.change(screen.getByLabelText(/메모/), { target: { value: 'typed note' } });
  fail = { modelSpec: kind };
  fireEvent.click(button('추가'));
  expect(await screen.findByText(CONFLICT, {}, slow)).toBeTruthy();
  await screen.findAllByText(TITLE[kind]!, {}, slow);
  expect(screen.getByLabelText<HTMLTextAreaElement>(/대상 \(JSON\)/).value).toContain('Typed');
});
