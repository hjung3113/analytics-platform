// @vitest-environment jsdom
// The concept picker of the Event proposal form (#3930): a failed read shows its own state and offers nothing copied from an earlier answer.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { ConceptMappingRow, ModelSpecData } from '../../../endpoints';
import SpecScreen from '../SpecScreen';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const failure = (outcome: string): ApiResponse<never> => ({ ...ok(null), outcome, ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
const spec: ModelSpecData = {
  revision: { id: 'r', modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: null, publishedAt: null, publishedBy: null },
  modules: [{ id: 'm', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }],
  events: [{ id: 'e', moduleId: 'm', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: null, detailDocRef: null }], relations: [],
};
const mapping = (id: string, conceptLabel: string): ConceptMappingRow => ({
  id: `row-${id}`, conceptId: `concept-${id}`, conceptLabel, kind: 'event', modelId, modelName: 'A', targetKind: 'event', targetKey: 'ROBOT/MOVE', targetName: 'Move', targetState: 'present',
  relationKind: 'equivalent', reviewState: 'proposed', origin: 'human', similarityScore: null, similarityBasis: null, rejectReason: null, proposedBy: 'admin', proposedAt: '2026-11-01T00:00:00Z', reviewedBy: null, reviewedAt: null, version: 1,
});
// The screen read `earlier` for its own tabs before; the form must not fall back to it.
const picker = mapping('picker', '선택 목록 개념'), earlier = mapping('earlier', '앞서 읽은 개념');
let answer: () => ApiResponse<never> | Promise<ApiResponse<never>>;
let write: ActionResponse<never>['outcome'];
let reads: MenuQuery[], writes: MenuAction[], screenReads: number;
let restore = () => {};
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); HTMLElement.prototype.scrollIntoView = vi.fn(); answer = () => ok({ rows: [picker], total: 1 }); write = 'ok'; reads = []; writes = []; screenReads = 0; });
afterEach(() => { cleanup(); restore(); });

async function openForm() {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async req => {
      if (req.endpoint === 'logKnowledge.modelSpec') return ok(spec);
      if (req.endpoint !== 'logKnowledge.conceptMappings') return ok({ rows: [], total: 0 });
      const p = req.params as { kind?: string; modelId?: string };
      if (p.kind !== 'event' || p.modelId) { screenReads++; return ok({ rows: [earlier], total: 1 }); }
      reads.push(req); return answer();
    },
    menuAction: async req => { writes.push(req); return { outcome: write, data: write === 'ok' ? { mappingId: 'x' } : null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>; },
  });
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&tab=spec&event=ROBOT%2FMOVE`);
  mountWith({ registry, adapter, ui: <SpecScreen params={{ modelId }} />, slot: true });
  fireEvent.click(await screen.findByRole('button', { name: '개념 제안' }, slow));
  return within(await screen.findByRole('region', { name: '개념 제안 양식' }, slow));
}
type Form = Awaited<ReturnType<typeof openForm>>;
const conceptBox = (form: Form) => form.getByRole('combobox', { name: '기존 개념 또는 새 개념' });
const addButton = (form: Form) => form.getByRole<HTMLButtonElement>('button', { name: '제안 추가' });
const optionNames = async (form: Form) => {
  fireEvent.keyDown(conceptBox(form), { key: 'ArrowDown' });
  const names = (await screen.findAllByRole('option')).map(option => option.textContent);
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  return names;
};
async function pick(form: Form, name: string) {
  await waitFor(() => expect(conceptBox(form).hasAttribute('disabled')).toBe(false));
  fireEvent.keyDown(conceptBox(form), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name }, slow));
}
const TITLE: Record<string, string> = { forbidden: '이 Scope에 접근 권한이 없습니다', too_large: '조회 범위가 너무 큽니다', error: '데이터를 불러오지 못했습니다' };

it.each([['forbidden', false], ['too_large', false], ['error', true]] as const)('a %s picker read shows its state and offers only a new concept', async (outcome, retry) => {
  answer = () => failure(outcome);
  const form = await openForm();
  expect(await form.findByText(TITLE[outcome]!, {}, slow)).toBeTruthy();
  expect(form.queryByRole('button', { name: '다시 시도' }) !== null).toBe(retry);
  expect(await optionNames(form)).toEqual(['새 개념 이름 쓰기']);
  fireEvent.change(form.getByLabelText(/새 개념 이름/), { target: { value: '직접 쓴 개념' } });
  // The proposal of a new concept does not use the picker's answer; only a lost view right stops it.
  expect(addButton(form).disabled).toBe(outcome === 'forbidden');
  fireEvent.click(addButton(form));
  if (outcome === 'forbidden') expect(writes).toHaveLength(0);
  else await waitFor(() => expect(writes[0]?.input).toMatchObject({ canonicalLabel: '직접 쓴 개념' }));
});

it.each([['forbidden', false], ['too_large', false], ['error', true]] as const)('after a conflict a %s re-read keeps the lock, the typed name and withdraws the chosen concept', async (outcome, retry) => {
  const form = await openForm();
  fireEvent.change(form.getByLabelText(/새 개념 이름/), { target: { value: '직접 쓴 개념' } });
  await waitFor(() => expect(reads).toHaveLength(1));
  await pick(form, '선택 목록 개념');
  write = 'conflict';
  fireEvent.click(addButton(form));
  const reload = await form.findByRole('button', { name: '최신 불러오기' }, slow);
  expect(writes[0]?.input).toMatchObject({ conceptId: 'concept-picker' });
  answer = () => failure(outcome);
  const before = screenReads;
  fireEvent.click(reload);
  expect(await form.findByText(TITLE[outcome]!, {}, slow)).toBeTruthy();
  expect(form.queryByRole('button', { name: '다시 시도' }) !== null).toBe(retry);
  expect(form.queryByText('선택 목록 개념')).toBeNull();
  expect(addButton(form).disabled).toBe(true);
  expect(screenReads).toBeGreaterThan(before);
  // Withdrawn stays withdrawn while the next read is pending; a readable answer then opens the form again.
  let release = (_value: ApiResponse<never>) => {};
  answer = () => new Promise(resolve => { release = resolve; });
  const asked = reads.length;
  fireEvent.click(retry ? form.getByRole('button', { name: '다시 시도' }) : form.getByRole('button', { name: '최신 불러오기' }));
  await waitFor(() => expect(reads.length).toBeGreaterThan(asked), slow);
  expect(form.queryByText('선택 목록 개념')).toBeNull();
  expect(addButton(form).disabled).toBe(true);
  release(ok({ rows: [picker], total: 1 }));
  await waitFor(() => expect(addButton(form).disabled).toBe(false), slow);
  expect(writes).toHaveLength(1);
  if (retry) expect(conceptBox(form).textContent).toBe('선택 목록 개념');
  else expect(form.getByLabelText<HTMLInputElement>(/새 개념 이름/).value).toBe('직접 쓴 개념');
});
