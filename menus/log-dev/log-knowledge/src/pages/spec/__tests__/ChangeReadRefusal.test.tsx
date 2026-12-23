// @vitest-environment jsdom
// Failed re-checks of a change after a conflict (#3930): their own state, no value copied from the earlier row, the person's edits stay.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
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

/** Opens the add form of the screen and types into it. */
async function adding() {
  mount('&tab=changes&drawer=add', <SpecScreen params={{ modelId }} />);
  fireEvent.change(await screen.findByLabelText<HTMLTextAreaElement>(/대상 \(JSON\)/, {}, slow), { target: { value: '{"module":"Typed","event":"MOVE"}' } });
  fireEvent.change(screen.getByLabelText(/메모/), { target: { value: 'typed note' } });
}
const UNKNOWN = '결과를 확인하지 못했습니다. 최신 상태를 확인해 주세요.';
const noteValue = () => screen.getByLabelText<HTMLTextAreaElement>(/메모/).value;
const submitForm = () => fireEvent.submit(screen.getByLabelText(/메모/).closest('form')!);

it('keeps Add closed while the specification is read again after an unknown result, until it can be read', async () => {
  await adding();
  let release = () => {};
  outcome = 'unknown'; fail = { modelSpec: 'error' };
  const held = new Promise<void>(resolve => { release = resolve; });
  const add = button('추가');
  fireEvent.click(add); hold = held;
  await screen.findByText(UNKNOWN, {}, slow);
  expect(button('추가').disabled).toBe(true);
  submitForm();
  release(); hold = null;
  const retry = await screen.findByRole('button', { name: '다시 시도' }, slow);
  expect(button('추가').disabled).toBe(true);
  submitForm();
  expect(writes).toHaveLength(1);
  fail = {};
  fireEvent.click(retry);
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
  expect(noteValue()).toBe('typed note');
  expect(writes).toHaveLength(1);
  outcome = 'ok';
  fireEvent.click(button('추가'));
  await waitFor(() => expect(writes).toHaveLength(2), slow);
});

it.each(['forbidden', 'too_large'])('shows a %s specification once, in the open Add drawer, and keeps Add closed', async kind => {
  await adding();
  outcome = 'unknown'; fail = { modelSpec: kind };
  fireEvent.click(button('추가'));
  const inDrawer = await within(screen.getByRole('dialog')).findByText(TITLE[kind]!, {}, slow);
  expect(screen.getAllByText(TITLE[kind]!).filter(el => !el.closest('[inert]'))).toEqual([inDrawer]);
  expect(button('추가').disabled).toBe(true);
  submitForm();
  expect(writes).toHaveLength(1);
  expect(noteValue()).toBe('typed note');
});

it('shows the refusal a check meets in place of the earlier one, once', async () => {
  await adding();
  fail = { modelSpec: 'forbidden' };
  fireEvent.click(button('추가'));
  await screen.findAllByText(TITLE['forbidden']!, {}, slow);
  fail = { modelSpec: 'too_large' };
  fireEvent.click(await screen.findByRole('button', { name: '최신 확인 후 다시 검토' }, slow));
  await screen.findAllByText(TITLE['too_large']!, {}, slow);
  expect(screen.getAllByText(TITLE['too_large']!).filter(el => !el.closest('[inert]'))).toHaveLength(1);
  expect(screen.queryByText(TITLE['forbidden']!)).toBeNull();
});

it('does not keep the add form open over the specification of another software that cannot be read', async () => {
  mount('&tab=changes&drawer=add', <SpecScreen params={{ modelId }} />);
  await screen.findByLabelText(/대상 \(JSON\)/, {}, slow);
  fail = { modelSpec: 'forbidden' };
  act(() => {
    window.history.pushState(null, '', `${window.location.pathname}?v=1&tab=changes&drawer=add&software=${sw}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await screen.findAllByText(TITLE['forbidden']!, {}, slow);
  expect(screen.queryByLabelText(/대상 \(JSON\)/)).toBeNull();
});

it('moves focus from a pressed page Retry to the page heading', async () => {
  fail = { modelSpec: 'error' };
  mount('', <SpecScreen params={{ modelId }} />);
  const retry = await screen.findByRole('button', { name: '다시 시도' }, slow);
  fail = {};
  retry.focus(); fireEvent.click(retry);
  await screen.findByRole('tab', { name: '변경점' }, slow);
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
});
it('keeps focus in the drawer when the pressed re-check disappears', async () => {
  drawer('retire');
  fireEvent.click(await screen.findByRole('button', { name: '확인' }, slow));
  const check = await screen.findByRole('button', { name: '최신 확인 후 다시 검토' }, slow);
  check.focus(); fireEvent.click(check);
  await waitFor(() => expect(screen.queryByRole('button', { name: '최신 확인 후 다시 검토' })).toBeNull(), slow);
  await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));
});
