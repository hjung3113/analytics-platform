// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery } from '@ap/contracts';
import { type ModelSpecData, type SpecChangeRow } from '../../endpoints';
import SpecScreen from './SpecScreen';
import { SpecSelect } from './SpecControls';
import { knowledgeRegistry, mountWith } from '../test-support';
const modelId = '00000003-0000-4000-8000-000000000008', sw = '00000004-0000-4000-8000-00000000000e', rev = '00000007-0000-4000-8000-000000000001';
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'spec-test' }) as ApiResponse<never>;
const spec: ModelSpecData = { revision: { id: rev, modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: 'a'.repeat(64), publishedAt: '2026-11-01T00:00:00Z', publishedBy: 'admin' }, modules: [{ id: 'm1', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }, { id: 'm2', moduleKey: 'ARM', name: 'Arm', parentModuleId: 'm1' }], events: [{ id: 'e1', moduleId: 'm2', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: 'on move', detailDocRef: null }], relations: [] };
const change: SpecChangeRow = { id: '00000007-0000-4000-8000-000000000002', softwareId: sw, softwareLabel: 'v1.0', endsBeforeSoftwareId: null, endsBeforeLabel: null, targetKind: 'event', targetKey: 'ARM/MOVE', changeKind: 'behavior', change: {}, note: 'timing', evidenceRef: null, basedOnRevNo: 1, needsRevalidation: true, revalidationRevNo: 2, retiredAt: null, retiredBy: null, retiredByChangeId: null, createdAt: '2026-11-01T00:00:00Z', createdBy: 'admin', version: 1 };
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-knowledge-models' });
let queries: MenuQuery[], writes: MenuAction[], result: ApiResponse<unknown> | null, allowed: boolean, conflict: boolean, saveInvalid: boolean, createInvalid: boolean;
let extraChanges: SpecChangeRow[];
let coverage: unknown;
let revisions: unknown[] | null, drafts: Record<string, unknown>;
/** Names the people lookup knows; empty, it knows nobody. */
let people: Record<string, string>;
let restoreGeometry: () => void;
beforeEach(() => { restoreGeometry = stubCompactTableGeometry(); HTMLElement.prototype.scrollIntoView = vi.fn(); queries = []; writes = []; result = ok(spec); allowed = true; conflict = false; saveInvalid = false; createInvalid = false; extraChanges = []; coverage = null; revisions = null; drafts = {}; people = {}; });
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  // eslint-disable-next-line no-restricted-syntax -- the kernel owns web storage; the test resets the faked seam it reads
  window.localStorage?.removeItem?.('platform:lang');
});
/** This jsdom has no localStorage; the language preference seam needs a stand-in for `initialLang`. */
const memoryLang = (lang: 'ko' | 'en') => {
  let value: string = lang;
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: () => value, setItem: (_key: string, next: string) => { value = next; }, removeItem: () => { value = 'ko'; } } });
};
function mount(search = '', draft: Record<string, unknown> | null = null, id = modelId) {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${id}?v=1${search}`);
  const session = testSession(allowed ? ['platform:view', 'knowledge:spec-publish'] : ['platform:view']);
  const adapter = testAdapter({ session: () => session, lookupPeople: async ids => ids.flatMap(id => people[id] ? [{ userId: id, displayName: people[id], affiliation: '' }] : []), menuQuery: async req => {
    queries.push(req);
    if (req.endpoint === 'logKnowledge.modelSpec') return result === null ? new Promise(() => {}) : result as ApiResponse<never>;
    if (req.endpoint === 'logKnowledge.softwareVersions') return ok({ rows: [{ id: sw, versionLabel: 'v1.0', releaseOrder: 1 }], total: 1 });
    if (req.endpoint === 'logKnowledge.specChanges') return ok({ rows: [change, ...extraChanges], total: 1 + extraChanges.length });
    if (req.endpoint === 'logKnowledge.modelSpecRevisions') return ok({ rows: revisions ?? [{ id: rev, revisionNo: 2, state: 'draft', version: 1 }], total: (revisions ?? [0]).length });
    if (req.endpoint === 'logKnowledge.specCoverage') return ok(coverage);
    if (req.endpoint === 'logKnowledge.specDraft') return ok(drafts[(req.params as { revisionId: string }).revisionId] ?? draft ?? { ...spec, revision: { ...spec.revision, state: 'draft', version: 1 } });
    return ok(null);
  }, menuAction: async req => { writes.push(req); if (createInvalid && req.action === 'logKnowledge.specDraftCreate') return { outcome: 'invalid', fieldErrors: [{ path: ['modelId'], code: 'draft_exists' }] } as unknown as ActionResponse<never>; return saveInvalid ? { outcome: 'invalid', fieldErrors: [{ path: ['text'], code: 'malformed' }] } as unknown as ActionResponse<never> : (conflict ? { outcome: 'conflict', currentVersion: '2' } : { outcome: 'ok', data: { revisionId: rev, version: '2' }, version: '2' }) as unknown as ActionResponse<never>; } });
  return mountWith({ registry, adapter, ui: <SpecScreen params={{ modelId: id }} />, slot: true });
}
/** Text a person can see: a name's id sits in a hidden element (`ActorName`, #3763), DOM text but out of the page. */
function visibleText(root: Element): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('[hidden]')) text += node.textContent;
  return text;
}

describe('production model spec screen', () => {
  it('opens a connected change by its existing link without printing the UUID', async () => {
    mount('&module=ARM');
    fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
    const link = await screen.findByRole('button', { name: /변경점 보기/ });
    expect(link.textContent).not.toContain(change.id);
    fireEvent.click(link);
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('change')).toBe(change.id));
  });

  it.each([
    [{ computable: false, reason: 'no_catalog' }, '명세 커버리지 계산 불가', '검증 규칙 카탈로그를 아직 받지 못했습니다'],
    [{ computable: true, counts: { no_rule: 3, unsupported: 0, unknown: 0, partial: 0, covered: 5, total: 8 }, coverageDigest: 'd' }, '규칙 없음 3 · 요구사항 8', '통과가 아니라 구성 정보입니다'],
  ] as const)('keeps the named SW picker, metadata and full warning chips on one wrapping line (%j)', async (data, chip, explanation) => {
    coverage = data;
    mount();
    const picker = await screen.findByRole('combobox', { name: 'SW 버전' });
    const meta = screen.getByText('r1', { exact: true }).closest('dl');
    expect(meta).not.toBeNull();
    expect(meta?.className).toContain('flex-wrap');
    const line = meta!.parentElement!;
    expect(line.contains(picker)).toBe(true);
    expect(picker.className).toContain('w-auto');
    expect(within(line).getByText('SW 버전', { exact: true })).toBeTruthy();
    expect(within(line).getByRole('link', { name: '모델 프로파일' })).toBeTruthy();
    expect(within(line).getByText('재검토 필요', { exact: true }).closest('dl')).toBeNull();
    expect((await within(line).findByText(chip)).closest('dl')).toBeNull();
    expect(within(line).getByText(explanation)).toBeTruthy();
    expect(line.className).toContain('flex-wrap');
  });
  it('keeps tree actions in the card header through collapse, reset and expansion', async () => {
    mount('&module=ARM');
    await screen.findByRole('button', { name: 'Move' });
    const collapse = screen.getByRole('button', { name: 'Module 트리 접기' });
    const header = collapse.closest('header');
    expect(header).not.toBeNull();
    expect(header?.parentElement?.contains(screen.getByRole('navigation', { name: 'Module 계층' }))).toBe(true);
    expect(within(header!).getByText('Robot / Arm')).toBeTruthy();
    fireEvent.click(collapse);
    expect(within(header!).getByText('Robot / Arm')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Module 계층' })).toBeNull();
    fireEvent.click(within(header!).getByRole('button', { name: '모든 Module' }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).has('module')).toBe(false));
    expect(within(header!).queryByRole('button', { name: '모든 Module' })).toBeNull();
    fireEvent.click(within(header!).getByRole('button', { name: 'Module 트리 펼치기' }));
    expect(screen.getByRole('navigation', { name: 'Module 계층' })).toBeTruthy();
  });
  it('keeps shared SpecSelect callers full width unless content sizing is requested', () => {
    render(<SpecSelect label="기존 선택" value="one" options={[{ value: 'one', label: 'One' }]} onChange={() => {}} />);
    expect(screen.getByRole('combobox', { name: '기존 선택' }).className).toContain('w-full');
  });
  it('accepts ids in any spelling: an upper-case model id and software id deep link opens the spec', async () => {
    mount(`&software=${sw.toUpperCase()}`, null, modelId.toUpperCase());
    expect(await screen.findByRole('button', { name: 'Move' })).toBeTruthy();
    expect(screen.queryByText(/지원하지 않는|올바르지 않/)).toBeNull();
    await waitFor(() => expect(queries.some(q => q.endpoint === 'logKnowledge.modelSpec')).toBe(true));
  });
  it('collapses the tree and keeps the selected path visible', async () => {
    mount('&module=ARM'); await screen.findByRole('button', { name: 'Move' });
    fireEvent.click(screen.getByRole('button', { name: 'Module 트리 접기' }));
    expect(screen.getByText('Robot / Arm')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Module 계층' })).toBeNull();
  });
  it('reads the effective spec when a software version is selected', async () => {
    mount(); await screen.findByLabelText('SW 버전');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'SW 버전' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: '1. v1.0' }));
    await waitFor(() => expect(queries.some(q => q.endpoint === 'logKnowledge.modelSpec' && (q.params as Record<string, unknown>).softwareId === sw)).toBe(true));
    expect(window.location.search).toContain(`software=${sw}`);
  });
  it('shortens a missing relation endpoint UUID in the event drawer', async () => {
    const targetEventId = 'af038e23-68bd-4da9-b2f3-43cbe63a256c';
    result = ok({ ...spec, relations: [{ id: 'rel', sourceEventId: 'e1', targetEventId, predicate: 'before', ruleRef: null }] });
    mount('&module=ARM');
    fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
    const drawer = await screen.findByRole('dialog', { name: 'Move' });
    expect(within(drawer).getByText(/Move → af038e23…/).getAttribute('title')).toBe(`e1 → ${targetEventId}`);
    expect(drawer.textContent).not.toContain(targetEventId);
  });
  it('opens the change tab, filters revalidation and preserves URL state', async () => {
    mount('&tab=changes'); await screen.findByText('ARM/MOVE');
    fireEvent.click(screen.getByLabelText('재검토 필요만'));
    await waitFor(() => expect(queries.some(q => q.endpoint === 'logKnowledge.specChanges' && (q.params as Record<string, unknown>).needsRevalidation === true)).toBe(true));
  });
  it('shows effective marks, a removed target and an unapplied ghost', async () => {
    result = ok({ ...spec, effective: true, softwareId: sw,
      modules: spec.modules.map(m => ({ ...m, parentModuleKey: m.parentModuleId ? 'ROBOT' : null, origin: 'revision', changed: [], needsRevalidation: false })),
      events: spec.events.map(e => ({ ...e, moduleKey: 'ARM', origin: 'revision', changed: [{ changeId: 'added', changeKind: 'added', targetKind: 'event', targetKey: 'ARM/MOVE' }], needsRevalidation: false })),
      removed: [{ changeId: 'removed', changeKind: 'removed', targetKind: 'event', targetKey: 'ARM/OLD', needsRevalidation: false }],
      stale: [{ changeId: 'ghost', changeKind: 'behavior', targetKind: 'event', targetKey: 'ARM/GHOST', reason: 'gone', needsRevalidation: true }],
    });
    mount('&software=' + sw); expect(await screen.findByText('ARM/OLD')).toBeTruthy();
    expect(screen.getByText(/ARM\/GHOST/)).toBeTruthy();
    expect(await screen.findByText('추가', { exact: true })).toBeTruthy();
  });
  it('offers a read-only reason without the publish capability', async () => {
    allowed = false; mount(); expect(await screen.findByText(/명세 관리 권한을 관리자에게 요청하세요/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '초안 편집' })).toBeNull();
  });
  it('opens the legacy drawer address as a page editor with a publication comparison', async () => {
    mount('&drawer=draft&revision=' + rev);
    const editor = await screen.findByRole('region', { name: '명세 초안 편집' });
    await within(editor).findByLabelText('명세 TSV');
    const summary = within(editor).getByRole('region', { name: '발행 전 변경 요약' });
    expect(screen.queryByRole('dialog', { name: '명세 초안 편집' })).toBeNull();
    expect(within(summary).getByRole('heading', { name: '발행 전 변경 요약' })).toBeTruthy();
    expect(within(summary).getByText(/기준 Revision: r1/)).toBeTruthy();
    expect(within(summary).getByText(/변경 없음 · 비교 확인/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Move' })).toBeNull();
    expect(queries.some(q => q.endpoint === 'logKnowledge.modelSpec' && JSON.stringify(q.params) === JSON.stringify({ modelId }))).toBe(true);
    const publish = screen.getByRole('button', { name: '발행' });
    expect(publish.closest('section[aria-labelledby]')).toBe(editor);
    fireEvent.click(publish); expect(await screen.findByText(/해시로 봉인/)).toBeTruthy();
    expect(screen.getByText(/열린 변경점/)).toBeTruthy();
    const confirmation = screen.getByRole('dialog', { name: '명세 발행 확인' });
    expect(within(confirmation).getByText(/기준 Revision/)).toBeTruthy();
  });
  it.each([
    ['add', '변경점 추가', '추가'], ['retire', '변경점 닫기·대체', '확인'], ['confirm', '변경점 재검토 확인', '확인'],
  ])('keeps %s change actions outside the scrolling body', async (mode, title, action) => {
    mount(`&tab=changes&drawer=${mode}&change=${change.id}`);
    const dialog = await screen.findByRole('dialog', { name: title });
    const button = within(dialog).getByRole('button', { name: action });
    expect(button.closest('[role="region"]')).toBeNull();
    expect(button.parentElement?.parentElement?.className).toContain('shrink-0');
  });
  it('preserves draft input on conflict and requires recovery before another write', async () => {
    conflict = true; mount('&drawer=draft&revision=' + rev); const input = await screen.findByLabelText('명세 TSV');
    fireEvent.change(input, { target: { value: 'kind\tmodule\nmodule\tKept' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByRole('button', { name: '최신 발행본 확인' })).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toContain('Kept');
    expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
    expect(writes[0]?.expectedVersion).toBe('1');
  });
  it('keeps the loaded publication Revision visible before a draft is created', async () => {
    mount('&drawer=draft');
    const summary = await screen.findByRole('region', { name: '발행 전 변경 요약' });
    await waitFor(() => expect(summary.textContent).toContain('기준 Revision: r1'));
    expect(summary.textContent).toContain('초안을 만든 뒤 비교합니다.');
    expect(summary.textContent, 'no parse-failure reason before a draft exists').not.toContain('파싱하지 못해');
  });
  // #2574: a blank source no longer disables 초안 작성; submitting shows the field errors and focuses the first one.
  it('shows the source field errors on 초안 작성 and focuses the first one without writing', async () => {
    mount('&drawer=draft');
    const create = await screen.findByRole('button', { name: '초안 작성' });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(create);
    const label = screen.getByLabelText('원본 문서· 필수'), version = screen.getByLabelText('문서 버전· 필수');
    await waitFor(() => expect(document.activeElement).toBe(label));
    for (const [control, message] of [[label, '원본 문서를 입력해 주세요.'], [version, '문서 버전을 입력해 주세요.']] as const) {
      expect(control.getAttribute('aria-invalid')).toBe('true');
      expect(control.getAttribute('aria-describedby')).toContain(screen.getByText(message).id);
      // #2574 follow-up C2: two field errors at once are not two live alerts; focus and aria-describedby announce them.
      expect(screen.getByText(message).getAttribute('role')).toBeNull();
    }
    expect(screen.queryAllByRole('alert').map(el => el.textContent)).not.toContain('원본 문서를 입력해 주세요.');
    expect(writes).toHaveLength(0);
    fireEvent.change(label, { target: { value: 'Spec' } });
    expect(label.getAttribute('aria-invalid')).not.toBe('true');
    fireEvent.click(create);
    await waitFor(() => expect(document.activeElement).toBe(version));
    expect(writes).toHaveLength(0);
  });
  it('creates the draft with the same payload once the source is filled', async () => {
    mount('&drawer=draft');
    const create = await screen.findByRole('button', { name: '초안 작성' });
    fireEvent.change(screen.getByLabelText('원본 문서· 필수'), { target: { value: 'Spec' } });
    fireEvent.change(screen.getByLabelText('문서 버전· 필수'), { target: { value: '2' } });
    fireEvent.click(create);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ action: 'logKnowledge.specDraftCreate', input: { modelId, sourceDocRef: { docLabel: 'Spec', docVersion: '2' } } });
  });
  it('keeps the loaded publication Revision visible when TSV parsing is unavailable', async () => {
    mount('&drawer=draft&revision=' + rev);
    const summary = await screen.findByRole('region', { name: '발행 전 변경 요약' });
    fireEvent.change(await screen.findByLabelText('명세 TSV'), { target: { value: 'kind\tmodule\nconstructor\tA' } });
    await waitFor(() => expect(summary.textContent).toContain('기준 Revision: r1'));
  });
  it('refetches the publication while recovering after a write conflict', async () => {
    conflict = true; mount('&drawer=draft&revision=' + rev);
    fireEvent.change(await screen.findByLabelText('명세 TSV'), { target: { value: 'kind\tmodule\nmodule\tKept' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const recover = await screen.findByRole('button', { name: '최신 발행본 확인' });
    result = ok(publishedB);
    fireEvent.click(recover);
    await screen.findByRole('group', { name: '열린 초안 r1 (다른 사람이 저장)' });
    const summary = screen.getByRole('region', { name: '발행 전 변경 요약' });
    await waitFor(() => expect(summary.textContent).toContain('기준 Revision: r4'));
  });
  // #2073: recovery shows what it read and writes nothing before the user picks.
  const publishedB: ModelSpecData = { ...spec, revision: { ...spec.revision, revisionNo: 4 }, modules: [...spec.modules, { id: 'm3', moduleKey: 'BPUB', name: 'BPublished', parentModuleId: null }] };
  const conflictThenRecover = async (search = '&drawer=draft&revision=' + rev) => {
    conflict = true; mount(search); const input = await screen.findByLabelText('명세 TSV') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'kind\tmodule\nmodule\tAKept' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    fireEvent.click(await screen.findByRole('button', { name: '최신 발행본 확인' }));
    return input;
  };
  const writeNames = () => writes.map(x => x.action);
  it('recovery shows the latest publication and writes nothing until a choice; replacing puts it in the editor', async () => {
    result = ok(publishedB); revisions = [{ id: rev, revisionNo: 4, state: 'published', version: 1 }];
    const input = await conflictThenRecover();
    const shown = await screen.findByRole('group', { name: '현재 발행본 r4' });
    expect(within(shown).getByText(/BPublished/)).toBeTruthy();
    expect(input.value).toContain('AKept');
    expect(screen.getByText('아직 저장하지 않음. 하나를 골라 이어서 편집하세요.')).toBeTruthy();
    expect(writes).toHaveLength(1);
    expect(writeNames()).toEqual(['logKnowledge.specDraftSave']);
    conflict = false;
    fireEvent.click(screen.getByRole('button', { name: '발행본으로 바꾸기' }));
    await waitFor(() => expect(input.value).toContain('BPublished'));
    expect(input.value).not.toContain('AKept');
    // The new draft is empty on the server: 발행 stays closed until the shown content is saved into it.
    await waitFor(() => expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole('button', { name: '발행' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writeNames()).toEqual(['logKnowledge.specDraftSave', 'logKnowledge.specDraftCreate', 'logKnowledge.specDraftSave']));
    // C1: the chosen publication is saved as structured rows, not through the TSV preview.
    expect(JSON.stringify((writes[2]?.input as Record<string, unknown>)['modules'])).toContain('BPublished');
  });
  it('keeping the input after recovery creates the draft and leaves the editor dirty', async () => {
    result = ok(publishedB); revisions = [{ id: rev, revisionNo: 4, state: 'published', version: 1 }];
    const input = await conflictThenRecover();
    await screen.findByRole('group', { name: '현재 발행본 r4' });
    conflict = false;
    fireEvent.click(screen.getByRole('button', { name: '내 입력 유지' }));
    await waitFor(() => expect(writeNames()).toEqual(['logKnowledge.specDraftSave', 'logKnowledge.specDraftCreate']));
    expect(input.value).toContain('AKept');
    await waitFor(() => expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole('button', { name: '발행' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('open-draft recovery shows that draft and adopts its revision and version', async () => {
    const other = '00000007-0000-4000-8000-000000000003';
    result = ok(publishedB); revisions = [{ id: other, revisionNo: 5, state: 'draft', version: 7 }];
    drafts[other] = { ...spec, revision: { ...spec.revision, id: other, revisionNo: 5, state: 'draft', version: 7 }, modules: [{ id: 'm9', moduleKey: 'OS', name: 'OtherSaved', parentModuleId: null }] };
    const input = await conflictThenRecover();
    const shown = await screen.findByRole('group', { name: '열린 초안 r5 (다른 사람이 저장)' });
    expect(within(shown).getByText(/OtherSaved/)).toBeTruthy();
    expect(writes).toHaveLength(1);
    conflict = false;
    fireEvent.click(screen.getByRole('button', { name: '내 입력 유지' }));
    await waitFor(() => expect(window.location.search).toContain(`revision=${other}`));
    expect(input.value).toContain('AKept');
    await waitFor(() => expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.expectedVersion).toBe('7');
    expect((writes[1]?.input as Record<string, unknown>)['revisionId']).toBe(other);
  });
  it('replacing with a publication saves its structured rows, so stored tabs and newlines survive', async () => {
    const stored: ModelSpecData = { ...publishedB, events: [{ id: 'e1', moduleId: 'm2', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: 'a\tb\nc', detailDocRef: null }] };
    result = ok(stored); revisions = [{ id: rev, revisionNo: 4, state: 'published', version: 1 }];
    await conflictThenRecover();
    await screen.findByRole('group', { name: '현재 발행본 r4' });
    conflict = false;
    fireEvent.click(screen.getByRole('button', { name: '발행본으로 바꾸기' }));
    await waitFor(() => expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writeNames()).toEqual(['logKnowledge.specDraftSave', 'logKnowledge.specDraftCreate', 'logKnowledge.specDraftSave']));
    const payload = writes[2]?.input as Record<string, unknown>;
    expect(payload['text']).toBeUndefined();
    expect(payload['events']).toEqual([{ module: 'Arm', name: 'Move', fields: [], triggerRule: 'a\tb\nc', detailDocRef: null }]);
  });
  it('keeping untouched text after recovery saves the loaded draft as structured rows, never the unquoted preview', async () => {
    result = ok(publishedB); revisions = [{ id: rev, revisionNo: 4, state: 'published', version: 1 }];
    conflict = true; mount('&drawer=draft&revision=' + rev); await screen.findByLabelText('명세 TSV');
    // Only the source metadata changes: the TSV text stays untouched.
    fireEvent.change(screen.getByLabelText('문서 버전· 필수'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    fireEvent.click(await screen.findByRole('button', { name: '최신 발행본 확인' }));
    await screen.findByRole('group', { name: '현재 발행본 r4' });
    conflict = false;
    fireEvent.click(screen.getByRole('button', { name: '내 입력 유지' }));
    await waitFor(() => expect(writeNames()).toEqual(['logKnowledge.specDraftSave', 'logKnowledge.specDraftCreate']));
    await waitFor(() => expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes).toHaveLength(3));
    const payload = writes[2]?.input as Record<string, unknown>;
    expect(payload['text']).toBeUndefined();
    expect(payload['events']).toEqual([{ module: 'Arm', name: 'Move', fields: [], triggerRule: 'on move', detailDocRef: null }]);
  });
  it('a lost create race returns to a fresh recovery read that shows the newly opened draft', async () => {
    const other = '00000007-0000-4000-8000-000000000003';
    result = ok(publishedB); revisions = [{ id: rev, revisionNo: 4, state: 'published', version: 1 }];
    const input = await conflictThenRecover();
    await screen.findByRole('group', { name: '현재 발행본 r4' });
    conflict = false; createInvalid = true;
    revisions = [{ id: other, revisionNo: 5, state: 'draft', version: 7 }];
    drafts[other] = { ...spec, revision: { ...spec.revision, id: other, revisionNo: 5, state: 'draft', version: 7 }, modules: [{ id: 'm9', moduleKey: 'OS', name: 'OtherSaved', parentModuleId: null }] };
    fireEvent.click(screen.getByRole('button', { name: '내 입력 유지' }));
    expect(await screen.findByRole('button', { name: '최신 발행본 확인' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: '현재 발행본 r4' })).toBeNull();
    expect(input.value).toContain('AKept');
    expect(writeNames()).toEqual(['logKnowledge.specDraftSave', 'logKnowledge.specDraftCreate']);
    fireEvent.click(screen.getByRole('button', { name: '최신 발행본 확인' }));
    expect(await screen.findByRole('group', { name: '열린 초안 r5 (다른 사람이 저장)' })).toBeTruthy();
  });
  it.each(['empty', 'loading', 'error', 'forbidden'] as const)('renders the %s state', async state => {
    result = state === 'empty' ? ok(null) : state === 'loading' ? null : { ...ok(null), outcome: state === 'forbidden' ? 'forbidden' : 'error' };
    mount(); expect(await screen.findByText({ empty: '발행된 모델 명세가 없습니다', loading: '명세를 불러오는 중…', error: '데이터를 불러오지 못했습니다', forbidden: '이 Scope에 접근 권한이 없습니다' }[state])).toBeTruthy();
  });

  // #1496 U1: a valid model without a published spec still shows why its coverage cannot be computed.
  it('shows the coverage badge (reason and rules link) for a model without a published spec', async () => {
    result = ok(null); coverage = { computable: false, reason: 'no_spec' };
    mount();
    expect(await screen.findByText('발행된 모델 명세가 없습니다')).toBeTruthy();
    expect(await screen.findByText('명세 커버리지 계산 불가')).toBeTruthy();
    expect(screen.getByText('발행된 명세가 없습니다')).toBeTruthy();
  });
  // #1496 C2: a successful spec write re-reads the mounted badge.
  it('re-reads the mounted coverage badge after a successful spec write', async () => {
    coverage = { computable: true, counts: { no_rule: 1, unsupported: 0, unknown: 0, partial: 0, covered: 1, total: 2 }, coverageDigest: 'd' };
    mount('&drawer=draft&revision=' + rev, { ...spec, revision: { ...spec.revision, state: 'draft', version: 1 } });
    expect(await screen.findByText('규칙 없음 1 · 요구사항 2')).toBeTruthy();
    const coverageReads = () => queries.filter(q => q.endpoint === 'logKnowledge.specCoverage').length;
    const before = coverageReads();
    await screen.findByLabelText('명세 TSV');
    fireEvent.change(screen.getByLabelText('문서 버전· 필수'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    await waitFor(() => expect(coverageReads()).toBeGreaterThan(before));
  });

  // C1: a loaded draft saves through the structured snapshot, so stored tabs/newlines never enter unquoted TSV.
  it('saves a loaded draft as structured rows so tabs and newlines survive a metadata-only save', async () => {
    mount('&drawer=draft&revision=' + rev, {
      ...spec,
      revision: { ...spec.revision, state: 'draft', version: 1 },
      events: [{ id: 'e1', moduleId: 'm2', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: 'first\nsecond', detailDocRef: null }],
    });
    await screen.findByLabelText('명세 TSV');
    fireEvent.change(screen.getByLabelText('문서 버전· 필수'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    const payload = writes[0]?.input as Record<string, unknown>;
    expect(payload['text']).toBeUndefined();
    expect(payload['mode']).toBe('replace');
    expect(payload['modules']).toEqual([{ name: 'Robot', parentModule: null }, { name: 'Arm', parentModule: 'Robot' }]);
    expect(payload['events']).toEqual([{ module: 'Arm', name: 'Move', fields: [], triggerRule: 'first\nsecond', detailDocRef: null }]);
  });

  // C5: tab and SW navigation may not unmount a dirty editor without the discard confirmation.
  it('routes tab navigation through the discard guard while the draft is dirty', async () => {
    mount('&drawer=draft&revision=' + rev);
    const input = await screen.findByLabelText('명세 TSV');
    fireEvent.change(input, { target: { value: 'kind\tmodule\nmodule\tKept' } });
    const tab = screen.getByRole('tab', { name: '변경점' });
    fireEvent.mouseDown(tab); // Radix Tabs activate on mousedown
    fireEvent.click(tab);
    const dialog = await screen.findByRole('dialog', { name: '저장하지 않은 입력을 버릴까요?' });
    expect((screen.getByLabelText('명세 TSV') as HTMLTextAreaElement).value).toContain('Kept');
    fireEvent.click(within(dialog).getByRole('button', { name: '계속 편집' }));
    expect(screen.queryByRole('dialog', { name: '저장하지 않은 입력을 버릴까요?' })).toBeNull();
    expect(window.location.search).not.toContain('tab=changes');
    expect((screen.getByLabelText('명세 TSV') as HTMLTextAreaElement).value).toContain('Kept');
    fireEvent.mouseDown(tab);
    fireEvent.click(tab);
    fireEvent.click(within(await screen.findByRole('dialog', { name: '저장하지 않은 입력을 버릴까요?' })).getByRole('button', { name: '버리고 이동' }));
    await waitFor(() => expect(window.location.search).toContain('tab=changes'));
    expect(screen.queryByLabelText('명세 TSV')).toBeNull();
  });

  // C6: an overlay write that keeps the published revision must still refresh the local Event table.
  it('reloads the event table after a same-revision write', async () => {
    const effective = (changeKind: 'added' | 'changed') => ok({
      ...spec, effective: true, softwareId: sw,
      modules: spec.modules.map(m => ({ ...m, parentModuleKey: m.parentModuleId ? 'ROBOT' : null, origin: 'revision' as const, changed: [], needsRevalidation: false })),
      events: spec.events.map(e => ({ ...e, moduleKey: 'ARM', origin: 'revision' as const, changed: [{ changeId: 'x', changeKind, targetKind: 'event' as const, targetKey: 'ARM/MOVE' }], needsRevalidation: false })),
      removed: [], stale: [],
    });
    result = effective('added');
    mount(`&software=${sw}&drawer=confirm&change=${change.id}`);
    await screen.findByRole('dialog', { name: '변경점 재검토 확인' });
    expect(await screen.findByText('추가', { exact: true })).toBeTruthy();
    result = effective('changed');
    fireEvent.click(within(screen.getByRole('dialog', { name: '변경점 재검토 확인' })).getByRole('button', { name: '확인' }));
    // The reload replaces the badge; '추가' can be gone a render before '변경' paints, so wait for both.
    await waitFor(() => {
      expect(screen.queryByText('추가', { exact: true })).toBeNull();
      expect(screen.getAllByText('변경', { exact: true }).length).toBeGreaterThan(0);
    });
  });

  // C8: a viewer must not get a button whose drawer never renders for them.
  it('keeps the replacement record as text for read-only viewers', async () => {
    extraChanges = [{ ...change, id: '00000007-0000-4000-8000-000000000009', needsRevalidation: false, retiredAt: '2026-11-01T09:00:00Z', retiredByChangeId: '00000007-0000-4000-8000-000000000002' }];
    allowed = false;
    mount('&tab=changes');
    await screen.findAllByText('ARM/MOVE');
    expect(screen.queryByRole('button', { name: /대체 기록/ })).toBeNull();
    expect(screen.getAllByText(/대체 기록: 00000007…/).length).toBeGreaterThan(0);
  });

  it.each(['ko', 'en'] as const)('uses shared list notation in revision history (%s)', async lang => {
    memoryLang(lang);
    vi.stubEnv('TZ', 'Asia/Seoul');
    revisions = [{ ...spec.revision, eventCount: spec.events.length }];
    mount('&tab=history');
    const history = await screen.findByRole('tabpanel', { name: lang === 'ko' ? 'Revision 이력' : 'Revision history' });
    // The publisher is a person label since rq12 Q47 («사용자 admin»: the lookup knows no name for the fixture id).
    const line = `${lang === 'ko' ? '사용자' : 'User'} admin · 2026-11-01 09:00`;
    expect(await within(history).findByText((_, node) => node?.tagName === 'P' && visibleText(node) === line)).toBeTruthy();
  });

  // UX C3: every dialog names its close button in the active language.
  it('localizes the publication dialog close name', async () => {
    memoryLang('en');
    mount('&drawer=draft&revision=' + rev);
    await screen.findByLabelText('Specification TSV');
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish specification?' });
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeTruthy();
  });
  it('localizes the change discard dialog close name', async () => {
    memoryLang('en');
    mount(`&tab=changes&drawer=retire&change=${change.id}`);
    const dialog = await screen.findByRole('dialog', { name: 'Retire or replace change' });
    fireEvent.click(within(dialog).getByLabelText('Replace with a new change for the same target'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const discard = await screen.findByRole('dialog', { name: 'Discard unsaved input?' });
    expect(within(discard).getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  // A2: hints, required marks and validation messages are wired to the fields they belong to.
  it('wires the TSV hint and required marks to their fields', async () => {
    mount('&drawer=draft&revision=' + rev);
    const input = await screen.findByLabelText('명세 TSV');
    const label = screen.getByLabelText('원본 문서· 필수');
    const version = screen.getByLabelText('문서 버전· 필수');
    expect(label.getAttribute('aria-required')).toBe('true');
    expect(version.getAttribute('aria-required')).toBe('true');
    for (const field of [label, version]) {
      const labelEl = (field as HTMLInputElement).labels?.[0];
      expect(labelEl).toBeDefined();
      const mark = within(labelEl as HTMLElement).getByText('· 필수', { exact: true });
      expect(mark.getAttribute('aria-hidden')).toBe('true');
      expect(within(labelEl as HTMLElement).queryByText('*')).toBeNull();
    }
    const hintId = input.getAttribute('aria-describedby')?.split(' ')[0] ?? '';
    expect(document.getElementById(hintId)?.textContent).toContain('kind: module / event / relation ·');
  });
  it('attaches server validation errors to the field that failed', async () => {
    saveInvalid = true;
    mount('&drawer=draft&revision=' + rev);
    const input = await screen.findByLabelText('명세 TSV');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    const error = (input.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)).find(el => el?.id.endsWith('-error'));
    expect(error?.textContent).toContain('형식');
    expect(error?.getAttribute('role')).toBeNull();
  });
  it('attaches JSON errors to the change field that failed', async () => {
    mount(`&tab=changes&drawer=add&change=${change.id}`);
    const target = await screen.findByLabelText('대상 (JSON)');
    fireEvent.change(target, { target: { value: 'not json' } });
    fireEvent.click(within(screen.getByRole('dialog', { name: '변경점 추가' })).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(target.getAttribute('aria-invalid')).toBe('true'));
    const error = (target.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)).find(el => el?.id.endsWith('-error'));
    expect(error?.textContent).toBeTruthy();
    expect(error?.getAttribute('role')).toBeNull();
  });
});

// rq12 Q47: the spec names people as the Item detail does (#3852): the found name, else «사용자 <id 앞 8자>», with the id as the title.
describe('people on the model spec', () => {
  const PUBLISHER = '0000000a-0000-4000-8000-000000000001', EARLIER = '0000000a-0000-4000-8000-000000000002';
  const AUTHOR = '0000000a-0000-4000-8000-000000000003', UNNAMED = 'bbbbbbbb-0000-4000-8000-000000000004';
  /** The person element of `scope` whose title is `id`, once its label is `text`. */
  const person = (scope: HTMLElement, id: string, text: string) => waitFor(() => expect(scope.querySelector(`[title="${id}"]`)?.textContent).toBe(text));

  it('names the publisher in the header and each publisher in the Revision history, and keeps — for a draft without one', async () => {
    people = { [PUBLISHER]: '한지우', [EARLIER]: '강민서' };
    result = ok({ ...spec, revision: { ...spec.revision, publishedBy: PUBLISHER } });
    revisions = [
      { ...spec.revision, id: '00000007-0000-4000-8000-000000000003', revisionNo: 2, state: 'draft', publishedAt: null, publishedBy: null, contentSha256: null, eventCount: 1, version: 1 },
      { ...spec.revision, publishedBy: EARLIER, eventCount: 1 },
    ];
    mount('&tab=history');
    const header = (await screen.findByText('발행자')).closest('dl')!;
    await person(header, PUBLISHER, '한지우');
    const history = await screen.findByRole('tabpanel', { name: 'Revision 이력' });
    await person(history, EARLIER, '강민서');
    expect(within(history).getByText('— · —')).toBeTruthy();
    // The id is never visible text; the header name (its own tab stop) is described by it through a hidden element (#3763 C7).
    for (const id of [PUBLISHER, EARLIER]) expect(visibleText(document.body)).not.toContain(id);
    const publisher = header.querySelector<HTMLElement>(`[title="${PUBLISHER}"]`)!;
    const description = document.getElementById(publisher.getAttribute('aria-describedby') ?? '');
    expect([description?.hidden, description?.textContent]).toEqual([true, PUBLISHER]);
  });

  it('names each change author, and one without a name as «사용자 xxxxxxxx», with the id as its title', async () => {
    people = { [AUTHOR]: '윤도현' };
    extraChanges = [{ ...change, id: '00000007-0000-4000-8000-000000000005', createdBy: AUTHOR }, { ...change, id: '00000007-0000-4000-8000-000000000006', createdBy: UNNAMED }];
    mount('&tab=changes');
    const changes = await screen.findByRole('region', { name: 'SW 순서별 변경점' });
    await person(changes, AUTHOR, '윤도현');
    await person(changes, UNNAMED, '사용자 bbbbbbbb');
    for (const id of [AUTHOR, UNNAMED]) expect(visibleText(changes)).not.toContain(id);
  });

  it('makes only each change author\'s first name a tab stop; repeats point at its id element (#3763)', async () => {
    people = { [AUTHOR]: '윤도현' };
    extraChanges = [AUTHOR, AUTHOR, UNNAMED].map((createdBy, index) => ({ ...change, id: `00000007-0000-4000-8000-00000000001${index}`, createdBy }));
    mount('&tab=changes');
    const changes = await screen.findByRole('region', { name: 'SW 순서별 변경점' });
    await person(changes, AUTHOR, '윤도현');
    const [first, ...repeats] = changes.querySelectorAll<HTMLElement>(`[title="${AUTHOR}"]`);
    expect(first?.getAttribute('tabindex')).toBe('0');
    expect(repeats.length).toBe(1);
    expect(repeats.every(name => !name.hasAttribute('tabindex') && name.getAttribute('aria-describedby') === first?.getAttribute('aria-describedby'))).toBe(true);
    expect(changes.querySelector(`[title="${UNNAMED}"]`)?.getAttribute('tabindex')).toBe('0');
  });
});
