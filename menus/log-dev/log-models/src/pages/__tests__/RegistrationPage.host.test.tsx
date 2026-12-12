// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ActionResponse, type ApiResponse, type MenuAction, type RoundWorkspace } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE, type Model } from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';

const modelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const projectId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ownerId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const roundId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const model: Model = {
  id: modelId, code: 'MODEL-A', name: '개발 모델', vendorName: '설비사', vendorId: modelId, processes: [],
  updatedAt: '2026-11-07T00:00:00Z', validation: 'none', pendingRequests: 0, gateDecision: null, project: null,
};
const registry = createRegistry({
  permissions: [PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});
const steps = ['projectCreate', 'projectSetStage', 'projectMaterialAttach', 'roundOpen', 'requestCreate'].map(step => `logLifecycle.${step}`);
const logNames = Array.from({ length: 24 }, (_, hour) => `log-${String(hour).padStart(2, '0')}.gz`);
const logIds = logNames.map((_, hour) => `dddddddd-dddd-4ddd-8ddd-${String(hour).padStart(12, '0')}`);
const documentNames = ['spec-a.pdf', 'spec-b.pdf'];
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
const saved = (data: unknown): ActionResponse<unknown> => ({ outcome: 'ok', data, fieldErrors: [], correlationId: 'fixture', version: null, replayed: false });
const invalid = (path: string[], code: string): ActionResponse<unknown> => ({ ...saved(null), outcome: 'invalid', fieldErrors: [{ path, code }] });
function RoutedLifecycle() {
  const { route } = usePlatform();
  return <LifecyclePage params={route?.params ?? {}} />;
}
function ScopeControls() {
  const { global, scope, setGlobal } = usePlatform();
  return <>
    <span>{global.scopeId} {scope.status}</span>
    <button type="button" onClick={() => setGlobal({ scopeId: 'OTHER' })}>Change Scope</button>
  </>;
}
let restore: (() => void) | undefined;
afterEach(() => { cleanup(); restore?.(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount({ key = modelId, project = true, round = true, gate = false, refused = false, fail = -1, refusalIndex = 0, unknown = false, expired = false, workspace = false, startLogRefusal, existingProject = false, scoped = false, lang, beforeWrite, beforeInspection, refuseReducedLogs, createConflict, missingCreateReceipt, kickoffState, kickoffFailure, kickoffDetailOverride, kickoffOpenRound, trackWorkspaceStage }: {
  key?: string; project?: boolean; round?: boolean; gate?: boolean; refused?: boolean | string; fail?: number; refusalIndex?: number; unknown?: boolean; expired?: boolean; workspace?: boolean; startLogRefusal?: string; existingProject?: boolean; scoped?: boolean;
  lang?: 'en'; beforeWrite?: (step: number) => Promise<void> | undefined;
  beforeInspection?: (attachmentIds: string[]) => Promise<void> | undefined;
  refuseReducedLogs?: boolean; createConflict?: boolean; missingCreateReceipt?: boolean;
  kickoffState?: { stage: string; version: string };
  kickoffFailure?: 'conflict' | 'illegal_transition' | 'forbidden' | 'error_then_conflict' | 'open_round_exists';
  kickoffDetailOverride?: unknown;
  kickoffOpenRound?: { id: string; seq: number };
  trackWorkspaceStage?: boolean;
} = {}) {
  const storage = memoryStorage();
  if (lang) storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  restore = stubCompactTableGeometry(900);
  const actions: MenuAction[] = [];
  const listeners = new Set<() => void>();
  const permissions = ['platform:view' as const, ...(project ? [PROJECT_MANAGE] : []), ...(round ? [ROUND_MANAGE] : []), ...(gate ? [GATE_DECIDE] : [])];
  const scopes = scoped ? ['MEM', 'OTHER'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 })) : [];
  let session = testSession(permissions, { user: { id: ownerId, name: '한지우' }, scopes });
  let modelReadBarrier: Promise<void> | undefined;
  let scopeBarrier: Promise<void> | undefined;
  let logInspectionBarrier: Promise<void> | undefined;
  let existing = existingProject;
  let workspaceStage = 'registered';
  let workspaceVersion = '1';
  const modelReads: boolean[] = [];
  let committedCreateKey: string | undefined;
  let expireLogs = false;
  const refusalCode = typeof refused === 'string' ? refused : 'not_unlinked';
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    validateScope: async () => {
      if (scopeBarrier) await scopeBarrier;
      return { status: 'valid', grantedRooms: [] };
    },
    menuQuery: async req => {
      if (req.endpoint === 'logLifecycle.models') {
        if (modelReadBarrier) await modelReadBarrier;
        modelReads.push(existing);
        return ok({ rows: [{ ...model, project: existing ? { projectId, stage: 'registered', latestRound: null } : null }], total: 1 });
      }
      if (req.endpoint === 'logLifecycle.roundWorkspace') return ok({
        project: { id: projectId, modelId, model: { code: model.code, name: model.name, vendorName: model.vendorName },
          kind: 'new', stage: trackWorkspaceStage ? workspaceStage : 'registered', softwareId: null, softwareLabel: null, owner: { id: ownerId, displayName: '한지우' },
          targetDate: null, openRound: null, version: trackWorkspaceStage ? workspaceVersion : '1' },
        materials: { rows: [] }, rounds: [],
      } satisfies RoundWorkspace);
      if (req.endpoint === 'logLifecycle.projectDetail') {
        if (kickoffDetailOverride !== undefined) return ok(kickoffDetailOverride);
        return ok({
          id: projectId, modelId, model: { code: model.code, name: model.name, vendorName: model.vendorName },
          kind: 'new', stage: kickoffState?.stage ?? 'kickoff', softwareId: null, softwareLabel: null,
          owner: { id: ownerId, displayName: '한지우' }, targetDate: null,
          nextStages: kickoffState?.stage === 'registered' ? ['kickoff', 'cancelled'] : kickoffState?.stage === 'kickoff' ? ['alpha', 'cancelled'] : [],
          reopenTo: null, openRound: kickoffOpenRound ?? null, gateTarget: null, gate: { latest: null }, version: kickoffState?.version ?? '2',
        });
      }
      if (req.endpoint === 'logLifecycle.roundLogInspect') {
        if (logInspectionBarrier) await logInspectionBarrier;
        const { attachmentIds } = req.params as { attachmentIds: string[] };
        if (beforeInspection) await beforeInspection(attachmentIds);
        return ok({ rows: attachmentIds.map((id, i) => (refused || expireLogs || (refuseReducedLogs && attachmentIds.length === 2)) && i === 1
          ? { attachmentId: id, ok: false, fileName: null, archiveSha256: null, entries: [], totals: null, error: { path: ['attachmentIds', String(i)], code: expireLogs ? 'not_found' : refusalCode } }
          : { attachmentId: id, ok: true, fileName: logNames[i], archiveSha256: 'a'.repeat(64), entries: [{ entryName: logNames[i], contentSha256: 'b'.repeat(64), lineCount: 1, byteCount: 1, order: 1 }], error: null, totals: { files: 1, bytes: 1, inflatedBytes: 1 } }) });
      }
      return ok(null);
    },
    uploadFile: async file => ({
      ...saved(null),
      data: { id: logIds[logNames.indexOf(file.name)] ?? logIds[documentNames.indexOf(file.name)] ?? modelId, name: file.name, size: 1, mimeType: 'application/gzip' },
    }),
    menuAction: async action => {
      const step = steps.indexOf(action.action);
      const tried = actions.some(previous => previous.action === action.action);
      actions.push(action);
      if (beforeWrite) await beforeWrite(step);
      if (step === 0 && committedCreateKey && action.idempotencyKey === committedCreateKey) return { ...saved({ projectId, version: '1' }), replayed: true };
      if (step === 0 && createConflict) existing = true;
      if (step === 0 && existing) return invalid(['modelId'], 'open_project_exists');
      if (step === 1 && kickoffFailure) {
        if (kickoffFailure === 'forbidden') return { ...saved(null), outcome: 'forbidden', message: 'No permission' };
        if (kickoffFailure === 'open_round_exists') return invalid(['toStage'], 'open_round_exists');
        if (kickoffFailure === 'conflict' && action.expectedVersion === '1') return { ...saved(null), outcome: 'conflict', version: kickoffState?.version ?? '2' };
        if (kickoffFailure === 'illegal_transition') return invalid(['toStage'], 'illegal_transition');
        if (kickoffFailure === 'error_then_conflict') {
          return !tried
            ? { ...saved(null), outcome: 'error', message: 'transient' }
            : { ...saved(null), outcome: 'conflict', version: kickoffState?.version ?? '2' };
        }
      }
      if (step === fail && !tried) {
        if (unknown) {
          if (step === 0) {
            existing = true;
            committedCreateKey = action.idempotencyKey;
          }
          throw new Error('simulated lost response');
        }
        if (expired) return step === 3
          ? invalid(['logUploads', 'attachmentIds', String(refusalIndex)], 'not_found')
          : invalid(['attachmentIds', String(refusalIndex)], 'invalid');
        return invalid([], 'malformed');
      }
      if (step === 0) { existing = true; return saved(missingCreateReceipt ? null : { projectId, version: '1' }); }
      if (step === 1) {
        if (trackWorkspaceStage) { workspaceStage = 'kickoff'; workspaceVersion = '2'; }
        return { ...saved({ version: '2' }), version: '2' };
      }
      if (step === 2) return saved({ attachmentIds: [modelId] });
      if (step === 3 && startLogRefusal) return invalid(['logUploads', 'attachmentIds', '0'], startLogRefusal);
      if (step === 3) return saved({ roundId, seq: 1 });
      return saved({ requestId: modelId, version: '1' });
    },
  });
  window.history.replaceState(null, '', workspace ? `/logDev/log-model-project/${projectId}?v=1` : `/logDev/log-models?v=1${key ? `&register=${key}` : ''}${scoped ? '&scopeId=MEM' : ''}`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={createFakeSavedViewStore()}>
    {scoped && <ScopeControls />}<RoutedLifecycle />
  </PlatformProvider></I18nProvider>);
  return {
    actions, modelReads,
    refresh: ({ expire = false, revokeRound = false, userId = ownerId, modelRead, scopeValidation, logInspection }: {
      expire?: boolean; revokeRound?: boolean; userId?: string; modelRead?: Promise<void>; scopeValidation?: Promise<void>; logInspection?: Promise<void>;
    } = {}) => act(() => {
      expireLogs = expire;
      modelReadBarrier = modelRead;
      scopeBarrier = scopeValidation;
      logInspectionBarrier = logInspection;
      session = testSession(revokeRound ? permissions.filter(permission => permission !== ROUND_MANAGE) : permissions, { user: { id: userId, name: '한지우' }, scopes });
      listeners.forEach(listener => listener());
    }),
  };
}

const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const ready = () => screen.findByLabelText('목표일');
function pick(accept: string, names: string[]) {
  const input = document.querySelector(`input[type="file"][accept${accept === '.gz,.zip' ? '=' : '*='}"${accept}"]`)!;
  fireEvent.change(input, { target: { files: names.map(name => new File(['synthetic'], name)) } });
}
async function review({ documents = false, logs = false } = {}) {
  await ready();
  if (documents) {
    pick('.pdf', ['spec.pdf']);
    await screen.findByText('spec.pdf');
  }
  click('다음');
  if (logs) {
    pick('.gz,.zip', logNames);
    await waitFor(() => expect(button('다음')).toBeEnabled());
    click('다음');
    await screen.findByRole('button', { name: '등록하고 자동 검증 시작' });
  } else click('로그 없이 등록');
}

it('opens the wizard from the model row and encodes its UUID', async () => {
  mount({ key: '' });
  fireEvent.click(await screen.findByRole('button', { name: '개발 건 만들기' }));
  expect(await ready()).toBeVisible();
  expect(new URLSearchParams(location.search).get('register')).toBe(modelId);
});

it('focuses the wizard title after Enter on the model row action', async () => {
  mount({ key: '' });
  const action = await screen.findByRole('button', { name: '개발 건 만들기' });
  action.focus();
  await userEvent.keyboard('{Enter}');
  expect(await screen.findByRole('heading', { level: 1, name: '개발 건 등록' })).toHaveFocus();
});

it('matches the English model row action in the registration heading', async () => {
  mount({ key: '', lang: 'en' });
  fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'New project' })).toBeVisible();
});

it('shows a staged text document with its size and lets the user remove it', async () => {
  const { actions } = mount();
  await ready();
  pick('.txt', ['spec-sheet.txt']);
  const list = await screen.findByRole('list', { name: '선택한 파일 1개' });
  expect(within(list).getByRole('listitem')).toHaveTextContent('spec-sheet.txt');
  expect(within(list).getByText('1 B')).toBeVisible();
  fireEvent.click(within(list).getByRole('button', { name: 'spec-sheet.txt 선택에서 제거' }));
  expect(list).not.toBeInTheDocument();
  await review();
  click('등록');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, 2));
});

it('uses full-width owner and SW fields with a separately focusable inset owner clear action', async () => {
  mount();
  await ready();
  const owner = screen.getByRole('combobox', { name: '담당자' });
  const software = screen.getByRole('combobox', { name: 'SW 버전' });
  const clear = screen.getByRole('button', { name: '한지우 선택 해제' });
  expect(owner).toHaveClass('w-full', 'grid');
  expect(owner.parentElement).toHaveClass('relative');
  expect(software).toHaveClass('w-full', 'flex');
  expect(software.parentElement).toHaveClass('relative');
  expect(owner.parentElement).toBe(clear.parentElement);
  expect(clear).toHaveClass('absolute', 'end-1');
  owner.focus();
  await userEvent.tab();
  expect(clear).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  expect(owner).toHaveFocus();
  expect(clear).not.toBeInTheDocument();
});

it.each([['.txt', 'refused.exe'], ['.gz,.zip', 'refused.txt']] as const)(
  'shows registration batch errors before the visible count for %s', async (accept, file) => {
    mount();
    await ready();
    if (accept === '.gz,.zip') click('다음');
    pick(accept, [file]);
    const row = (await screen.findByText(file)).closest('li')!;
    expect(within(row).getByRole('alert')).toBeVisible();
    const message = '파일 1개를 올리지 않았습니다.';
    const status = screen.getAllByRole('status').find(element => element.textContent === message)!;
    const notice = screen.getAllByText(message).find(element => !status.contains(element))!;
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(notice).toBeVisible();
    expect(row.compareDocumentPosition(notice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  },
);

it('focuses the list title after cancelling from the wizard', async () => {
  mount();
  await ready();
  button('취소').focus();
  click('취소');
  expect(await screen.findByRole('heading', { level: 1 })).toHaveFocus();
  expect(new URLSearchParams(location.search).has('register')).toBe(false);
});

it('focuses the workspace title after successful registration', async () => {
  mount();
  await review();
  button('등록').focus();
  click('등록');
  expect(await screen.findByRole('heading', { level: 1, name: 'MODEL-A · 개발 건' })).toHaveFocus();
});

it('warns for a malformed registration page key', async () => {
  mount({ key: 'broken' });
  expect(await screen.findByRole('alert')).toHaveTextContent('broken');
  expect(screen.queryByLabelText('목표일')).toBeNull();
});

it('sends real adapter payloads for all five ordered writes and lands on the workspace', async () => {
  const { actions } = mount();
  await review({ documents: true, logs: true });
  expect(screen.getByText('24개')).toBeVisible();
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual(steps);
  expect(await screen.findByRole('heading', { name: 'MODEL-A · 개발 건' })).toBeVisible();
  expect(actions.map(action => action.input)).toEqual([
    { modelId, kind: 'new', ownerActorId: ownerId, targetDate: null, softwareId: null },
    { id: projectId, toStage: 'kickoff', reason: '등록 시작' },
    { projectId, attachmentIds: [modelId] },
    { projectId, logUploads: { attachmentIds: logIds } },
    { roundId, priority: 1 },
  ]);
});

it.each([
  [false, false, steps.slice(0, 2)],
  [true, false, steps.slice(0, 3)],
  [false, true, [...steps.slice(0, 2), ...steps.slice(3)]],
] as const)('skips absent batches (documents=%s, logs=%s)', async (documents, logs, expected) => {
  const { actions } = mount({ round: documents || logs });
  await review({ documents, logs });
  click(logs ? '등록하고 자동 검증 시작' : '등록');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual(expected);
  if (!documents && !logs) expect(await screen.findByRole('button', { name: '자료 올리기' })).toBeVisible();
});

it.each(steps.map((step, index) => [step, index] as const))('continues at %s after a definite failure', async (step, fail) => {
  const { actions } = mount({ fail });
  await review({ documents: true, logs: true });
  click('등록하고 자동 검증 시작');
  await screen.findByRole('alert');
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, fail + 1));
  click('다시 시도');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([...steps.slice(0, fail + 1), ...steps.slice(fail)]);
  expect(actions.filter(action => action.action === step).map(action => action.idempotencyKey)).toEqual([expect.any(String), expect.any(String)]);
  expect(actions[fail]?.idempotencyKey).not.toBe(actions[fail + 1]?.idempotencyKey);
});

it('rechecks an unknown result with the same idempotency key', async () => {
  const { actions } = mount({ fail: 3, unknown: true });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await screen.findByRole('alert');
  click('다시 시도');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[1], steps[3], steps[3], steps[4]]);
  expect(actions[2]?.idempotencyKey).toBe(actions[3]?.idempotencyKey);
});

it('blocks start when one archive is refused', async () => {
  const { actions } = mount({ refused: true });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  expect(await screen.findByRole('alert')).toHaveTextContent(logNames[1]!);
  expect(button('다음')).toBeDisabled();
  expect(button('로그 없이 등록')).toBeDisabled();
  expect(actions).toEqual([]);
});

it('shows the expired material by file after a generation remount', async () => {
  const { actions, refresh } = mount({ fail: 2, expired: true });
  await ready();
  pick('.pdf', ['spec.pdf']);
  await screen.findByText('spec.pdf');
  refresh();
  await screen.findByText('파일 1');
  click('다음');
  click('로그 없이 등록');
  click('등록');
  expect(await screen.findByRole('alert')).toHaveTextContent('파일 1');
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, 3));
});

it('restores only input after a partial success and links the existing workspace immediately', async () => {
  const { actions, refresh } = mount({ fail: 2 });
  await ready();
  click('+7일');
  const date = (screen.getByLabelText('목표일') as HTMLInputElement).value;
  await review({ documents: true });
  click('등록');
  await screen.findByRole('alert');
  refresh();
  expect(await ready()).toHaveValue(date);
  expect(await screen.findByText('파일 1')).toBeVisible();
  expect(screen.getByRole('link', { name: '작업 공간 열기' })).toHaveAttribute('href', expect.stringContaining(projectId));
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, 3));
});

it('links the existing workspace on every step and prevents another create', async () => {
  const { actions } = mount({ existingProject: true });
  await ready();
  const expectWorkspace = () => {
    expect(screen.getByRole('alert')).toHaveTextContent('이미 진행 중인 개발 건이 있습니다');
    expect(screen.getByRole('link', { name: '작업 공간 열기' })).toHaveAttribute('href', expect.stringContaining(projectId));
  };
  expectWorkspace();
  click('다음');
  expectWorkspace();
  click('로그 없이 등록');
  expectWorkspace();
  expect(button('등록')).toBeDisabled();
  click('등록');
  expect(actions).toEqual([]);
});

it('replays an unknown create with its original key after the model refetch shows the project', async () => {
  const { actions, modelReads } = mount({ fail: 0, unknown: true });
  await review();
  click('등록');
  await screen.findByRole('alert');
  await waitFor(() => expect(modelReads).toContain(true));
  expect(button('다시 시도')).toBeEnabled();
  click('다시 시도');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[0], steps[1]]);
  expect(actions[0]?.idempotencyKey).toEqual(expect.any(String));
  expect(actions[1]?.idempotencyKey).toBe(actions[0]?.idempotencyKey);
});

it('discards input on full success', async () => {
  const { refresh } = mount();
  await ready();
  click('+7일');
  await review();
  click('등록');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  act(() => window.history.back());
  await ready();
  refresh();
  expect(await ready()).toHaveValue('');
});

it('restores a scoped draft after a same-user refresh and a fresh model answer', async () => {
  const { refresh } = mount({ scoped: true });
  await screen.findByText('MEM valid');
  const input = await ready() as HTMLInputElement;
  click('+7일');
  const date = input.value;
  expect(date).not.toBe('');

  let finishModelRead!: () => void;
  const modelRead = new Promise<void>(resolve => { finishModelRead = resolve; });
  let finishScopeValidation!: () => void;
  const scopeValidation = new Promise<void>(resolve => { finishScopeValidation = resolve; });
  refresh({ modelRead, scopeValidation });
  expect(screen.getByText('MEM validating')).toBeVisible();
  expect(screen.queryByLabelText('목표일')).toBeNull();
  finishModelRead();
  expect(await ready()).toHaveValue(date);

  await act(async () => finishScopeValidation());
  expect(await screen.findByText('MEM valid')).toBeVisible();
  expect(await ready()).toHaveValue(date);
});

it.each(['Scope', 'user'] as const)('clears a scoped draft when the %s changes', async boundary => {
  const { refresh } = mount({ scoped: true });
  await screen.findByText('MEM valid');
  const input = await ready();
  click('+7일');
  expect(input).not.toHaveValue('');
  if (boundary === 'Scope') {
    click('Change Scope');
    await screen.findByText('OTHER valid');
  } else {
    refresh({ userId: modelId });
    await screen.findByText('MEM valid');
  }
  expect(await ready()).toHaveValue('');
});

it('disables start and explains missing create permission without sending a write', async () => {
  const { actions } = mount({ project: false });
  await review();
  expect(button('등록')).toBeDisabled();
  expect(button('등록')).toHaveAccessibleDescription(/권한/);
  click('등록');
  expect(actions).toEqual([]);
});

it('checks restored logs again and reports a refused staged file by position', async () => {
  const { actions, refresh } = mount();
  await review({ logs: true });
  refresh({ expire: true });
  await ready();
  click('다음');
  click('다음');
  expect(await screen.findByRole('alert')).toHaveTextContent('파일 2');
  expect(button('다음')).toBeDisabled();
  expect(actions).toEqual([]);
});

it('keeps focus outside the form when restored log inspection advances the step', async () => {
  const { refresh } = mount({ scoped: true });
  await screen.findByText('MEM valid');
  await review({ logs: true });

  let finishInspection!: () => void;
  const logInspection = new Promise<void>(resolve => { finishInspection = resolve; });
  refresh({ logInspection });
  await ready();
  click('다음');
  const next = button('다음');
  expect(next).toBeEnabled();
  next.focus();
  click('다음');
  expect(next).toBeDisabled();

  const scopeControl = button('Change Scope');
  scopeControl.focus();
  expect(scopeControl).toHaveFocus();
  await act(async () => finishInspection());

  expect(await screen.findByRole('heading', { level: 2, name: '시작' })).toBeVisible();
  expect(scopeControl).toHaveFocus();
});

it('disables start for staged material when round management is revoked', async () => {
  const { actions, refresh } = mount();
  await ready();
  pick('.pdf', ['spec.pdf']);
  await waitFor(() => expect(button('다음')).toBeEnabled());
  refresh({ revokeRound: true });
  await screen.findByText('파일 1');
  await review();
  expect(button('등록')).toBeDisabled();
  expect(button('등록')).toHaveAccessibleDescription('차수 관리 권한이 없습니다.');
  click('등록');
  expect(actions).toEqual([]);
});

it('keeps focus on an available action and otherwise focuses the step heading', async () => {
  mount();
  await ready();
  const next = button('다음');
  next.focus();
  click('다음');
  expect(screen.getByRole('heading', { level: 2, name: '첫 차수 로그' })).toHaveFocus();
  const announcement = screen.getByText('첫 차수 로그', { selector: '[role="status"][aria-live="polite"]' });

  pick('.gz,.zip', logNames.slice(0, 1));
  await waitFor(() => expect(next).toBeEnabled());
  next.focus();
  click('다음');
  expect(await screen.findByRole('button', { name: '등록하고 자동 검증 시작' })).toBe(next);
  expect(document.activeElement).toBe(next);
  expect(announcement).toHaveTextContent('시작');

  const back = button('이전');
  back.focus();
  click('이전');
  expect(document.activeElement).toBe(back);
  expect(announcement).toHaveTextContent('첫 차수 로그');
  click('이전');
  expect(screen.getByRole('heading', { level: 2, name: '모델 정보·자료' })).toHaveFocus();
  expect(announcement).toHaveTextContent('모델 정보·자료');
});

it('focuses the step heading when Enter submits the target date', async () => {
  mount();
  const input = await ready();
  click('+7일');
  input.focus();
  await userEvent.keyboard('{Enter}');
  expect(screen.getByRole('heading', { level: 2, name: '첫 차수 로그' })).toHaveFocus();
});

it('focuses the step heading when the skip logs action disappears', async () => {
  mount();
  await ready();
  click('다음');
  button('로그 없이 등록').focus();
  click('로그 없이 등록');
  expect(screen.getByRole('heading', { level: 2, name: '시작' })).toHaveFocus();
});

it('bounds the accepted list of 24 receipts and keeps refused files outside it', async () => {
  mount();
  await ready();
  click('다음');
  pick('.gz,.zip', logNames);
  const list = await screen.findByRole('list', { name: '선택한 파일 24개' });
  expect(list).toHaveClass('max-h-40', 'overflow-y-auto');
  const rows = within(list).getAllByRole('listitem');
  expect(rows).toHaveLength(logNames.length);
  for (const [index, name] of logNames.entries()) {
    const row = within(rows[index]!);
    expect(row.getByText(name)).toBeVisible();
    expect(row.getByText('1 B')).toBeVisible();
    expect(row.getByRole('button', { name: `${name} 선택에서 제거` })).toBeEnabled();
  }
  const dropZone = screen.getByRole('group', { name: '받은 로그 또는 폴더 끌어 놓기' });
  within(dropZone).getByRole('button', { name: '파일 선택' }).focus();
  await userEvent.tab();
  expect(list).toHaveFocus();

  pick('.gz,.zip', [...logNames.slice(0, 23), 'refused.txt']);
  const refusal = await screen.findByText('refused.txt');
  expect(refusal.closest('.max-h-40.overflow-y-auto')).toBeNull();
  expect(list).not.toBeInTheDocument();
  expect(screen.getAllByText('파일 24개를 올리지 않았습니다.').some(element => !element.closest('.sr-only'))).toBe(true);
  expect(button('다시 선택')).toBeEnabled();
  expect(screen.queryByText(/파일이 거절되면 묶음 전체/)).not.toBeInTheDocument();
});

it('explains the disabled next action while no logs are selected', async () => {
  mount();
  await ready();
  click('다음');
  expect(button('다음')).toBeDisabled();
  expect(button('다음')).toHaveAccessibleDescription('로그를 선택하세요. 건너뛰려면 «로그 없이 등록»을 누르세요.');
});

it('rechecks the log batch and excludes a removed archive from registration', async () => {
  const { actions } = mount();
  await ready();
  click('다음');
  const [removed, kept] = logNames;
  pick('.gz,.zip', [removed!, kept!]);
  const original = await screen.findByRole('list', { name: '선택한 파일 2개' });
  fireEvent.click(within(original).getByRole('button', { name: `${removed} 선택에서 제거` }));
  const remaining = screen.getByRole('list', { name: '선택한 파일 1개' });
  expect(remaining).toHaveTextContent(kept!);
  expect(remaining).not.toHaveTextContent(removed!);
  await waitFor(() => expect(button('다음')).toBeEnabled());
  click('다음');
  expect((await screen.findByText('받은 로그', { selector: 'dt' })).nextElementSibling).toHaveTextContent('1개');
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.find(action => action.action === steps[3])?.input).toMatchObject({
    logUploads: { attachmentIds: [logIds[1]] },
  });
});

it('reports the whole batch size and recovery after archive inspection refuses one file', async () => {
  mount({ refused: true });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '묶음 전체(파일 24개)를 등록에 포함하지 않았습니다. 거절된 파일을 빼고 다시 선택하세요.',
  );
});

describe.each(['wizard', 'workspace'] as const)('%s archive inspection', surface => {
  it.each([
    ['log_total_too_large', '차수 로그 한도 초과'],
    ['not_unlinked', '이미 연결된 파일입니다.'],
    ['not_found', '올린 파일을 사용할 수 없습니다. 다시 올려 주세요.'],
    ['unknown_code', '압축 파일 거절'],
  ] as const)('shows the shared reason for %s', async (code, reason) => {
    const workspace = surface === 'workspace';
    mount({ refused: code, workspace });
    if (!workspace) {
      await ready();
      click('다음');
    }
    await screen.findByRole('group', { name: '받은 로그 또는 폴더 끌어 놓기' });
    pick('.gz,.zip', logNames.slice(0, 2));
    expect(await screen.findByText(`${logNames[1]} · ${reason}`)).toBeVisible();
  });
});

it('shows the shared reason when a staged log expires during start', async () => {
  mount({ startLogRefusal: 'not_found' });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    `${logNames[0]} · 올린 파일을 사용할 수 없습니다. 다시 올려 주세요.`,
  );
});

it.each([false, true])('summarizes development kind and target date (set=%s)', async setDate => {
  mount();
  const input = await ready() as HTMLInputElement;
  if (setDate) {
    const beforeScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    try {
      fireEvent.keyDown(screen.getByRole('combobox', { name: '개발 종류' }), { key: 'Enter' });
      fireEvent.keyDown(await screen.findByRole('option', { name: '재개발' }), { key: 'Enter' });
    } finally {
      if (beforeScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', beforeScroll);
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
    click('+7일');
    expect(input.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
  const date = input.value;
  await review();
  expect(screen.getByText('개발 종류', { selector: 'dt' }).nextElementSibling?.textContent).toBe(setDate ? '재개발' : '신규');
  expect(screen.getByText('목표일', { selector: 'dt' }).nextElementSibling?.textContent).toBe(setDate ? date : '미지정');
});

it('labels a write that has not started yet', async () => {
  mount();
  await review();
  expect(screen.getByRole('heading', { name: '시작하면 할 일' })).toBeVisible();
  const [createRow, kickoffRow] = within(screen.getByRole('list', { name: '시작하면 할 일' })).getAllByRole('listitem');
  expect(createRow).toHaveTextContent(/개발 건 만들기.*시작 전/);
  expect(createRow).not.toHaveAttribute('aria-current');
  expect(kickoffRow).toHaveTextContent(/착수 시작.*시작 전/);
  expect(kickoffRow).not.toHaveAttribute('aria-current');
});

it('marks completed, active, failed and pending writes as the cursor moves', async () => {
  let release!: () => void;
  const materialWrite = new Promise<void>(resolve => { release = resolve; });
  mount({ fail: 2, beforeWrite: step => step === 2 ? materialWrite : undefined });
  await review({ documents: true, logs: true });
  const list = screen.getByRole('list', { name: '시작하면 할 일' });
  const [create, kickoff, attach, open, request] = within(list).getAllByRole('listitem');
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(attach).toHaveTextContent('진행 중'));
  expect(attach).toHaveAttribute('aria-current', 'step');
  expect(create).toHaveTextContent('완료');
  expect(kickoff).toHaveTextContent('완료');
  expect(open).toHaveTextContent('시작 전');
  expect(request).toHaveTextContent('시작 전');
  await act(async () => release());
  expect(attach).toHaveTextContent('실패 — 다시 시도');
  expect(button('다시 시도')).toBeEnabled();
});


it.each([
  ['removed document', '.pdf', documentNames, 2, 0],
  ['removed log', '.gz,.zip', logNames, 3, 0],
  ['remaining log', '.gz,.zip', logNames, 3, 1],
] as const)('tracks the %s write refusal and retries only the remaining file', async (_case, accept, names, fail, refusalIndex) => {
  const { actions } = mount({ fail, expired: true, refusalIndex });
  const removed = names[0]!;
  const kept = names[1]!;
  const logs = fail === 3;
  await ready();
  if (logs) click('다음');
  pick(accept, [removed, kept]);
  await screen.findByRole('list', { name: '선택한 파일 2개' });
  click('다음');
  if (!logs) click('로그 없이 등록');
  fireEvent.click(await screen.findByRole('button', { name: logs ? '등록하고 자동 검증 시작' : '등록' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`${names[refusalIndex]} ·`);

  click('이전');
  if (!logs) click('이전');
  click(`${removed} 선택에서 제거`);
  expect(await screen.findByRole('list', { name: '선택한 파일 1개' })).toHaveTextContent(kept);
  await waitFor(() => expect(button('다음')).toBeEnabled());
  click('다음');
  if (!logs) click('로그 없이 등록');
  await screen.findByRole('button', { name: '다시 시도' });
  const refusalList = within(screen.getByRole('alert')).queryByRole('list');
  if (refusalIndex === 0) expect(refusalList).not.toBeInTheDocument();
  else expect(refusalList).toHaveTextContent(`${kept} ·`);

  click('다시 시도');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  const writes = actions.filter(action => action.action === steps[fail]);
  const input = (attachmentIds: string[]) => logs ? { logUploads: { attachmentIds } } : { attachmentIds };
  expect(writes.map(action => action.input)).toEqual([
    { projectId, ...input(logIds.slice(0, 2)) },
    { projectId, ...input(logIds.slice(1, 2)) },
  ]);
  expect(writes[0]!.idempotencyKey).not.toBe(writes[1]!.idempotencyKey);
  expect(actions.map(action => action.action)).toEqual(logs ? [steps[0], steps[1], steps[3], steps[3], steps[4]] : [steps[0], steps[1], steps[2], steps[2]]);
});

it.each([
  ['document', '.pdf', 'spec.pdf', '자료 파일 끌어 놓기'],
  ['log', '.gz,.zip', logNames[0]!, '받은 로그 또는 폴더 끌어 놓기'],
] as const)('returns focus to the chooser after keyboard removal of the sole %s', async (kind, accept, name, zone) => {
  mount();
  await ready();
  if (kind === 'log') click('다음');
  pick(accept, [name]);
  const staged = await screen.findByRole('list', { name: '선택한 파일 1개' });
  const remove = within(staged).getByRole('button', { name: `${name} 선택에서 제거` });
  remove.focus();
  await userEvent.keyboard('{Enter}');

  expect(staged).not.toBeInTheDocument();
  const chooser = within(screen.getByRole('group', { name: zone })).getByRole('button', { name: '파일 선택' });
  expect(chooser).toBeEnabled();
  expect(chooser).toHaveFocus();
});

it.each(['list', 'outside'] as const)('restores or preserves %s focus when re-inspection hides the remaining log rows', async focus => {
  let release!: () => void;
  const reinspection = new Promise<void>(resolve => { release = resolve; });
  mount({ refuseReducedLogs: true, beforeInspection: ids => ids.length === 2 ? reinspection : undefined });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 3));
  const staged = await screen.findByRole('list', { name: '선택한 파일 3개' });
  within(staged).getByRole('button', { name: `${logNames[0]} 선택에서 제거` }).focus();
  await userEvent.keyboard('{Enter}');
  expect(staged).toHaveFocus();

  const cancel = button('취소');
  if (focus === 'outside') cancel.focus();
  await act(async () => release());

  expect(staged).not.toBeInTheDocument();
  expect(button('파일 선택')).toBeDisabled();
  expect(focus === 'outside' ? cancel : screen.getByRole('heading', { name: '첫 차수 로그' })).toHaveFocus();
});

it('shows plain failure and the existing workspace link after a create conflict', async () => {
  const { actions } = mount({ createConflict: true });
  await review();
  click('등록');
  const link = await screen.findByRole('link', { name: '작업 공간 열기' });
  expect(link).toHaveAttribute('href', expect.stringContaining(projectId));
  expect(button('다시 시도')).toBeDisabled();
  const [task] = within(screen.getByRole('list', { name: '시작하면 할 일' })).getAllByRole('listitem');
  expect(within(task!).getByText('실패')).toBeVisible();
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
});

it('shows plain failure when an unknown outcome has no retry callback', async () => {
  const { actions } = mount({ lang: 'en', missingCreateReceipt: true });
  await screen.findByLabelText('Target date');
  click('Next');
  click('Register without logs');
  click('Register');
  await screen.findByRole('alert');
  expect(button('Try again')).toBeDisabled();
  const [task] = within(screen.getByRole('list', { name: 'Tasks on start' })).getAllByRole('listitem');
  expect(within(task!).getByText('Failed')).toBeVisible();
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
});

it('moves the project into kickoff with the localized reason before opening the first round', async () => {
  const { actions } = mount();
  await review({ documents: true, logs: true });
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([
    'logLifecycle.projectCreate',
    'logLifecycle.projectSetStage',
    'logLifecycle.projectMaterialAttach',
    'logLifecycle.roundOpen',
    'logLifecycle.requestCreate',
  ]);
  const kickoff = actions[1]!;
  expect(kickoff.input).toEqual({ id: projectId, toStage: 'kickoff', reason: '등록 시작' });
  expect(kickoff.expectedVersion).toBe('1');
});

it('uses the English registration start reason when registering without logs in English mode', async () => {
  const { actions } = mount({ lang: 'en', round: false });
  await screen.findByLabelText('Target date');
  click('Next');
  click('Register without logs');
  click('Register');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([
    'logLifecycle.projectCreate',
    'logLifecycle.projectSetStage',
  ]);
  expect(actions[1]?.input).toEqual({ id: projectId, toStage: 'kickoff', reason: 'Registration start' });
  expect(actions[1]?.expectedVersion).toBe('1');
});

it.each(['conflict', 'illegal_transition', 'error_then_conflict'] as const)(
  'treats an already-kickoff project as done without failing (%s)',
  async failureMode => {
    const { actions } = mount({ kickoffState: { stage: 'kickoff', version: '2' }, kickoffFailure: failureMode });
    await review({ logs: true });
    click('등록하고 자동 검증 시작');
    if (failureMode === 'error_then_conflict') {
      await screen.findByRole('alert');
      click('다시 시도');
    }
    await waitFor(() => expect(location.pathname).toContain(projectId));
    expect(actions.map(action => action.action)).toEqual(
      failureMode === 'error_then_conflict'
        ? ['logLifecycle.projectCreate', 'logLifecycle.projectSetStage', 'logLifecycle.projectSetStage', 'logLifecycle.roundOpen', 'logLifecycle.requestCreate']
        : ['logLifecycle.projectCreate', 'logLifecycle.projectSetStage', 'logLifecycle.roundOpen', 'logLifecycle.requestCreate'],
    );
  },
);

it('retries kickoff once with the refreshed version when the project is still registered', async () => {
  const { actions } = mount({ kickoffState: { stage: 'registered', version: '2' }, kickoffFailure: 'conflict' });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  const kickoffCalls = actions.filter(action => action.action === 'logLifecycle.projectSetStage');
  expect(kickoffCalls.map(action => action.expectedVersion)).toEqual(['1', '2']);
});

it('fails visibly without opening a round when a kickoff conflict comes from a cancelled project', async () => {
  const { actions } = mount({ kickoffState: { stage: 'cancelled', version: '2' }, kickoffFailure: 'conflict' });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await screen.findByRole('alert');
  expect(actions.map(action => action.action)).toEqual([
    'logLifecycle.projectCreate',
    'logLifecycle.projectSetStage',
  ]);
  expect(screen.getByRole('link', { name: '작업 공간 열기' })).toHaveAttribute('href', expect.stringContaining(projectId));
});

it('surfaces a forbidden kickoff move visibly with a workspace link instead of silently continuing', async () => {
  const { actions } = mount({ kickoffFailure: 'forbidden' });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await screen.findByRole('alert');
  expect(actions.map(action => action.action)).toEqual([
    'logLifecycle.projectCreate',
    'logLifecycle.projectSetStage',
  ]);
  expect(screen.getByRole('link', { name: '작업 공간 열기' })).toHaveAttribute('href', expect.stringContaining(projectId));
});

it('rechecks an unknown kickoff result with the same idempotency key and expectedVersion', async () => {
  const { actions } = mount({ fail: 1, unknown: true });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await screen.findByRole('alert');
  click('다시 시도');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[1], steps[1], steps[3], steps[4]]);
  expect(actions[1]?.idempotencyKey).toBe(actions[2]?.idempotencyKey);
  expect(actions[1]?.expectedVersion).toBe('1');
  expect(actions[2]?.expectedVersion).toBe('1');
});

it('resumes kickoff from the workspace with project management as the only write permission after leaving the wizard', async () => {
  const { actions } = mount({ project: true, round: false, fail: 1, trackWorkspaceStage: true });
  await review();
  click('등록');
  await screen.findByRole('alert');
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[1]]);

  const workspaceLink = screen.getByRole('link', { name: '작업 공간 열기' });
  fireEvent.click(workspaceLink);
  const startKickoff = await screen.findByRole('button', { name: '착수 시작' });
  expect(startKickoff).toBeEnabled();
  expect(screen.getByRole('button', { name: '자료 올리기' })).toBeDisabled();

  fireEvent.click(startKickoff);
  await waitFor(() => expect(screen.queryByRole('button', { name: '착수 시작' })).toBeNull());
  const resumed = actions.at(-1)!;
  expect(resumed.action).toBe('logLifecycle.projectSetStage');
  expect(resumed.input).toEqual({ id: projectId, toStage: 'kickoff', reason: '등록 시작' });
  expect(resumed.expectedVersion).toBe('1');
});

it('surfaces the existing registered Round and its Gate path when kickoff is refused with open_round_exists', async () => {
  const { actions } = mount({
    gate: true,
    kickoffFailure: 'open_round_exists',
    kickoffState: { stage: 'registered', version: '1' },
    kickoffOpenRound: { id: roundId, seq: 1 },
  });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  expect(await screen.findByRole('alert')).toHaveTextContent('이미 열린 Round가 있습니다.');
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[1]]);
  const gateLink = screen.getByRole('link', { name: '1차 Gate 열기' });
  expect(gateLink).toHaveAttribute('href', expect.stringContaining(roundId));
  expect(gateLink).toHaveAttribute('href', expect.stringContaining('view=gate'));
  expect(screen.getByRole('link', { name: '작업 공간 열기' })).toHaveAttribute('href', expect.stringContaining(projectId));
});

it.each([
  { lang: 'ko' as const, gate: false, label: '1차 열기', note: 'Gate 권한이 있는 담당자가 진행합니다' },
  { lang: 'en' as const, gate: false, label: 'Open Round 1', note: 'Someone with Gate permission decides the Gate' },
  { lang: 'en' as const, gate: true, label: 'Open Round 1 Gate', note: 'Use its Gate decision to enter Kickoff' },
])('gates the existing registered Round shortcut on GATE_DECIDE ($lang, gate=$gate)', async ({ lang, gate, label, note }) => {
  mount({ ...(lang === 'en' ? { lang } : {}), gate, kickoffFailure: 'open_round_exists', kickoffState: { stage: 'registered', version: '1' }, kickoffOpenRound: { id: roundId, seq: 1 } });
  if (lang === 'en') { await screen.findByLabelText('Target date'); click('Next'); click('Register without logs'); click('Register'); }
  else { await review(); click('등록'); }
  await screen.findByRole('alert');
  expect(screen.queryByRole('link', { name: gate ? 'Open Round 1' : /Gate/ })).toBeNull();
  const roundLink = screen.getByRole('link', { name: label });
  expect(roundLink).toHaveAttribute('href', expect.stringContaining(roundId));
  expect(roundLink.getAttribute('href')).toEqual(gate ? expect.stringContaining('view=gate') : expect.not.stringContaining('view=gate'));
  expect(screen.getByText(new RegExp(note))).toBeVisible();
});

it.each([
  ['missing id', { stage: 'kickoff' }],
  ['non-string id', { id: 42, stage: 'kickoff' }],
  ['array payload', []],
  ['null payload', null],
  ['primitive payload', 'unexpected'],
] as const)('preserves the original conflict and retry when kickoff reconciliation returns a malformed ok payload (%s)', async (_label, payload) => {
  const { actions } = mount({ kickoffFailure: 'conflict', kickoffDetailOverride: payload });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('다른 변경이 먼저 저장되었습니다.');
  expect(alert).not.toHaveTextContent('처리 결과를 확인하지 못했습니다.');
  const retryButton = button('다시 시도');
  expect(retryButton).toBeEnabled();
  fireEvent.click(retryButton);
  await waitFor(() => expect(actions.filter(action => action.action === steps[1])).toHaveLength(2));
});
