import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, type ActionResponse, type ApiResponse, type FieldError, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { manifests } from '../index';
import { MANAGE_PERMISSION, type ItemRow, type QuestSearchPage } from '../endpoints';
import ImprovementDetail from './ImprovementDetail';
import { CreateDrawer } from './CreateDrawer';
import { StatusMoves } from './StatusMove';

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
    fireEvent.click(within(dialog).getByRole('combobox', { name: '효과 확인 결과 · 필수' }));
    fireEvent.click(await screen.findByRole('option', { name: '효과 있음' }));
    const note = within(dialog).getByLabelText('판단 메모');
    const compare = within(dialog).getByRole('checkbox', { name: '선택한 비교 링크 함께 저장' });
    fireEvent.click(within(dialog).getByRole('button', { name: '상태 변경 확인' }));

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
    mountDrawer(<StatusMoves item={{ ...baseItem, status: 'open', action: null }} />, {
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
    expect([...dialog.classList].some(c => c.startsWith('max-h-'))).toBe(true);

    const form = alert.closest('form')!;
    const action = within(dialog).getByLabelText('조치 · 필수');
    const fieldArea = [...form.children].find(part => part.contains(action))!;
    const notice = [...form.children].find(part => part.contains(alert))!;
    const footer = within(dialog).getByRole('button', { name: '상태 변경 확인' }).parentElement!;

    expect(fieldArea.classList.contains('min-h-0')).toBe(true);
    expect(fieldArea.classList.contains('overflow-y-auto')).toBe(true);
    expect(fieldArea.contains(alert)).toBe(false);
    expect(notice.nextElementSibling === footer).toBe(true);
    expect(footer.classList.contains('shrink-0')).toBe(true);
  });
});
