import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, type ActionResponse, type ApiResponse, type FieldError, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { manifests } from '../../index';
import { MANAGE_PERMISSION, type ItemRow, type QuestSearchPage } from '../../endpoints';
import ImprovementDetail from '../ImprovementDetail';
import { CreateDrawer } from '../CreateDrawer';

type ActionAnswer = ActionResponse<unknown>;
type SentAction = { action: string; idempotencyKey: string; expectedVersion?: string; input: Record<string, unknown> };

const baseItem: ItemRow = {
  id: '13280000-0000-4000-8000-000000000001',
  itemNo: 1,
  problem: 'synthetic problem',
  action: 'initial action',
  actionDate: '2026-11-04',
  status: 'in_progress',
  assignee: null,
  quest: null,
  origin: { menuId: 'analysis', context: { scopeId: 'MEM', metricId: 'cycle-time', metricVersion: 'v1', selection: ['EQ01'] } },
  targets: [],
  effectResult: null,
  effectNote: null,
  effectCompareLink: null,
  dropReason: null,
  version: '1',
  createdAt: '2026-11-05T00:00:00Z',
  updatedAt: '2026-11-05T00:00:00Z',
  createdBy: 'admin',
  updatedBy: 'admin',
};

const analysis = {
  ...manifests[0]!,
  id: 'analysis',
  path: '/test/analysis',
  group: groupId('test'),
  primary: true,
  context: contextCapabilities({ time: 'apply' }),
  features: { ...manifests[0]!.features, savedView: false, compare: true },
  pageKeys: [],
  repeatedPageKeys: [],
  hiddenPageKeys: [],
  contextResetKeys: [],
  pageType: 'analysis' as const,
};

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'analysis' })],
  menus: [...manifests, analysis],
  groups: [
    { id: groupId('test'), label: { ko: '분석', en: 'Analysis' }, icon: manifests[0]!.icon, space: testSpace().id },
    { id: groupId('improvementItems'), label: { ko: '개선 아이템', en: 'Improvement items' }, icon: manifests[0]!.icon, space: null },
  ],
  permissions: [MANAGE_PERMISSION],
});

const ok = <T,>(data: T): ApiResponse<T> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'c' });
const answer = (outcome: ActionAnswer['outcome'], extra: Partial<ActionAnswer> = {}): ActionAnswer => ({
  outcome,
  data: null,
  version: null,
  fieldErrors: [],
  replayed: false,
  correlationId: 'c',
  ...extra,
});
const invalid = (...fieldErrors: FieldError[]) => answer('invalid', { fieldErrors });
const describedText = (el: HTMLElement) => (el.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' ');
const inLang = (lang: 'ko' | 'en') => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
};

function mountDetail(item: ItemRow = baseItem, overrides: Partial<PlatformAdapter> = {}) {
  window.history.replaceState(null, '', `/improvement-items/${item.id}?v=1&scopeId=MEM`);
  const session = testSession(['platform:view', MANAGE_PERMISSION]);
  const api = testAdapter({
    session: () => session,
    menuQuery: vi.fn(async r => ok(r.endpoint === 'improvement.itemDetail' ? item : { rows: [], total: 0 })),
    ...overrides,
  });
  render(<I18nProvider><PlatformProvider adapter={api} registry={registry}><ImprovementDetail /></PlatformProvider></I18nProvider>);
  return api;
}

function mountDrawer(children: ReactNode, overrides: Partial<PlatformAdapter> = {}) {
  window.history.replaceState(null, '', '/improvement-items?v=1&scopeId=MEM&view=all');
  const session = testSession(['platform:view', MANAGE_PERMISSION]);
  const api = testAdapter({
    session: () => session,
    menuQuery: vi.fn(async r => r.endpoint === 'improvement.questSearch'
      ? ok<QuestSearchPage>({ supported: true, items: [{ id: 'Q7', title: 'synthetic quest', status: 'Active' }], page: 0, hasMore: false })
      : ok({ rows: [], total: 0 })),
    ...overrides,
  });
  render(<I18nProvider><PlatformProvider adapter={api} registry={registry}>{children}</PlatformProvider></I18nProvider>);
  return api;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('CreateDrawer server field refusals (#4889)', () => {
  it('shows field guidance for problem and action, focuses the first in screen order, and clears only the edited field', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['action'], code: 'malformed' }, { path: ['problem'], code: 'too_long' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    const problem = await screen.findByLabelText('문제 · 필수');
    const action = screen.getByLabelText('조치');
    fireEvent.change(problem, { target: { value: 'problem text' } });
    fireEvent.change(action, { target: { value: 'action text' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(problem.getAttribute('aria-invalid')).toBe('true'));
    expect(action.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(problem)).toContain('500자');
    expect(describedText(action)).toContain('사용할 수 없는 문자');
    expect(document.activeElement === problem).toBe(true);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('too_long');
    expect(document.body.textContent).not.toContain('malformed');

    // Editing problem clears only problem; action keeps its error and focus does not jump.
    fireEvent.change(problem, { target: { value: 'shorter problem' } });
    expect(problem.getAttribute('aria-invalid')).toBeNull();
    expect(action.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement === problem).toBe(true);
  });

  it('opens a closed target editor first when targets or origin:required_or_target is refused and focuses the target key', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['targets'], code: 'too_many' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    expect(screen.queryByRole('textbox', { name: '외부 키' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    const keyInput = await screen.findByRole('textbox', { name: '외부 키' });
    await waitFor(() => expect(keyInput.getAttribute('aria-invalid')).toBe('true'));
    expect(describedText(keyInput)).toContain('50개');
    expect(document.activeElement === keyInput).toBe(true);
    expect(document.body.textContent).not.toContain('too_many');
  });

  it('places a single-target refusal on that target row and focuses its remove button', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['targets', '1', 'externalKey'], code: 'malformed' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1', 'EQ2'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    const eq2Remove = screen.getByRole('button', { name: '설비 · EQ2 제거' });
    await waitFor(() => expect(eq2Remove.getAttribute('aria-invalid')).toBe('true'));
    expect(describedText(eq2Remove)).toContain('사용할 수 없는 문자');
    expect(document.activeElement === eq2Remove).toBe(true);
    expect(screen.getByRole('button', { name: '설비 · EQ1 제거' }).getAttribute('aria-invalid')).toBeNull();

    // Removing the refused target clears its error.
    fireEvent.click(eq2Remove);
    expect(screen.queryByRole('button', { name: '설비 · EQ2 제거' })).toBeNull();
  });

  it('places a Quest refusal at the Quest section and clears it when the Quest is removed', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['questId'], code: 'too_long' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: /Q7/ }));
    fireEvent.change(screen.getByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    const questSection = screen.getByRole('region', { name: '과제(Quest)' });
    const removeQuest = within(questSection).getByRole('button', { name: '제거' });
    await waitFor(() => expect(removeQuest.getAttribute('aria-invalid')).toBe('true'));
    expect(describedText(removeQuest)).toContain('과제(Quest)');
    expect(document.activeElement === removeQuest).toBe(true);

    fireEvent.click(removeQuest);
    expect(within(questSection).queryByText(/너무 깁니다/)).toBeNull();
  });

  it('keeps the general notice for unmapped paths or unknown codes, and shows both when mixed', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['problem'], code: 'malformed' }, { path: ['assigneeId'], code: 'not_found' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    const problem = await screen.findByLabelText('문제 · 필수');
    fireEvent.change(problem, { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(problem.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement === problem).toBe(true);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('입력을 확인하거나 잠시 뒤 다시 시도하세요.');
    expect(document.body.textContent).not.toContain('assigneeId');
    expect(document.body.textContent).not.toContain('not_found');
  });

  it('speaks the alert once per attempt in English for field refusals', async () => {
    inLang('en');
    const menuAction = vi.fn(async () => invalid({ path: ['problem'], code: 'too_long' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    const problem = await screen.findByLabelText('Problem · Required');
    fireEvent.change(problem, { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const firstAlert = await screen.findByRole('alert');
    expect(problem.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(problem)).toContain('500 characters');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(firstAlert.isConnected).toBe(false));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});

describe('StatusMove server field refusals (#4889)', () => {
  it('shows field guidance in screen order on done (action before actionDate) and clears each on edit', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['actionDate'], code: 'malformed' }, { path: ['action'], code: 'too_long' }));
    mountDetail({ ...baseItem, status: 'in_progress' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '조치 완료' }));
    const dialog = await screen.findByRole('dialog');
    const action = within(dialog).getByLabelText('조치 · 필수');
    const date = within(dialog).getByLabelText('조치일 · 필수');
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

    await waitFor(() => expect(action.getAttribute('aria-invalid')).toBe('true'));
    expect(date.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(action)).toContain('2,000자');
    expect(describedText(date)).toContain('YYYY-MM-DD');
    expect(document.activeElement === action).toBe(true);
    expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
    expect(dialog.textContent).not.toContain('too_long');
    expect(dialog.textContent).not.toContain('malformed');

    fireEvent.change(action, { target: { value: 'updated action' } });
    expect(action.getAttribute('aria-invalid')).toBeNull();
    expect(date.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement === action).toBe(true);
  });

  it('shows effect.note and effect.compareLink refusals at their fields on verified', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['effect', 'compareLink'], code: 'malformed' }, { path: ['effect', 'note'], code: 'too_long' }));
    mountDetail({ ...baseItem, status: 'done' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '효과 확인에 이 비교 사용' }));
    fireEvent.click(screen.getByRole('button', { name: '효과 확인됨' }));
    const dialog = await screen.findByRole('dialog');
    const result = within(dialog).getByRole('combobox', { name: '효과 확인 결과 · 필수' });
    fireEvent.click(result);
    fireEvent.click(await screen.findByRole('option', { name: '효과 있음' }));
    // The list gives focus back to its box one task after it closed. Pressed before that, the refusal reads it as a move of the person.
    await waitFor(() => expect(document.activeElement === result).toBe(true));
    const note = within(dialog).getByLabelText('판단 메모');
    const compare = within(dialog).getByRole('checkbox', { name: '선택한 비교 링크 함께 저장' });
    const confirm = within(dialog).getByRole('button', { name: '상태 변경 확인' });
    confirm.focus();
    fireEvent.click(confirm);

    await waitFor(() => expect(note.getAttribute('aria-invalid')).toBe('true'));
    expect(compare.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(note)).toContain('2,000자');
    expect(describedText(compare)).toContain('비교 링크');
    expect(document.activeElement === note).toBe(true);

    fireEvent.click(compare);
    expect(compare.getAttribute('aria-invalid')).toBeNull();
    expect(note.getAttribute('aria-invalid')).toBe('true');
  });

  it('handles status:illegal_transition with a clear next step and no retry button', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['status'], code: 'illegal_transition' }));
    mountDetail({ ...baseItem, status: 'in_progress' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '조치 완료' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('현재 상태');
    expect(alert.textContent).not.toContain('illegal_transition');
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('keeps the general notice for a field not shown in this move (e.g. action on verified)', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['action'], code: 'required' }));
    mountDetail({ ...baseItem, status: 'done' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '효과 확인됨' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: '효과 확인 결과 · 필수' }));
    fireEvent.click(await screen.findByRole('option', { name: '효과 있음' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('입력을 확인하거나 잠시 뒤 다시 시도하세요.');
    expect(alert.textContent).not.toContain('required');
  });
});

describe('StatusMove sends only what is on the screen (#4889)', () => {
  const openMove = async (answers: Array<ActionAnswer | Promise<ActionAnswer>>, { item = { ...baseItem, status: 'open' as const, action: null }, subscribe, menuQuery }: { item?: ItemRow; subscribe?: PlatformAdapter['subscribe']; menuQuery?: PlatformAdapter['menuQuery'] } = {}) => {
    const queue = [...answers];
    const menuAction = vi.fn(async (_req: SentAction) => queue.length > 1 ? queue.shift()! : queue[0]!);
    const api = mountDetail(item, {
      menuAction: menuAction as unknown as PlatformAdapter['menuAction'],
      ...(subscribe ? { subscribe } : {}),
      ...(menuQuery ? { menuQuery } : {}),
    });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    const actionInput = within(dialog).getByLabelText('조치 · 필수') as HTMLTextAreaElement;
    fireEvent.change(actionInput, { target: { value: 'first repair' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    return { api, dialog, actionInput, menuAction, sent: (n: number) => menuAction.mock.calls[n]![0] };
  };

  it('after a failure, editing ends the old retry and confirm sends the new draft with a new key', async () => {
    const { dialog, actionInput, menuAction, sent } = await openMove([answer('error')]);
    await within(dialog).findByRole('button', { name: '다시 시도' });
    fireEvent.change(actionInput, { target: { value: 'edited repair' } });
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();
    // Editing back does not bring the ended retry back.
    fireEvent.change(actionInput, { target: { value: 'first repair' } });
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();

    fireEvent.change(actionInput, { target: { value: 'edited repair' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    expect(sent(1).input.action).toBe('edited repair');
    expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
  });

  it('«다시 시도» hands focus to confirm, which stays focusable via aria-disabled while saving', async () => {
    let settleSecond!: (v: ActionAnswer) => void;
    const { dialog, menuAction } = await openMove([answer('error'), new Promise<ActionAnswer>(r => { settleSecond = r; })]);
    const retryBtn = await within(dialog).findByRole('button', { name: '다시 시도' });
    retryBtn.focus();
    fireEvent.click(retryBtn);
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    const confirm = within(dialog).getByRole('button', { name: '저장 중…' }) as HTMLButtonElement;
    expect(document.activeElement === confirm).toBe(true);
    expect(confirm.disabled).toBe(false);
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { settleSecond(answer('error')); });
    expect(document.activeElement === within(dialog).getByRole('button', { name: '상태 변경 확인' })).toBe(true);
  });

  it('locks the dialog on unknown outcome, keeps lock on error/forbidden resend, and unlocks on invalid', async () => {
    const { dialog, actionInput, menuAction, sent } = await openMove([
      answer('unknown'),
      answer('error'),
      answer('forbidden'),
      invalid({ path: ['action'], code: 'too_long' }),
    ]);
    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');
    const confirm = within(dialog).getByRole('button', { name: '상태 변경 확인' }) as HTMLButtonElement;
    expect(actionInput.readOnly).toBe(true);
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(confirm);
    expect(menuAction).toHaveBeenCalledTimes(1);

    // Resend -> error proves nothing: lock and key stay.
    fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '상태 변경 확인' }).getAttribute('aria-busy')).toBeNull());
    expect(sent(1)).toEqual(sent(0));
    expect(actionInput.readOnly).toBe(true);
    expect(within(dialog).getByRole('alert').textContent).toContain('저장 여부를 확인하지 못했습니다');

    // Resend -> forbidden proves nothing: lock and key stay.
    fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '상태 변경 확인' }).getAttribute('aria-busy')).toBeNull());
    expect(sent(2)).toEqual(sent(0));
    expect(actionInput.readOnly).toBe(true);
    expect(within(dialog).getByRole('alert').textContent).toContain('저장 여부를 확인하지 못했습니다');

    // Resend -> invalid proves nothing was stored: unlocks and maps the field error.
    fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(actionInput.readOnly).toBe(false));
    expect(confirm.getAttribute('aria-disabled')).toBeNull();
    expect(actionInput.getAttribute('aria-invalid')).toBe('true');
  });

  it('asks with the unconfirmed-save question on close and reloads the item on the detail page after closing', async () => {
    let detailReads = 0;
    const updated: ItemRow = { ...baseItem, status: 'in_progress', action: 'first repair', version: '2' };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => {
      if (r.endpoint === 'improvement.itemDetail') {
        detailReads += 1;
        return ok(detailReads >= 2 ? updated : { ...baseItem, status: 'open' as const, action: null });
      }
      return ok({ rows: [], total: 0 });
    });
    const { dialog } = await openMove([answer('unknown')], { menuQuery });
    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');
    await waitFor(() => expect(detailReads).toBe(2));
    const readsBeforeClose = detailReads;

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(await screen.findByText('상태가 바뀌었는지 확인하지 못했습니다. 닫으면 최신 상태를 다시 불러옵니다.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '버리고 닫기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(detailReads).toBeGreaterThan(readsBeforeClose));
    expect(await screen.findByText('first repair')).toBeTruthy();
  });

  it('locks and expires when the session changes while a status move is in flight', async () => {
    const listeners = new Set<() => void>();
    let finish!: (v: ActionAnswer) => void;
    const menuAction = vi.fn(() => new Promise<ActionAnswer>(r => { finish = r; }));
    mountDetail({ ...baseItem, status: 'open', action: null }, {
      menuAction: menuAction as unknown as PlatformAdapter['menuAction'],
      subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
    });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    const actionInput = within(dialog).getByLabelText('조치 · 필수') as HTMLTextAreaElement;
    fireEvent.change(actionInput, { target: { value: 'first repair' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(1));
    act(() => { listeners.forEach(l => l()); });
    await act(async () => { finish(answer('error')); });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('저장 여부를 확인하지 못했습니다');
    expect(actionInput.readOnly).toBe(true);
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('keeps the conflict path working: draft stays and nothing old is sent after reviewing the latest item', async () => {
    let current: ItemRow = { ...baseItem, status: 'open', action: null, version: '1' };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => ok(r.endpoint === 'improvement.itemDetail' ? current : { rows: [], total: 0 }));
    const { dialog, actionInput, menuAction, sent } = await openMove(
      [answer('conflict', { version: '2' }), answer('ok', { data: { version: '3' }, version: '3' })],
      { item: current, menuQuery },
    );
    await within(dialog).findByRole('button', { name: '최신 내용 확인' });
    current = { ...current, problem: 'updated problem', version: '2' };
    fireEvent.click(within(dialog).getByRole('button', { name: '최신 내용 확인' }));
    await within(dialog).findByText('updated problem');
    expect(actionInput.value).toBe('first repair');
    expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    expect(sent(1).expectedVersion).toBe('2');
    expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
  });
});

describe('StatusMove fits a low window (#4889)', () => {
  it('caps dialog height, scrolls only the fields with focus-ring padding, and places the failure notice outside the scroll area directly above the footer', async () => {
    const menuAction = vi.fn(async () => answer('error'));
    mountDetail({ ...baseItem, status: 'in_progress' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '조치 완료' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    const alert = await within(dialog).findByRole('alert');

    // DialogContent has height limit and flex-col layout.
    expect(dialog.classList.contains('flex')).toBe(true);
    expect(dialog.classList.contains('flex-col')).toBe(true);
    expect(dialog.classList.contains('max-h-11/12')).toBe(true);

    const form = alert.closest('form')!;
    const action = within(dialog).getByLabelText('조치 · 필수');
    const fieldArea = [...form.children].find(part => part.contains(action))!;
    const notice = [...form.children].find(part => part.contains(alert))!;
    const footer = within(dialog).getByRole('button', { name: '상태 변경 확인' }).parentElement!;

    expect(fieldArea.classList.contains('min-h-0')).toBe(true);
    expect(fieldArea.classList.contains('overflow-y-auto')).toBe(true);
    expect(fieldArea.classList.contains('px-1')).toBe(true);
    expect(fieldArea.classList.contains('py-1')).toBe(true);
    expect(fieldArea.classList.contains('-mx-1')).toBe(true);
    expect(fieldArea.contains(alert)).toBe(false);
    expect(notice.classList.contains('overflow-y-auto')).toBe(true);
    expect(notice.classList.contains('min-h-0')).toBe(true);
    expect(notice.classList.contains('max-h-1/2')).toBe(true);
    expect(notice.nextElementSibling === footer).toBe(true);
    expect(footer.classList.contains('shrink-0')).toBe(true);
  });
});

describe('W-4889-FIX regressions (C3-C13)', () => {
  it('C3: keeps an unconfirmed notice above status buttons after close, reloads on demand for a late commit, and moves focus on dismiss', async () => {
    let detailReads = 0;
    const oldItem: ItemRow = { ...baseItem, status: 'open', action: null, version: '1' };
    const committed: ItemRow = { ...baseItem, status: 'in_progress', action: 'late repair', version: '2' };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => {
      if (r.endpoint === 'improvement.itemDetail') {
        detailReads += 1;
        // First three reads (initial mount, Kernel invalidation after unknown, close refetch) all see the old state;
        // the commit lands afterwards and is seen when the user presses the reload button.
        return ok(detailReads >= 4 ? committed : oldItem);
      }
      return ok({ rows: [], total: 0 });
    });
    const menuAction = vi.fn(async () => answer('unknown'));
    mountDetail(oldItem, { menuAction, menuQuery });

    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('조치 · 필수'), { target: { value: 'late repair' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Notice stays above status buttons and still shows old status until reloaded again.
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('상태가 바뀌었는지 확인하지 못했습니다');
    const reloadBtn = within(alert).getByRole('button', { name: '최신 상태 다시 불러오기' });
    expect(screen.queryByText('late repair')).toBeNull();

    // Pressing the reload button fetches again and shows the late-committed status, while keeping the notice so it can be pressed again.
    fireEvent.click(reloadBtn);
    expect(await screen.findByText('late repair')).toBeTruthy();
    expect(within(screen.getByRole('alert')).getByRole('button', { name: '최신 상태 다시 불러오기' })).toBeTruthy();

    // Dismissing with focus moves focus to the first status button.
    const dismissBtn = within(screen.getByRole('alert')).getByRole('button', { name: '닫기' });
    dismissBtn.focus();
    fireEvent.click(dismissBtn);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement === screen.getByRole('button', { name: '조치 완료' })).toBe(true);
  });

  it('C3: clears the unconfirmed detail notice when a status dialog is opened again', async () => {
    const oldItem: ItemRow = { ...baseItem, status: 'open', action: null, version: '1' };
    const menuAction = vi.fn(async () => answer('unknown'));
    mountDetail(oldItem, { menuAction });

    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('조치 · 필수'), { target: { value: 'repair' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: '조치 중' }));
    await screen.findByRole('dialog');
    expect(screen.queryByText('상태가 바뀌었는지 확인하지 못했습니다')).toBeNull();
  });

  it('C4: keeps MoveDialog, its lock, and its retry intact when a background detail re-read fails', async () => {
    let detailReads = 0;
    const oldItem: ItemRow = { ...baseItem, status: 'open', action: null, version: '1' };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => {
      if (r.endpoint === 'improvement.itemDetail') {
        detailReads += 1;
        if (detailReads >= 2) return { outcome: 'error' as const, data: null, assessments: [], trust: null, correlationId: 'e' };
        return ok(oldItem);
      }
      return ok({ rows: [], total: 0 });
    });
    const answers = [answer('unknown'), answer('ok', { data: { version: '2' }, version: '2' })];
    const menuAction = vi.fn(async (_req: SentAction) => answers.shift()!);
    mountDetail(oldItem, { menuAction: menuAction as unknown as PlatformAdapter['menuAction'], menuQuery });

    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    const actionInput = within(dialog).getByLabelText('조치 · 필수') as HTMLTextAreaElement;
    fireEvent.change(actionInput, { target: { value: 'keep me' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');
    await waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(2));

    // Even though QueryView received an error on the background re-read, the dialog stays open, locked, with the same draft and retry.
    expect(within(dialog).getByLabelText('조치 · 필수') === actionInput).toBe(true);
    expect(actionInput.value).toBe('keep me');
    expect(actionInput.readOnly).toBe(true);
    const retryBtn = within(dialog).getByRole('button', { name: '다시 시도' });
    fireEvent.click(retryBtn);
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    expect(menuAction.mock.calls[1]![0].idempotencyKey).toBe(menuAction.mock.calls[0]![0].idempotencyKey);
  });

  it('C5: keys target errors by kind+externalKey so replacing a target drops its error without shifting onto other targets', async () => {
    const menuAction = vi.fn(async () => invalid(
      { path: ['targets', '0', 'displayName'], code: 'malformed' },
      { path: ['targets', '1', 'externalKey'], code: 'too_long' },
    ));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1', 'EQ2'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    const eq1Remove = screen.getByRole('button', { name: '설비 · EQ1 제거' });
    const eq2Remove = screen.getByRole('button', { name: '설비 · EQ2 제거' });
    await waitFor(() => expect(eq1Remove.getAttribute('aria-invalid')).toBe('true'));
    expect(eq2Remove.getAttribute('aria-invalid')).toBe('true');

    // Open target editor and replace EQ1 (same kind + externalKey, clean displayName).
    fireEvent.click(screen.getByRole('button', { name: /대상 · 2/ }));
    fireEvent.change(screen.getByLabelText('외부 키'), { target: { value: 'EQ1' } });
    fireEvent.change(screen.getByLabelText('표시 이름'), { target: { value: 'EQ1-clean' } });
    fireEvent.click(screen.getByRole('button', { name: '대상 추가' }));

    // EQ1's error is gone; EQ2 keeps its own error (too_long), not EQ1's malformed error.
    const newEq1Remove = screen.getByRole('button', { name: '설비 · EQ1-clean · EQ1 제거' });
    const keptEq2Remove = screen.getByRole('button', { name: '설비 · EQ2 제거' });
    expect(newEq1Remove.getAttribute('aria-invalid')).toBeNull();
    expect(keptEq2Remove.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(keptEq2Remove)).toContain('200자');
  });

  it('C6: does not steal focus when the user moved focus while CreateDrawer save was in flight', async () => {
    let settle!: (v: ActionAnswer) => void;
    const menuAction = vi.fn(() => new Promise<ActionAnswer>(r => { settle = r; }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    const problem = await screen.findByLabelText('문제 · 필수');
    const action = screen.getByLabelText('조치');
    fireEvent.change(problem, { target: { value: 'problem' } });
    const saveBtn = screen.getByRole('button', { name: '저장' });
    saveBtn.focus();
    fireEvent.click(saveBtn);
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(1));

    // User moves focus to action before the response lands.
    action.focus();
    expect(document.activeElement === action).toBe(true);
    await act(async () => { settle(invalid({ path: ['problem'], code: 'too_long' })); });

    await waitFor(() => expect(problem.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement === action).toBe(true);
  });

  it('C6: does not steal focus when the user moved focus while StatusMove save was in flight', async () => {
    let settle!: (v: ActionAnswer) => void;
    const menuAction = vi.fn(() => new Promise<ActionAnswer>(r => { settle = r; }));
    mountDetail({ ...baseItem, status: 'in_progress' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '조치 완료' }));
    const dialog = await screen.findByRole('dialog');
    const action = within(dialog).getByLabelText('조치 · 필수');
    const date = within(dialog).getByLabelText('조치일 · 필수');
    const confirm = within(dialog).getByRole('button', { name: '상태 변경 확인' });
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(1));

    // User moves focus to date before the response lands.
    date.focus();
    expect(document.activeElement === date).toBe(true);
    await act(async () => { settle(invalid({ path: ['action'], code: 'too_long' })); });

    await waitFor(() => expect(action.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement === date).toBe(true);
  });

  it('C7: keeps the sent comparison checkbox visible while locked even if a background re-read changes actionDate', async () => {
    let detailReads = 0;
    const doneItem: ItemRow = { ...baseItem, status: 'done', actionDate: '2026-11-04', version: '1' };
    const changedDate: ItemRow = { ...doneItem, actionDate: '2026-11-10', version: '2' };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => {
      if (r.endpoint === 'improvement.itemDetail') {
        detailReads += 1;
        return ok(detailReads >= 2 ? changedDate : doneItem);
      }
      return ok({ rows: [], total: 0 });
    });
    const menuAction = vi.fn(async () => answer('unknown'));
    mountDetail(doneItem, { menuAction, menuQuery });

    fireEvent.click(await screen.findByRole('button', { name: '효과 확인에 이 비교 사용' }));
    fireEvent.click(screen.getByRole('button', { name: '효과 확인됨' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: '효과 확인 결과 · 필수' }));
    fireEvent.click(await screen.findByRole('option', { name: '효과 있음' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');
    await waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(2));
    // Checkbox stays visible and checked while the locked dialog is open.
    const checkbox = within(dialog).getByRole('checkbox', { name: '선택한 비교 링크 함께 저장' });
    expect(checkbox.getAttribute('data-state')).toBe('checked');
    expect(checkbox.getAttribute('aria-disabled')).toBe('true');
  });

  it('C8: toggling the comparison checkbox marks the dialog dirty, while a background re-read does not', async () => {
    let current: ItemRow = { ...baseItem, status: 'done', action: 'before', version: '1' };
    const listeners = new Set<() => void>();
    const menuQuery = vi.fn(async (r: { endpoint: string }) => ok(r.endpoint === 'improvement.itemDetail' ? current : { rows: [], total: 0 }));
    mountDetail(current, { menuQuery, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; } });
    fireEvent.click(await screen.findByRole('button', { name: '효과 확인에 이 비교 사용' }));
    fireEvent.click(screen.getByRole('button', { name: '효과 확인됨' }));
    const dialog = await screen.findByRole('dialog');

    // A background re-read that changes action/actionDate does not make the untouched dialog dirty.
    current = { ...current, action: 'changed in background', actionDate: '2026-11-12', version: '2' };
    act(() => { listeners.forEach(l => l()); });
    await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(4));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Reopen and toggle only the comparison checkbox: now closing prompts.
    fireEvent.click(screen.getByRole('button', { name: '효과 확인에 이 비교 사용' }));
    fireEvent.click(screen.getByRole('button', { name: '효과 확인됨' }));
    const reopened = await screen.findByRole('dialog');
    fireEvent.click(within(reopened).getByRole('checkbox', { name: '선택한 비교 링크 함께 저장' }));
    fireEvent.keyDown(reopened, { key: 'Escape' });
    expect(await screen.findByText('작성 중인 내용을 버릴까요?')).toBeTruthy();
  });

  it('C9: keeps confirm focusable during conflict so «최신 내용 확인» hands focus on, and shows illegalTransition if the new status disallows the move', async () => {
    let current: ItemRow = { ...baseItem, status: 'in_progress', version: '1' };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => ok(r.endpoint === 'improvement.itemDetail' ? current : { rows: [], total: 0 }));
    const menuAction = vi.fn(async () => answer('conflict', { version: '2' }));
    mountDetail(current, { menuAction, menuQuery });

    fireEvent.click(await screen.findByRole('button', { name: '조치 완료' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    const reloadBtn = await within(dialog).findByRole('button', { name: '최신 내용 확인' });
    const confirm = within(dialog).getByRole('button', { name: '상태 변경 확인' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    expect(confirm.getAttribute('aria-disabled')).toBe('true');

    // New version is already `done`, so moving to `done` is illegal.
    current = { ...current, status: 'done', version: '2' };
    reloadBtn.focus();
    fireEvent.click(reloadBtn);

    await waitFor(() => expect(within(dialog).queryByRole('button', { name: '최신 내용 확인' })).toBeNull());
    expect(document.activeElement === confirm).toBe(true);
    expect(within(dialog).getByRole('alert').textContent).toContain('현재 상태에서는 이 변경을 진행할 수 없습니다.');
  });

  it('C10: removing a refused target moves focus to the next target remove button, or to the target key input when last', async () => {
    const menuAction = vi.fn(async () => invalid(
      { path: ['targets', '0', 'externalKey'], code: 'malformed' },
      { path: ['targets', '1', 'externalKey'], code: 'malformed' },
    ));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1', 'EQ2'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    const eq1Remove = screen.getByRole('button', { name: '설비 · EQ1 제거' });
    await waitFor(() => expect(document.activeElement === eq1Remove).toBe(true));

    // Removing first target moves focus to the next target's remove button (EQ2).
    fireEvent.click(eq1Remove);
    const eq2Remove = screen.getByRole('button', { name: '설비 · EQ2 제거' });
    await waitFor(() => expect(document.activeElement === eq2Remove).toBe(true));

    // Removing the last target opens the target editor and moves focus to the external key input.
    fireEvent.click(eq2Remove);
    const keyInput = await screen.findByRole('textbox', { name: '외부 키' });
    await waitFor(() => expect(document.activeElement === keyInput).toBe(true));
  });

  it('C10: removing a refused Quest moves focus to the search input or direct ID input', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['questId'], code: 'too_long' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: /Q7/ }));
    fireEvent.change(screen.getByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    const questSection = screen.getByRole('region', { name: '과제(Quest)' });
    const removeQuest = within(questSection).getByRole('button', { name: '제거' });
    await waitFor(() => expect(document.activeElement === removeQuest).toBe(true));

    fireEvent.click(removeQuest);
    const searchInput = within(questSection).getByRole('searchbox', { name: '과제(Quest) 제목 또는 ID 검색' });
    expect(document.activeElement === searchInput).toBe(true);

    // Direct ID mode: removing a refused Quest moves focus to the direct ID input.
    fireEvent.click(within(questSection).getByRole('button', { name: /Q7/ }));
    fireEvent.click(within(questSection).getByRole('button', { name: '과제(Quest) ID 직접 입력' }));
    const saveBtn = screen.getByRole('button', { name: '저장' });
    saveBtn.focus();
    fireEvent.click(saveBtn);
    const removeAgain = within(questSection).getByRole('button', { name: '제거' });
    await waitFor(() => expect(document.activeElement === removeAgain).toBe(true));
    fireEvent.click(removeAgain);
    const idInput = within(questSection).getByLabelText('과제(Quest) ID 직접 입력');
    expect(document.activeElement === idInput).toBe(true);
  });

  it('C13: editing the last marked field clears a fields-only notice without a new alert, while a general notice stays', async () => {
    const answers = [
      invalid({ path: ['problem'], code: 'too_long' }),
      invalid({ path: ['problem'], code: 'too_long' }, { path: ['assigneeId'], code: 'not_found' }),
    ];
    const menuAction = vi.fn(async () => answers.shift()!);
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    const problem = await screen.findByLabelText('문제 · 필수');
    fireEvent.change(problem, { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await screen.findByText('표시된 입력을 수정한 뒤 다시 시도하세요.');
    fireEvent.change(problem, { target: { value: 'fixed problem' } });
    expect(screen.queryByRole('alert')).toBeNull();

    // Mixed (field + general): editing problem keeps the general notice and does not remount the alert.
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const mixedAlert = await screen.findByRole('alert');
    expect(mixedAlert.textContent).toContain('입력을 확인하거나 잠시 뒤 다시 시도하세요.');
    fireEvent.change(problem, { target: { value: 'fixed again' } });
    expect(screen.getByRole('alert') === mixedAlert).toBe(true);
  });

  it('C13: in StatusMove, editing the last marked field clears a fields-only notice without a new alert', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['actionDate'], code: 'malformed' }));
    mountDetail({ ...baseItem, status: 'in_progress' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '조치 완료' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

    await within(dialog).findByText('표시된 입력을 수정한 뒤 다시 시도하세요.');
    fireEvent.change(within(dialog).getByLabelText('조치일 · 필수'), { target: { value: '2026-11-06' } });
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('speaks only one alert when one answer carries both origin.context:too_long and another refusal', async () => {
    const menuAction = vi.fn(async () => invalid(
      { path: ['origin', 'context'], code: 'too_long' },
      { path: ['problem'], code: 'too_long' },
    ));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    const problem = await screen.findByLabelText('문제 · 필수');
    fireEvent.change(problem, { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(problem.getAttribute('aria-invalid')).toBe('true'));
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toContain('8KiB');
    expect(alerts[0]!.textContent).toContain('표시된 입력을 수정한 뒤 다시 시도하세요.');
  });
});

describe('W-4889-FIX2 regressions (R1-R3)', () => {
  it('R1: keeps the unconfirmed notice with both buttons while detail read is loading or failed, and preserves focus on reload across failed and successful rereads', async () => {
    let detailReads = 0;
    let resolvePending!: (v: ApiResponse<ItemRow | null>) => void;
    const oldItem: ItemRow = { ...baseItem, status: 'open', action: null, version: '1' };
    const committed: ItemRow = { ...baseItem, status: 'in_progress', action: 'late repair', version: '2' };
    const failResp: ApiResponse<ItemRow | null> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'e' };
    const menuQuery = vi.fn((r: { endpoint: string }) => {
      if (r.endpoint !== 'improvement.itemDetail') return Promise.resolve(ok({ rows: [], total: 0 }));
      detailReads += 1;
      if (detailReads === 1) return Promise.resolve(ok(oldItem));
      if (detailReads === 2) return Promise.resolve(failResp);
      if (detailReads === 3) return new Promise<ApiResponse<ItemRow | null>>(resolve => { resolvePending = resolve; });
      if (detailReads === 4) return Promise.resolve(failResp);
      return Promise.resolve(ok(committed));
    });
    const menuAction = vi.fn(async () => answer('unknown'));
    mountDetail(oldItem, { menuAction, menuQuery });

    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('조치 · 필수'), { target: { value: 'late repair' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');
    await waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(2));

    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(detailReads).toBe(3));

    // While the close reread is still pending, the notice stays with both buttons.
    const heading = await screen.findByText('상태가 바뀌었는지 확인하지 못했습니다');
    const notice = heading.closest('[role="alert"]') as HTMLElement;
    expect(notice).toBeTruthy();
    const reloadBtn = within(notice).getByRole('button', { name: '최신 상태 다시 불러오기' });
    expect(within(notice).getByRole('button', { name: '닫기' })).toBeTruthy();

    // When the close reread fails, the same notice and buttons stay.
    await act(async () => { resolvePending(failResp); });
    expect(within(notice).getByRole('button', { name: '최신 상태 다시 불러오기' }) === reloadBtn).toBe(true);
    expect(within(notice).getByRole('button', { name: '닫기' })).toBeTruthy();

    // Pressing reload with focus keeps focus on the same button when the reread fails...
    reloadBtn.focus();
    expect(document.activeElement === reloadBtn).toBe(true);
    fireEvent.click(reloadBtn);
    await waitFor(() => expect(detailReads).toBe(4));
    expect(document.activeElement === reloadBtn).toBe(true);

    // ...and when the next reread succeeds.
    fireEvent.click(reloadBtn);
    expect(await screen.findByText('late repair')).toBeTruthy();
    expect(document.activeElement === reloadBtn).toBe(true);
  });

  it('R1: moves focus to the page content fallback when dismissing the unconfirmed notice during a failed detail read', async () => {
    let detailReads = 0;
    const oldItem: ItemRow = { ...baseItem, status: 'open', action: null, version: '1' };
    const failResp: ApiResponse<ItemRow | null> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'e' };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => {
      if (r.endpoint !== 'improvement.itemDetail') return ok({ rows: [], total: 0 });
      detailReads += 1;
      return detailReads === 1 ? ok(oldItem) : failResp;
    });
    const menuAction = vi.fn(async () => answer('unknown'));
    mountDetail(oldItem, { menuAction, menuQuery });

    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('조치 · 필수'), { target: { value: 'late repair' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const heading = await screen.findByText('상태가 바뀌었는지 확인하지 못했습니다');
    const notice = heading.closest('[role="alert"]') as HTMLElement;
    expect(screen.queryByRole('button', { name: '조치 중' })).toBeNull();

    const dismissBtn = within(notice).getByRole('button', { name: '닫기' });
    dismissBtn.focus();
    fireEvent.click(dismissBtn);
    expect(screen.queryByText('상태가 바뀌었는지 확인하지 못했습니다')).toBeNull();
    const pageContent = document.querySelector('[data-platform-page-content]');
    expect(pageContent).toBeTruthy();
    expect(document.activeElement === pageContent).toBe(true);
  });

  it('R2: drops the comparison link and checkbox for a new request after a restricted detail reread, while keeping the locked sent request intact', async () => {
    let detailReads = 0;
    const doneItem: ItemRow = { ...baseItem, status: 'done', actionDate: '2026-11-04', version: '1' };
    const restrictedSameVersion: ItemRow = {
      ...doneItem,
      restricted: true,
      origin: { menuId: 'analysis', context: {}, restricted: true },
      targets: [],
    };
    const menuQuery = vi.fn(async (r: { endpoint: string }) => {
      if (r.endpoint !== 'improvement.itemDetail') return ok({ rows: [], total: 0 });
      detailReads += 1;
      return ok(detailReads >= 2 ? restrictedSameVersion : doneItem);
    });
    const answers = [
      answer('unknown'),
      invalid({ path: ['effect', 'note'], code: 'malformed' }),
      answer('ok', { data: { version: '2' }, version: '2' }),
    ];
    const menuAction = vi.fn(async (_req: SentAction) => answers.shift()!);
    mountDetail(doneItem, { menuAction: menuAction as unknown as PlatformAdapter['menuAction'], menuQuery });

    fireEvent.click(await screen.findByRole('button', { name: '효과 확인에 이 비교 사용' }));
    fireEvent.click(screen.getByRole('button', { name: '효과 확인됨' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('combobox', { name: '효과 확인 결과 · 필수' }));
    fireEvent.click(await screen.findByRole('option', { name: '효과 있음' }));
    fireEvent.change(within(dialog).getByLabelText('판단 메모'), { target: { value: 'bad note' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

    await within(dialog).findByText('저장 여부를 확인하지 못했습니다');
    await waitFor(() => expect(detailReads).toBeGreaterThanOrEqual(2));
    // Wait until the restricted detail has rendered in the background.
    await waitFor(() => expect(screen.getAllByText(/접근 범위 밖/).length).toBeGreaterThan(0));

    // While still locked, the already-sent request keeps its checkbox display and resend payload.
    const lockedCheckbox = within(dialog).getByRole('checkbox', { name: '선택한 비교 링크 함께 저장' });
    expect(lockedCheckbox.getAttribute('data-state')).toBe('checked');
    expect(lockedCheckbox.getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    expect(menuAction.mock.calls[1]![0].idempotencyKey).toBe(menuAction.mock.calls[0]![0].idempotencyKey);
    expect((menuAction.mock.calls[1]![0].input.effect as Record<string, unknown>).compareLink).toBeTruthy();

    // After the field refusal unlocks the dialog, the checkbox no longer claims the link will be sent...
    const note = within(dialog).getByLabelText('판단 메모');
    await waitFor(() => expect(note.getAttribute('aria-invalid')).toBe('true'));
    expect(within(dialog).queryByRole('checkbox', { name: '선택한 비교 링크 함께 저장' })).toBeNull();

    // ...and fixing the note sends a new request without compareLink.
    fireEvent.change(note, { target: { value: 'clean note' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(3));
    const thirdEffect = menuAction.mock.calls[2]![0].input.effect as Record<string, unknown>;
    expect(thirdEffect.result).toBe('effective');
    expect(thirdEffect.note).toBe('clean note');
    expect(thirdEffect.compareLink).toBeUndefined();
  });

  it('R2: a plain failed or pending detail reread leaves the open verify dialog comparison checkbox and payload unchanged', async () => {
    let detailReads = 0;
    let resolvePending!: (v: ApiResponse<ItemRow | null>) => void;
    const doneItem: ItemRow = { ...baseItem, status: 'done', actionDate: '2026-11-04', version: '1' };
    const failResp: ApiResponse<ItemRow | null> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'e' };
    const listeners = new Set<() => void>();
    const menuQuery = vi.fn((r: { endpoint: string }) => {
      if (r.endpoint !== 'improvement.itemDetail') return Promise.resolve(ok({ rows: [], total: 0 }));
      detailReads += 1;
      if (detailReads === 1) return Promise.resolve(ok(doneItem));
      return new Promise<ApiResponse<ItemRow | null>>(resolve => { resolvePending = resolve; });
    });
    const menuAction = vi.fn(async (_req: SentAction) => answer('ok', { data: { version: '2' }, version: '2' }));
    mountDetail(doneItem, {
      menuAction: menuAction as unknown as PlatformAdapter['menuAction'],
      menuQuery,
      subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
    });

    fireEvent.click(await screen.findByRole('button', { name: '효과 확인에 이 비교 사용' }));
    fireEvent.click(screen.getByRole('button', { name: '효과 확인됨' }));
    const dialog = await screen.findByRole('dialog');

    // Trigger a pending background reread.
    act(() => { listeners.forEach(l => l()); });
    await waitFor(() => expect(detailReads).toBe(2));
    expect(within(dialog).getByRole('checkbox', { name: '선택한 비교 링크 함께 저장' }).getAttribute('data-state')).toBe('checked');

    // Fail the background reread.
    await act(async () => { resolvePending(failResp); });
    expect(within(dialog).getByRole('checkbox', { name: '선택한 비교 링크 함께 저장' }).getAttribute('data-state')).toBe('checked');

    // A new request still carries the comparison link.
    fireEvent.click(within(dialog).getByRole('combobox', { name: '효과 확인 결과 · 필수' }));
    fireEvent.click(await screen.findByRole('option', { name: '효과 있음' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(1));
    expect((menuAction.mock.calls[0]![0].input.effect as Record<string, unknown>).compareLink).toBeTruthy();
  });

  it('R3: re-adding a target with the same kind, key and trimmed display name keeps its row error and notice, while a changed name clears them', async () => {
    const menuAction = vi.fn(async () => invalid({ path: ['targets', '0', 'displayName'], code: 'malformed' }));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    const eq1Remove = screen.getByRole('button', { name: '설비 · EQ1 제거' });
    await waitFor(() => expect(eq1Remove.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByRole('alert').textContent).toContain('표시된 입력을 수정한 뒤 다시 시도하세요.');

    // Re-add the exact same target (with surrounding whitespace that trims to the same values).
    fireEvent.click(screen.getByRole('button', { name: /대상 · 1/ }));
    fireEvent.change(screen.getByLabelText('외부 키'), { target: { value: '  EQ1  ' } });
    fireEvent.change(screen.getByLabelText('표시 이름'), { target: { value: '  EQ1  ' } });
    fireEvent.click(screen.getByRole('button', { name: '대상 추가' }));

    expect(screen.getByRole('button', { name: '설비 · EQ1 제거' }).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toContain('표시된 입력을 수정한 뒤 다시 시도하세요.');

    // Now re-add with a changed display name: both row error and fields-only notice clear.
    fireEvent.change(screen.getByLabelText('외부 키'), { target: { value: 'EQ1' } });
    fireEvent.change(screen.getByLabelText('표시 이름'), { target: { value: 'EQ1-clean' } });
    fireEvent.click(screen.getByRole('button', { name: '대상 추가' }));

    expect(screen.getByRole('button', { name: '설비 · EQ1-clean · EQ1 제거' }).getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('failure notice colour is the same in both windows (#4889)', () => {
  const toneOf = async (title: string) => (await screen.findByText(title)).closest('[data-tone]')?.getAttribute('data-tone');
  it.each([
    ['invalid', '저장하지 못했습니다', 'red'],
    ['unknown', '저장 여부를 확인하지 못했습니다', 'amber'],
  ] as const)('%s answer', async (outcome, title, tone) => {
    const menuAction = vi.fn(async () => outcome === 'invalid' ? invalid({ path: ['action'], code: 'malformed' }) : answer('unknown'));
    mountDrawer(<CreateDrawer origin={{ menuId: 'analysis', context: { selection: ['EQ1'] } }} onClose={() => {}} />, { menuAction });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem text' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(await toneOf(title)).toBe(tone);
    cleanup();

    mountDetail({ ...baseItem, status: 'open' }, { menuAction });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '상태 변경 확인' }));
    expect(await toneOf(title)).toBe(tone);
  });
  it.each(['error', 'thrown'] as const)('says that the latest item could not be read, not that a save failed, when the reload after a conflict ends in %s', async how => {
    let reload = false;
    const menuQuery = vi.fn(async (r: { endpoint: string }) => {
      if (r.endpoint !== 'improvement.itemDetail') return ok({ rows: [], total: 0 });
      if (!reload) return ok({ ...baseItem, status: 'open' });
      if (how === 'thrown') throw new Error('synthetic');
      return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'c' };
    });
    mountDetail({ ...baseItem, status: 'open' }, { menuQuery: menuQuery as unknown as PlatformAdapter['menuQuery'], menuAction: vi.fn(async () => answer('conflict')) });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    const action = within(dialog).getByLabelText('조치 · 필수') as HTMLTextAreaElement;
    fireEvent.change(action, { target: { value: 'my draft' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    const again = await within(dialog).findByRole('button', { name: '최신 내용 확인' });
    reload = true;
    fireEvent.click(again);

    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('최신 내용을 불러오지 못했습니다'));
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('다른 사람이 먼저 고쳤');
    expect(alert.textContent).not.toContain('저장하지 못했습니다');
    expect(alert.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('amber');
    expect(action.value).toBe('my draft');
    expect((within(dialog).getByRole('button', { name: '최신 내용 확인' }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(dialog).getByRole('button', { name: '상태 변경 확인' }).getAttribute('aria-disabled')).toBe('true');
  });
  it('keeps a version conflict amber: nothing failed, the item changed first', async () => {
    mountDetail({ ...baseItem, status: 'open' }, { menuAction: vi.fn(async () => answer('conflict')) });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('amber');
  });
});
