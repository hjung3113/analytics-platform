// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { defineAction, groupId, roundLogBudgetCutoff, roundLogRefusal, roundLogUpload, spaceId, type ActionResponse, type ApiResponse, type MenuAction, type RoundWorkspace, type UploadFileResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, usePlatform, useSessionDraft } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { endpointNamed, GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE, type Model } from '../../endpoints';
import { manifests } from '../../index';
import { deferred } from './criteria-support';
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
const steps = ['projectCreate', 'projectMaterialAttach', 'roundOpen', 'requestCreate'].map(step => `logLifecycle.${step}`);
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
const refreshModels = defineAction({
  id: 'fixture.refreshModels', menuId: 'log-models', permission: 'platform:view', requiresScope: false,
  concurrency: 'none', inputKeys: {}, invalidates: [endpointNamed('models')],
});
function RefreshModels() {
  const { run } = useMenuAction(refreshModels);
  return <button onClick={() => void run({})}>Refresh Models fixture</button>;
}
function LegacyDraftFixture({ seed }: { seed(): boolean }) {
  const { global } = usePlatform();
  if (!seed()) return <RoutedLifecycle />;
  return <LegacyDraftWriter scopeId={global.scopeId} />;
}
function LegacyDraftWriter({ scopeId }: { scopeId: string | null }) {
  const initial = { form: { kind: 'new', owner: null, software: null, targetDate: '' }, documents: [], logs: [] };
  const [, setDraft] = useSessionDraft(JSON.stringify(['registration', scopeId, modelId]), initial);
  return <button type="button" onClick={() => setDraft({ ...initial, form: { ...initial.form, kind: 'redevelopment' } })}>Save legacy kind</button>;
}

let restore: (() => void) | undefined;
afterEach(() => { cleanup(); restore?.(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount({ key = modelId, project = true, round = true, refused = false, fail = -1, refusalIndex = 0, unknown = false, expired = false, workspace = false, startLogRefusal, existingProject = false, scoped = false, lang, beforeWrite, beforeUpload, uploadOverride, beforeInspection, budgetInspection, refuseReducedLogs, createConflict, missingCreateReceipt, advanceBeforeOpen, writeRefusal, proofFixture, fileDownloadHref, legacyDraft }: {
  legacyDraft?: boolean;
  key?: string; project?: boolean; round?: boolean; refused?: boolean | string; fail?: number; refusalIndex?: number; unknown?: boolean; expired?: boolean; workspace?: boolean; startLogRefusal?: string; existingProject?: boolean; scoped?: boolean;
  fileDownloadHref?: (id: string) => string;
  lang?: 'en'; beforeWrite?: (step: number) => Promise<void> | undefined;
  beforeUpload?: Promise<void>;
  uploadOverride?: (name: string, key: string) => UploadFileResponse | void | Promise<UploadFileResponse | void>;
  budgetInspection?: boolean;
  beforeInspection?: (attachmentIds: string[]) => Promise<void> | undefined;
  refuseReducedLogs?: boolean; createConflict?: boolean; missingCreateReceipt?: boolean; advanceBeforeOpen?: boolean;
  writeRefusal?: (step: number) => ActionResponse<unknown> | undefined;
  proofFixture?: {
    afterCreate?: Promise<void>;
    holdRefresh?: () => Promise<void>;
    hideProject?: boolean;
    modelProject?: () => Model['project'];
    modelOutcome?: () => 'error' | 'forbidden' | undefined;
    latestRoundId?: string;
    rejectProject?: () => boolean;
    project?: () => Promise<{ id: string; modelId: string; stage: string } | null>;
    round?: () => Promise<{ id: string; projectId: string; status: string } | null>;
  };
} = {}) {
  const storage = memoryStorage();
  if (lang) storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  restore = stubCompactTableGeometry(900);
  const actions: MenuAction[] = [];
  const listeners = new Set<() => void>();
  const permissions = ['platform:view' as const, ...(project ? [PROJECT_MANAGE] : []), ...(round ? [ROUND_MANAGE] : [])];
  const scopes = scoped ? ['MEM', 'OTHER'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 })) : [];
  let session = testSession(permissions, { user: { id: ownerId, name: '한지우' }, scopes });
  let modelReadBarrier: Promise<void> | undefined;
  let scopeBarrier: Promise<void> | undefined;
  let logInspectionBarrier: Promise<void> | undefined;
  let existing = existingProject;
  let seedLegacy = legacyDraft;
  let workspaceStage = 'registered';
  let roundOpened = false;
  const modelReads: boolean[] = [];
  let committedCreateKey: string | undefined;
  let expireLogs = false;
  const refusalCode = typeof refused === 'string' ? refused : 'not_unlinked';
  const adapter = testAdapter({
    ...(fileDownloadHref && { fileDownloadHref }),
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    validateScope: async () => {
      if (scopeBarrier) await scopeBarrier;
      return { status: 'valid', grantedRooms: [] };
    },
    menuQuery: async req => {
      if (req.endpoint === 'logLifecycle.models') {
        if (modelReadBarrier) await modelReadBarrier;
        if (proofFixture?.holdRefresh) await proofFixture.holdRefresh();
        if (existing) await proofFixture?.afterCreate;
        const outcome = proofFixture?.modelOutcome?.();
        if (outcome) return { ...ok(null), outcome, recovery: { retryable: outcome === 'error' } };
        modelReads.push(existing);
        return ok({ rows: [{ ...model, project: proofFixture?.modelProject ? proofFixture.modelProject() : existing && !proofFixture?.hideProject ? { projectId, stage: workspaceStage, latestRound: roundOpened ? { id: proofFixture?.latestRoundId ?? roundId, seq: 1, status: 'open' } : null } : null }], total: 1 });
      }
      if (req.endpoint === 'logLifecycle.projectDetail' && proofFixture?.project) {
        if (proofFixture.rejectProject?.()) return { ...ok(null), outcome: 'error', recovery: { retryable: true } };
        const detail = await proofFixture.project();
        return ok(detail);
      }
      if (req.endpoint === 'logLifecycle.roundDetail' && proofFixture?.round) return ok(await proofFixture.round());
      if (req.endpoint === 'logLifecycle.roundWorkspace') return ok({
        project: { id: projectId, modelId, model: { code: model.code, name: model.name, vendorName: model.vendorName },
          kind: 'new', stage: workspaceStage, softwareId: null, softwareLabel: null, owner: { id: ownerId, displayName: '한지우' },
          targetDate: null, openRound: null, version: workspaceStage === 'registered' ? '1' : '2' },
        materials: { rows: [] }, rounds: [],
      } satisfies RoundWorkspace);
      if (req.endpoint === 'logLifecycle.roundLogInspect') {
        if (logInspectionBarrier) await logInspectionBarrier;
        const { attachmentIds } = req.params as { attachmentIds: string[] };
        if (beforeInspection) await beforeInspection(attachmentIds);
        if (budgetInspection) {
          const counts = attachmentIds.map(id => id === logIds[11] ? 1 : id === logIds[9] ? 99 : 100);
          const totals = counts.map(files => ({ files, bytes: files, inflatedBytes: files }));
          const cutoff = roundLogBudgetCutoff(totals);
          return ok({ rows: attachmentIds.map((id, index) => index >= cutoff
            ? roundLogRefusal(id, index, 'log_total_too_large')
            : { ...roundLogUpload(id, logNames[logIds.indexOf(id)]!, 'a'.repeat(64), totals[index]!,
              Array.from({ length: counts[index]! }, (_, entry) => ({
                name: `entry-${entry + 1}.log`, sha256: 'b'.repeat(64), lineCount: 1, inflatedBytes: 1, order: entry + 1,
              }))), ok: true, error: null }) });
        }
        return ok({ rows: attachmentIds.map((id, i) => (refused || (expireLogs && id === logIds[1]) || (refuseReducedLogs && id === logIds[2] && attachmentIds.length === 2)) && i === 1
          ? { attachmentId: id, ok: false, fileName: null, archiveSha256: null, entries: [], totals: null, error: { path: ['attachmentIds', String(i)], code: expireLogs ? 'not_found' : refusalCode } }
          : { attachmentId: id, ok: true, fileName: logNames[i], archiveSha256: 'a'.repeat(64), entries: [{ entryName: logNames[i], contentSha256: 'b'.repeat(64), lineCount: 1, byteCount: 1, order: 1 }], error: null, totals: { files: 1, bytes: 1, inflatedBytes: 1 } }) });
      }
      return ok(null);
    },
    uploadFile: async file => {
      if (uploadOverride) {
        const override = await uploadOverride(file.name, file.idempotencyKey);
        if (override) return override;
      }
      if (beforeUpload) await beforeUpload;
      return {
        ...saved(null),
        data: { id: logIds[logNames.indexOf(file.name)] ?? logIds[documentNames.indexOf(file.name)] ?? modelId, name: file.name, size: 1, mimeType: 'application/gzip' },
      };
    },
    menuAction: async action => {
      if (action.action === refreshModels.id) return saved(null);
      const step = steps.indexOf(action.action);
      const tried = actions.some(previous => previous.action === action.action);
      actions.push(action);
      if (beforeWrite) await beforeWrite(step);
      const refusal = writeRefusal?.(step);
      if (refusal) return refusal;
      if (step === 0 && committedCreateKey && action.idempotencyKey === committedCreateKey) return { ...saved({ projectId, version: '2' }), replayed: true };
      if (step === 0 && createConflict) existing = true;
      if (step === 0 && existing) return invalid(['modelId'], 'open_project_exists');
      if (action.action === 'logLifecycle.projectSetStage') {
        workspaceStage = 'kickoff';
        return { ...saved({ version: '2' }), version: '2' };
      }
      if (step === fail && !tried) {
        if (unknown) {
          if (step === 0) {
            existing = true;
            workspaceStage = 'kickoff';
            committedCreateKey = action.idempotencyKey;
          }
          throw new Error('simulated lost response');
        }
        if (expired) return step === 2
          ? invalid(['logUploads', 'attachmentIds', String(refusalIndex)], 'not_found')
          : invalid(['attachmentIds', String(refusalIndex)], 'invalid');
        return invalid([], 'malformed');
      }
      if (step === 0) {
        existing = true;
        workspaceStage = 'kickoff';
        return saved(missingCreateReceipt ? null : { projectId, version: '2' });
      }
      if (step === 1) return saved({ attachmentIds: (action.input as { attachmentIds: string[] }).attachmentIds });
      if (step === 2 && advanceBeforeOpen) {
        workspaceStage = 'alpha';
        if ((action.input as Record<string, unknown>).expectedStage === 'kickoff') return invalid(['expectedStage'], 'project_stage_changed');
      }
      if (step === 2 && startLogRefusal) return invalid(['logUploads', 'attachmentIds', '0'], startLogRefusal);
      if (step === 2) {
        roundOpened = true;
        return saved({ roundId, seq: 1 });
      }
      return saved({ requestId: modelId, version: '1' });
    },
  });
  window.history.replaceState(null, '', workspace ? `/logDev/log-model-project/${projectId}?v=1` : `/logDev/log-models?v=1${key ? `&register=${key}` : ''}${scoped ? '&scopeId=MEM' : ''}`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={createFakeSavedViewStore()}>
    {scoped && <ScopeControls />}{proofFixture?.holdRefresh && <RefreshModels />}
    {legacyDraft ? <LegacyDraftFixture seed={() => Boolean(seedLegacy)} /> : <RoutedLifecycle />}
  </PlatformProvider></I18nProvider>);
  return {
    actions, modelReads,
    refresh: ({ expire = false, revokeRound = false, userId = ownerId, modelRead, scopeValidation, logInspection }: {
      expire?: boolean; revokeRound?: boolean; userId?: string; modelRead?: Promise<void>; scopeValidation?: Promise<void>; logInspection?: Promise<void>;
    } = {}) => act(() => {
      seedLegacy = false;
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
const syntheticFileContents = 'synthetic';
function pick(accept: string, names: string[]) {
  const input = document.querySelector(`input[type="file"][accept${accept === '.gz,.zip' ? '=' : '*='}"${accept}"]`)!;
  fireEvent.change(input, { target: { files: names.map(name => new File([syntheticFileContents], name)) } });
}
async function review({ documents = false, logs = false } = {}) {
  await ready();
  if (documents) {
    pick('.pdf', ['spec.pdf']);
    await within(await screen.findByRole('list', { name: '선택한 파일 1개' })).findByText('spec.pdf');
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

it('describes the disabled Next button while received logs are uploading', async () => {
  let finish!: () => void;
  const beforeUpload = new Promise<void>(resolve => { finish = resolve; });
  mount({ beforeUpload });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  expect(button('다음')).toBeDisabled();
  expect(button('다음')).toHaveAccessibleDescription('2개 대기 중 — 모두 올라가면 다음으로 갈 수 있습니다');
  await act(async () => finish());
  expect(button('다음')).toBeEnabled();
  expect(button('다음')).not.toHaveAccessibleDescription();
});

it.each(['resume', 'blocked', 'lost', 'retired', 'retarget'] as const)('holds a completed log upload during Model reproof (%s)', async disposition => {
  let finishUpload!: () => void;
  let revealModel!: () => void;
  const beforeUpload = new Promise<void>(resolve => { finishUpload = resolve; });
  const modelHold = new Promise<void>(resolve => { revealModel = resolve; });
  let holding = false;
  let modelOutcome: 'error' | 'forbidden' | undefined;
  const beforeInspection = vi.fn();
  const size = new Blob([syntheticFileContents]).size;
  const uploadOverride = vi.fn(async (name: string): Promise<UploadFileResponse> => {
    await beforeUpload;
    return { ...saved(null), data: { id: logIds[0]!, name, size, mimeType: 'application/gzip' } };
  });
  const holdRefresh = vi.fn(async () => { if (holding) await modelHold; });
  const { refresh } = mount({ beforeInspection, uploadOverride, proofFixture: { holdRefresh, modelOutcome: () => modelOutcome } });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 1));
  await waitFor(() => expect(uploadOverride).toHaveBeenCalledOnce());
  const previousReads = holdRefresh.mock.calls.length;
  holding = true;
  click('Refresh Models fixture');
  await waitFor(() => expect(holdRefresh).toHaveBeenCalledTimes(previousReads + 1));
  expect(screen.queryByText(model.code, { exact: false })).toBeNull();
  await act(async () => finishUpload());
  expect(beforeInspection).not.toHaveBeenCalled();
  if (disposition === 'retired') refresh({ userId: 'other-actor' });
  if (disposition === 'retarget') {
    act(() => {
      window.history.pushState(null, '', `?v=1&register=${projectId}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: '다음' })).toBeNull());
  }
  if (disposition === 'blocked') modelOutcome = 'error';
  if (disposition === 'lost') modelOutcome = 'forbidden';
  await act(async () => revealModel());
  if (disposition === 'blocked') {
    expect(beforeInspection).not.toHaveBeenCalled();
    modelOutcome = undefined;
    click('Refresh Models fixture');
  }
  if (disposition === 'resume' || disposition === 'blocked') {
    const list = await screen.findByRole('list', { name: '선택한 파일 1개' });
    const row = within(within(list).getByRole('listitem'));
    expect(row.getByText(logNames[0]!)).toBeVisible();
    expect(row.getByText(`${size} B`)).toBeVisible();
    expect(row.getByRole('button', { name: `${logNames[0]} 선택에서 제거` })).toBeEnabled();
    expect(beforeInspection).toHaveBeenCalledExactlyOnceWith(logIds.slice(0, 1));
  } else {
    expect(beforeInspection).not.toHaveBeenCalled();
  }
  expect(uploadOverride).toHaveBeenCalledOnce();
});

it('restores the selected archive name when the receipt name is normalized', async () => {
  const selected = 'station\\west.zip';
  const normalized = 'stationwest.zip';
  let finishUpload!: () => void;
  let revealModel!: () => void;
  const uploadHold = new Promise<void>(resolve => { finishUpload = resolve; });
  const modelHold = new Promise<void>(resolve => { revealModel = resolve; });
  let holding = false;
  const holdRefresh = vi.fn(async () => { if (holding) await modelHold; });
  const beforeInspection = vi.fn();
  const size = new Blob([syntheticFileContents]).size;
  const uploadOverride = vi.fn(async (): Promise<UploadFileResponse> => {
    await uploadHold;
    return { ...saved(null), data: { id: logIds[0]!, name: normalized, size, mimeType: 'application/zip' } };
  });
  mount({ beforeInspection, uploadOverride, proofFixture: { holdRefresh }, fileDownloadHref: id => `/api/files/${id}` });
  await ready();
  click('다음');
  pick('.gz,.zip', [selected]);
  await waitFor(() => expect(uploadOverride).toHaveBeenCalledExactlyOnceWith(selected, expect.any(String)));
  holding = true;
  const previousReads = holdRefresh.mock.calls.length;
  click('Refresh Models fixture');
  await waitFor(() => expect(holdRefresh).toHaveBeenCalledTimes(previousReads + 1));
  expect(screen.queryByText(model.code, { exact: false })).toBeNull();
  await act(async () => finishUpload());
  expect(beforeInspection).not.toHaveBeenCalled();
  await act(async () => revealModel());
  const row = within(within(await screen.findByRole('list', { name: '선택한 파일 1개' })).getByRole('listitem'));
  const download = row.getByRole('link', { name: selected });
  expect(download).toBeVisible();
  expect(download).toHaveAttribute('href', `/api/files/${logIds[0]}`);
  expect(download).toHaveAttribute('download', normalized);
  expect(row.queryByText(normalized)).toBeNull();
  expect(row.getByText(`${size} B`)).toBeVisible();
  expect(screen.getByRole('button', { name: '다음' })).toBeEnabled();
  expect(row.getByRole('button', { name: `${selected} 선택에서 제거` })).toBeEnabled();
  expect(beforeInspection).toHaveBeenCalledExactlyOnceWith(logIds.slice(0, 1));
  expect(uploadOverride).toHaveBeenCalledOnce();
});

it('applies an inspection already in flight only after the same Model proves again', async () => {
  let finishInspection!: () => void;
  let revealModel!: () => void;
  const inspected = new Promise<void>(resolve => { finishInspection = resolve; });
  const modelHold = new Promise<void>(resolve => { revealModel = resolve; });
  let holding = false;
  const holdRefresh = vi.fn(async () => { if (holding) await modelHold; });
  const beforeInspection = vi.fn(() => inspected);
  mount({ beforeInspection, proofFixture: { holdRefresh } });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 1));
  await waitFor(() => expect(beforeInspection).toHaveBeenCalledOnce());
  holding = true;
  const previousReads = holdRefresh.mock.calls.length;
  click('Refresh Models fixture');
  await waitFor(() => expect(holdRefresh).toHaveBeenCalledTimes(previousReads + 1));
  await act(async () => finishInspection());
  expect(screen.queryByRole('button', { name: `${logNames[0]} 선택에서 제거` })).toBeNull();
  await act(async () => revealModel());
  await waitFor(() => expect(button('다음')).toBeEnabled());
  expect(screen.getByText(logNames[0]!)).toBeVisible();
  expect(beforeInspection).toHaveBeenCalledOnce();
});

it('ignores delayed Registration inspection after the log batch owner leaves', async () => {
  let finishInspection!: () => void;
  const inspection = new Promise<void>(resolve => { finishInspection = resolve; });
  const beforeInspection = vi.fn(() => inspection);
  const { actions } = mount({ beforeInspection });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 1));
  await waitFor(() => expect(beforeInspection).toHaveBeenCalledExactlyOnceWith(logIds.slice(0, 1)));
  click('취소');
  await waitFor(() => expect(new URLSearchParams(location.search).get('register')).toBeNull());
  await act(async () => finishInspection());
  expect(screen.queryByText(logNames[0]!)).toBeNull();
  expect(beforeInspection).toHaveBeenCalledOnce();
  expect(actions).toEqual([]);
});

it('describes both counts until the failed received log is retried in registration', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let attempts = 0;
  mount({ uploadOverride: name => {
    if (name === logNames[1]) return pending;
    if (attempts++ === 0) return { ...saved(null), data: null, outcome: 'error' };
    return undefined;
  } });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(button('다음')).toBeDisabled();
  await waitFor(() => expect(button('다음')).toHaveAccessibleDescription('1개 대기 중 · 1개 실패 — 실패한 파일은 다시 시도하세요'));

  await act(async () => finish());
  expect(button('다음')).toBeDisabled();
  expect(button('다음')).toHaveAccessibleDescription('0개 대기 중 · 1개 실패 — 실패한 파일은 다시 시도하세요');

  fireEvent.click(retry);
  await waitFor(() => {
    expect(button('다음')).toBeEnabled();
    expect(button('다음')).not.toHaveAccessibleDescription();
  });
});

it.each(['remove', 'replace', 'cancel'] as const)('retains 23 stored registration files and handles %s', async recovery => {
  const badNames = ['bad.gz', 'also-bad.gz'];
  const uploadOverride = vi.fn((name: string) => badNames.includes(name)
    ? { ...saved(null), data: null, outcome: 'invalid' as const, fieldErrors: [{ path: ['file'], code: 'invalid_archive' }] }
    : undefined);
  const { actions } = mount({ uploadOverride });
  await ready();
  click('다음');
  pick('.gz,.zip', [...logNames.slice(0, 23), badNames[0]!]);
  await waitFor(() => expect(document.body.textContent).toContain('24개 중 23개 올림 · 대기 0 · 실패 1'));
  expect(button('다음')).toBeDisabled();
  expect(actions).toHaveLength(0);
  const row = (name: string) => within(screen.getByText(name).closest('li')!);
  if (recovery === 'cancel') {
    click('올리기 취소');
    expect(document.body.textContent).toContain('이미 올라간 파일 23개');
    expect(button('로그 없이 등록')).toBeEnabled();
    click('로그 없이 등록');
    click('등록');
    await waitFor(() => expect(location.pathname).toContain(projectId));
    expect(actions.map(action => action.action)).toEqual([steps[0]]);
    return;
  }
  if (recovery === 'remove') fireEvent.click(row(badNames[0]!).getByRole('button', { name: '목록에서 지우기' }));
  else {
    fireEvent.click(row(badNames[0]!).getByRole('button', { name: '다른 파일 선택' }));
    pick('.gz,.zip', [badNames[1]!]);
    await screen.findByText(badNames[1]!);
    await waitFor(() => expect(document.body.textContent).toContain('24개 중 23개 올림 · 대기 0 · 실패 1'));
    expect(button('다음')).toBeDisabled();
    fireEvent.click(row(badNames[1]!).getByRole('button', { name: '다른 파일 선택' }));
    pick('.gz,.zip', [logNames[23]!]);
  }
  await waitFor(() => expect(button('다음')).toBeEnabled());
  expect(actions).toHaveLength(0);
  click('다음');
  const confirm = await screen.findByRole('button', { name: '등록하고 자동 검증 시작' });
  expect(actions).toHaveLength(0);
  fireEvent.click(confirm);
  await waitFor(() => expect(actions.find(action => action.action === steps[2])?.input).toMatchObject({
    logUploads: { attachmentIds: logIds.slice(0, recovery === 'remove' ? 23 : 24) },
  }));
  expect(uploadOverride).toHaveBeenCalledTimes(recovery === 'remove' ? 24 : 26);
});

it('allows skipping immediately after cancelling an occupied registration upload', async () => {
  let finish!: () => void;
  const beforeUpload = new Promise<void>(resolve => { finish = resolve; });
  const uploadOverride = vi.fn();
  const { actions } = mount({ beforeUpload, uploadOverride });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 4));
  await waitFor(() => expect(uploadOverride).toHaveBeenCalledTimes(2));
  click('올리기 취소');
  expect(document.body.textContent).toContain('파일 4개 올리기를 취소했습니다.');
  click('로그 없이 등록');
  await act(async () => finish());
  click('등록');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
  expect(uploadOverride).toHaveBeenCalledTimes(2);
});

it.each(['refused', 'failed'] as const)('describes Next during inspection and after it has %s', async result => {
  let finish!: () => void;
  let fail!: () => void;
  const inspection = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = () => reject(new Error('inspection unavailable'));
  });
  mount({ beforeInspection: () => inspection, refused: result === 'refused' });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  await waitFor(() => expect(button('다음')).toHaveAccessibleDescription('파일 묶음 확인 중'));
  await act(async () => result === 'refused' ? finish() : fail());
  expect(button('다음')).toBeDisabled();
  expect(button('다음')).toHaveAccessibleDescription(result === 'refused'
    ? '거절되거나 실패한 파일을 지우거나 다른 파일을 선택하세요.'
    : '저장된 파일을 검사하지 못했습니다. 계속하여 다시 검사할 수 있습니다.');
});

it('clears two relogin refusals without delivering an empty registration batch and isolates a new session', async () => {
  const { refresh, actions } = mount({
    uploadOverride: () => ({ ...saved(null), outcome: 'unknown', data: null, message: 'upload_relogin_required' }),
  });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  await waitFor(() => expect(document.body.textContent).toContain('2개 중 0개 올림 · 대기 0 · 실패 2'));
  const remove = (name: string) => fireEvent.click(within(screen.getByText(name).closest('li')!).getByRole('button', { name: '목록에서 지우기' }));
  remove(logNames[0]!);
  expect(button('로그 없이 등록')).toBeDisabled();
  remove(logNames[1]!);
  expect(button('로그 없이 등록')).toBeEnabled();
  expect(actions).toHaveLength(0);
  pick('.gz,.zip', [logNames[2]!]);
  await waitFor(() => expect(screen.getByText(logNames[2]!)).toBeVisible());
  refresh({ userId: modelId });
  await ready();
  click('다음');
  expect(screen.queryByText(logNames[2]!)).toBeNull();
  expect(button('로그 없이 등록')).toBeEnabled();
  expect(actions).toHaveLength(0);
});

it.each(['last file', 'all files'] as const)('clears the upload summary when removing %s from staged registration logs', async clear => {
  mount();
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 1));
  const staged = await screen.findByRole('list', { name: '선택한 파일 1개' });
  expect(document.body.textContent).toContain('올라간 파일 1개');
  if (clear === 'last file') fireEvent.click(within(staged).getByRole('button', { name: `${logNames[0]} 선택에서 제거` }));
  else click('선택한 파일 모두 지우기');
  expect(staged).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain('올라간 파일 1개');
  expect(button('로그 없이 등록')).toBeEnabled();
});


it.each(['remove', 'replace'] as const)('recovers a stored archive beyond the registration Round budget by %s', async repair => {
  const inspections = vi.fn();
  const uploadOverride = vi.fn((_name: string, _key: string) => undefined);
  const { actions } = mount({ budgetInspection: true, beforeInspection: inspections, uploadOverride });
  const original = logIds.slice(0, 11);
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 11));
  const row = within((await screen.findByText('차수 로그 한도 초과')).closest('li')!);
  expect(row.getByText(logNames[10]!)).toBeVisible();
  expect(button('다음')).toBeDisabled();
  expect(actions).toHaveLength(0);
  if (repair === 'remove') fireEvent.click(row.getByRole('button', { name: '목록에서 지우기' }));
  else {
    fireEvent.click(row.getByRole('button', { name: '다른 파일 선택' }));
    pick('.gz,.zip', [logNames[11]!]);
  }
  await waitFor(() => expect(button('다음')).toBeEnabled());
  const clean = repair === 'remove' ? original.slice(0, 10) : [...original.slice(0, 10), logIds[11]];
  expect(inspections.mock.calls).toEqual([[original], [clean]]);
  expect(uploadOverride).toHaveBeenCalledTimes(repair === 'remove' ? 11 : 12);
  if (repair === 'replace') expect(uploadOverride.mock.lastCall?.[1]).not.toBe(uploadOverride.mock.calls.find(([name]) => name === logNames[10])?.[1]);
  click('다음');
  expect(actions).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button', { name: '등록하고 자동 검증 시작' }));
  await waitFor(() => expect(actions.find(action => action.action === steps[2])?.input).toMatchObject({ logUploads: { attachmentIds: clean } }));
  expect(actions.filter(action => action.action === steps[2])).toHaveLength(1);
});

it('retries registration inspection using the held receipt without uploading again', async () => {
  const beforeInspection = vi.fn().mockRejectedValueOnce(new Error('inspection unavailable'));
  const uploadOverride = vi.fn();
  const { actions } = mount({ beforeInspection, uploadOverride });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 1));
  fireEvent.click(await screen.findByRole('button', { name: '계속' }));
  await waitFor(() => expect(button('다음')).toBeEnabled());
  expect(beforeInspection.mock.calls).toEqual([[logIds.slice(0, 1)], [logIds.slice(0, 1)]]);
  expect(uploadOverride).toHaveBeenCalledTimes(1);
  expect(actions).toHaveLength(0);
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
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, 1));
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
    if (accept === '.gz,.zip') {
      expect(within(row).queryByRole('alert')).toBeNull();
      expect(row).toHaveTextContent(/지원하는|올릴 수/);
      expect(button('다음')).toHaveAccessibleDescription('거절되거나 실패한 파일을 지우거나 다른 파일을 선택하세요.');
      const count = '1개 중 0개 올림 · 대기 0 · 실패 1';
      const notice = screen.getByText(count, { exact: false, selector: 'p:not([role])' });
      expect(notice).toBeVisible();
      expect(notice.closest('.sr-only')).toBeNull();
      expect(row.compareDocumentPosition(notice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      const [status, ...duplicates] = screen.getAllByRole('status').filter(element => element.textContent?.includes(count));
      expect(duplicates).toHaveLength(0);
      expect(status).toHaveAttribute('aria-live', 'polite');
      return;
    }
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

it('sends real adapter payloads for all four ordered writes and lands on the workspace', async () => {
  const { actions } = mount();
  await review({ documents: true, logs: true });
  expect(screen.getByText('24개')).toBeVisible();
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual(steps);
  expect(await screen.findByRole('heading', { name: 'MODEL-A · 개발 건' })).toBeVisible();
  expect(actions.map(action => action.input)).toEqual([
    { modelId, kind: 'new', ownerActorId: ownerId, targetDate: null, softwareId: null, kickoff: { reason: '등록 시작' } },
    { projectId, attachmentIds: [modelId] },
    { projectId, expectedStage: 'kickoff', logUploads: { attachmentIds: logIds } },
    { roundId, priority: 1 },
  ]);
});

it.each([
  [false, false, steps.slice(0, 1)],
  [true, false, steps.slice(0, 2)],
  [false, true, [...steps.slice(0, 1), ...steps.slice(2)]],
] as const)('skips absent batches (documents=%s, logs=%s)', async (documents, logs, expected) => {
  const { actions } = mount({ round: documents || logs });
  await review({ documents, logs });
  click(logs ? '등록하고 자동 검증 시작' : '등록');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual(expected);
  if (!documents && !logs) expect(await screen.findByRole('button', { name: '설비 자료 0개' })).toBeVisible();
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
  const { actions } = mount({ fail: 2, unknown: true });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await screen.findByRole('alert');
  click('다시 시도');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[2], steps[2], steps[3]]);
  expect(actions[1]?.idempotencyKey).toBe(actions[2]?.idempotencyKey);
});

it('blocks start when one archive is refused', async () => {
  const { actions } = mount({ refused: true });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  await waitFor(() => expect(screen.getByText(logNames[1]!).closest('li')).toHaveTextContent('이미 연결된 파일입니다.'));
  expect(button('다음')).toBeDisabled();
  expect(button('로그 없이 등록')).toBeDisabled();
  expect(actions).toEqual([]);
});

it('shows the expired material by file after a generation remount', async () => {
  const { actions, refresh } = mount({ fail: 1, expired: true });
  await ready();
  pick('.pdf', ['spec.pdf']);
  await within(await screen.findByRole('list', { name: '선택한 파일 1개' })).findByText('spec.pdf');
  refresh();
  await screen.findByText('파일 1');
  click('다음');
  click('로그 없이 등록');
  click('등록');
  expect(await screen.findByRole('alert')).toHaveTextContent('파일 1');
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, 2));
});

it('restores only input after a partial success and links the existing workspace immediately', async () => {
  const { actions, refresh } = mount({ fail: 1 });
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
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, 2));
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
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[0]]);
  expect(actions[0]?.idempotencyKey).toEqual(expect.any(String));
  expect(actions[1]?.idempotencyKey).toBe(actions[0]?.idempotencyKey);
  expect(actions[1]?.input).toEqual(actions[0]?.input);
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

it.each(['remove', 'replace'] as const)('repairs a mixed restored log draft by %s with a positional label', async repair => {
  const inspections = vi.fn();
  const uploads = vi.fn();
  const { actions, refresh } = mount({ beforeInspection: inspections, uploadOverride: uploads });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  await screen.findByRole('list', { name: '선택한 파일 2개' });
  refresh({ expire: true });
  await ready();
  click('다음');
  click('다음');
  const reason = await screen.findByText('올린 파일을 사용할 수 없습니다. 다시 올려 주세요.');
  const row = within(reason.closest('li')!);
  expect(row.getByText('파일 2')).toBeVisible();
  expect(button('다음')).toBeDisabled();
  const oldUploads = uploads.mock.calls.length;
  // The new archive is usable even though the original positional receipt expired.
  if (repair === 'replace') {
    fireEvent.click(row.getByRole('button', { name: '다른 파일 선택' }));
    pick('.gz,.zip', [logNames[2]!]);
  } else fireEvent.click(row.getByRole('button', { name: '목록에서 지우기' }));

  await waitFor(() => expect(button('다음')).toBeEnabled());
  const clean = repair === 'remove' ? logIds.slice(0, 1) : [logIds[0], logIds[2]];
  expect(inspections.mock.calls.map(([ids]) => ids)).toEqual([logIds.slice(0, 2), logIds.slice(0, 2), clean]);
  expect(uploads.mock.calls.slice(oldUploads).map(([name]) => name)).toEqual(repair === 'remove' ? [] : [logNames[2]]);
  click('다음');
  expect(actions).toEqual([]);
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(actions.find(action => action.action === steps[2])?.input).toMatchObject({ logUploads: { attachmentIds: clean } }));
});

it('keeps the original positional labels while inspecting a reduced restored draft', async () => {
  const { refresh } = mount();
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 3));
  await screen.findByRole('list', { name: '선택한 파일 3개' });

  let finishInspection!: () => void;
  const logInspection = new Promise<void>(resolve => { finishInspection = resolve; });
  refresh({ logInspection });
  await ready();
  click('다음');
  const original = screen.getByRole('list', { name: '선택한 파일 3개' });
  await act(async () => fireEvent.click(within(original).getByRole('button', { name: '파일 1 선택에서 제거' })));

  const remaining = screen.getByRole('list', { name: '선택한 파일 2개' });
  const labels = () => within(remaining).getAllByRole('listitem').map(row => within(row).getByText(/^파일 [0-9]+$/).textContent);
  expect(labels()).toEqual(['파일 2', '파일 3']);
  await act(async () => finishInspection());
  expect(labels()).toEqual(['파일 2', '파일 3']);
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
  expect(list).not.toBeInTheDocument();
  expect(button('다음')).toBeDisabled();
  fireEvent.click(within(refusal.closest('li')!).getByRole('button', { name: '목록에서 지우기' }));
  expect(await screen.findByRole('list', { name: '선택한 파일 23개' })).toHaveClass('max-h-40', 'overflow-y-auto');
  expect(screen.queryByText(/파일이 거절되면 묶음 전체/)).not.toBeInTheDocument();
});

it.each([
  ['materials', '.txt', '다음'],
  ['logs', '.gz,.zip', '로그 없이 등록'],
])('releases the %s step when its only refused upload is removed', async (step, accept, action) => {
  mount();
  await ready();
  if (step === 'logs') click('다음');
  pick(accept, ['refused.exe']);
  fireEvent.click(await screen.findByRole('button', { name: '목록에서 지우기' }));
  expect(button(action)).toBeEnabled();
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
  expect(actions.find(action => action.action === steps[2])?.input).toMatchObject({
    logUploads: { attachmentIds: [logIds[1]] },
  });
});

it('reports the retained archive count and recovery after inspection refuses one file', async () => {
  mount({ refused: true });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames);
  expect(await screen.findByText(/24개 중 23개 올림 · 대기 0 · 실패 1/, { selector: 'p:not([role])' })).toBeVisible();
  expect(within((await screen.findByText(logNames[1]!)).closest('li')!).getByRole('button', { name: '목록에서 지우기' })).toBeEnabled();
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
    await waitFor(() => expect(screen.getByText(logNames[1]!).closest('li')).toHaveTextContent(reason));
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
  const createRow = within(screen.getByRole('list', { name: '시작하면 할 일' })).getByRole('listitem');
  expect(createRow).toHaveTextContent(/개발 건 등록 및 착수.*시작 전/);
  expect(createRow).not.toHaveAttribute('aria-current');
});

it('marks completed, active, failed and pending writes as the cursor moves', async () => {
  let release!: () => void;
  const materialWrite = new Promise<void>(resolve => { release = resolve; });
  mount({ fail: 1, beforeWrite: step => step === 1 ? materialWrite : undefined });
  await review({ documents: true, logs: true });
  const list = screen.getByRole('list', { name: '시작하면 할 일' });
  const [create, attach, open, request] = within(list).getAllByRole('listitem');
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(attach).toHaveTextContent('진행 중'));
  expect(attach).toHaveAttribute('aria-current', 'step');
  expect(create).toHaveTextContent('완료');
  expect(open).toHaveTextContent('시작 전');
  expect(request).toHaveTextContent('시작 전');
  await act(async () => release());
  expect(attach).toHaveTextContent('실패 — 다시 시도');
  expect(button('다시 시도')).toBeEnabled();
});


it.each([
  ['removed document', '.pdf', documentNames, 1, 0],
  ['removed log', '.gz,.zip', logNames, 2, 0],
  ['remaining log', '.gz,.zip', logNames, 2, 1],
] as const)('tracks the %s write refusal and retries only the remaining file', async (_case, accept, names, fail, refusalIndex) => {
  const { actions } = mount({ fail, expired: true, refusalIndex });
  const removed = names[0]!;
  const kept = names[1]!;
  const logs = fail === 2;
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
  const input = (attachmentIds: string[]) => logs ? { expectedStage: 'kickoff', logUploads: { attachmentIds } } : { attachmentIds };
  expect(writes.map(action => action.input)).toEqual([
    { projectId, ...input(logIds.slice(0, 2)) },
    { projectId, ...input(logIds.slice(1, 2)) },
  ]);
  expect(writes[0]!.idempotencyKey).not.toBe(writes[1]!.idempotencyKey);
  expect(actions.map(action => action.action)).toEqual(logs ? [steps[0], steps[2], steps[2], steps[3]] : [steps[0], steps[1], steps[1]]);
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

it('moves focus across middle, last and only staged documents to the chooser (#5063)', async () => {
  mount();
  await ready();
  pick('.pdf', ['spec-a.pdf', 'spec-b.pdf', 'spec-c.pdf']);
  const staged = await screen.findByRole('list', { name: '선택한 파일 3개' });
  const removeB = within(staged).getByRole('button', { name: 'spec-b.pdf 선택에서 제거' });
  removeB.focus();
  await userEvent.keyboard('{Enter}');
  expect(within(staged).getByRole('button', { name: 'spec-c.pdf 선택에서 제거' })).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  expect(within(staged).getByRole('button', { name: 'spec-a.pdf 선택에서 제거' })).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  expect(staged).not.toBeInTheDocument();
  const chooser = within(screen.getByRole('group', { name: '자료 파일 끌어 놓기' })).getByRole('button', { name: '파일 선택' });
  expect(chooser).toHaveFocus();
});

it.each(['remove', 'next'] as const)('keeps staged logs when %s is attempted during a folder read', async action => {
  const inspections = vi.fn();
  const uploads = vi.fn();
  const { actions, refresh } = mount({ beforeInspection: inspections, uploadOverride: uploads });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 2));
  await screen.findByRole('list', { name: '선택한 파일 2개' });
  refresh();
  await ready();
  click('다음');
  const staged = screen.getByRole('list', { name: '선택한 파일 2개' });
  const zone = screen.getByRole('group', { name: '받은 로그 또는 폴더 끌어 놓기' });
  const chooser = within(zone).getByRole('button', { name: '파일 선택' });
  let finishRead!: (entries: FileSystemEntry[]) => void;
  const readEntries = vi.fn((read: typeof finishRead) => { finishRead = read; });
  const directory = { name: 'logs', isDirectory: true, createReader: () => ({ readEntries }) };
  fireEvent.drop(zone, { dataTransfer: {
    types: ['Files'], files: [], items: [{ kind: 'file', webkitGetAsEntry: () => directory }],
  } });
  expect(readEntries).toHaveBeenCalledOnce();

  const attempt = () => action === 'next' ? click('다음')
    : fireEvent.click(within(staged).getByRole('button', { name: '파일 1 선택에서 제거' }));
  await act(async () => { attempt(); });
  expect(screen.getByRole('list', { name: '선택한 파일 2개' })).toBe(staged);
  expect(screen.getByText('지금은 파일을 검사할 수 없습니다. 잠시 뒤 다시 시도하세요.')).toBeVisible();
  expect(chooser).toHaveAttribute('aria-busy', 'true');
  expect(inspections).toHaveBeenCalledOnce();

  await act(async () => finishRead([]));
  expect(chooser).not.toHaveAttribute('aria-busy');
  attempt();
  if (action === 'remove') {
    await screen.findByRole('list', { name: '선택한 파일 1개' });
    await waitFor(() => expect(button('다음')).toBeEnabled());
    click('다음');
  }
  const confirm = await screen.findByRole('button', { name: '등록하고 자동 검증 시작' });
  const expected = action === 'remove' ? logIds.slice(1, 2) : logIds.slice(0, 2);
  expect(inspections.mock.calls.map(([ids]) => ids)).toEqual([logIds.slice(0, 2), expected]);
  expect(uploads).toHaveBeenCalledTimes(2);
  expect(actions).toEqual([]);
  fireEvent.click(confirm);
  await waitFor(() => expect(actions.find(write => write.action === steps[2])?.input).toMatchObject({ logUploads: { attachmentIds: expected } }));
});

it.each(['remove', 'replace'] as const)('repairs a mixed edited log draft by %s and keeps focus', async repair => {
  let release!: () => void;
  const reinspection = new Promise<void>(resolve => { release = resolve; });
  const inspections = vi.fn((ids: string[]) => ids[1] === logIds[2] ? reinspection : undefined);
  const uploads = vi.fn();
  const { actions } = mount({ refuseReducedLogs: true, beforeInspection: inspections, uploadOverride: uploads });
  await ready();
  click('다음');
  pick('.gz,.zip', logNames.slice(0, 3));
  const staged = await screen.findByRole('list', { name: '선택한 파일 3개' });
  within(staged).getByRole('button', { name: `${logNames[0]} 선택에서 제거` }).focus();
  await userEvent.keyboard('{Enter}');
  // The remaining logs are checked again meanwhile: the next row's button has the focus and presses nothing.
  const next = within(staged).getByRole('button', { name: `${logNames[1]} 선택에서 제거` });
  expect(next).toHaveFocus();
  expect(next).toHaveAttribute('aria-disabled', 'true');
  await userEvent.keyboard('{Enter}');
  expect(within(staged).getAllByRole('listitem')).toHaveLength(2);

  const cancel = button('취소');
  if (repair === 'replace') cancel.focus();
  await act(async () => release());

  const uploadRows = screen.getByRole('list', { name: '올리는 파일' });
  const row = within((await within(uploadRows).findByText(logNames[2]!)).closest('li')!);
  expect(button('다음')).toBeDisabled();
  expect(repair === 'replace' ? cancel : uploadRows).toHaveFocus();
  if (repair === 'replace') {
    fireEvent.click(row.getByRole('button', { name: '다른 파일 선택' }));
    pick('.gz,.zip', [logNames[3]!]);
  } else fireEvent.click(row.getByRole('button', { name: '목록에서 지우기' }));

  const clean = repair === 'remove' ? [logIds[1]] : [logIds[1], logIds[3]];
  await waitFor(() => expect(button('다음')).toBeEnabled());
  expect(inspections.mock.calls.map(([ids]) => ids)).toEqual([logIds.slice(0, 3), logIds.slice(1, 3), clean]);
  expect(uploads.mock.calls.slice(3).map(([name]) => name)).toEqual(repair === 'remove' ? [] : [logNames[3]]);
  click('다음');
  expect(actions).toEqual([]);
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(actions.find(action => action.action === steps[2])?.input).toMatchObject({ logUploads: { attachmentIds: clean } }));
});

it('shows plain failure and the existing workspace link after a create conflict', async () => {
  const { actions } = mount({ createConflict: true });
  await review();
  click('등록');
  const link = await screen.findByRole('link', { name: '작업 공간 열기' });
  expect(link).toHaveAttribute('href', expect.stringContaining(projectId));
  expect(button('다시 시도')).toBeDisabled();
  const task = within(screen.getByRole('list', { name: '시작하면 할 일' })).getByRole('listitem');
  expect(within(task).getByText('실패')).toBeVisible();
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
  const task = within(screen.getByRole('list', { name: 'Tasks on start' })).getByRole('listitem');
  expect(within(task).getByText('Failed')).toBeVisible();
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
});

it('explains the stage change and links the workspace when the first Round is refused', async () => {
  const { actions } = mount({ advanceBeforeOpen: true, proofFixture: { project: async () => ({ id: projectId, modelId, stage: 'alpha' }) } });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  expect(await screen.findByRole('alert')).toHaveTextContent('개발 단계가 바뀌었습니다');
  const workspace = await screen.findByRole('link', { name: '작업 공간 열기' });
  expect(workspace).toHaveAttribute('href', expect.stringContaining(`/logDev/log-model-project/${projectId}`));
  expect(button('다시 시도')).toBeDisabled();
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[2]]);
  expect(actions[1]?.input).toMatchObject({ expectedStage: 'kickoff' });
});

it('creates at kickoff with the localized reason before opening the first round', async () => {
  const { actions } = mount();
  await review({ documents: true, logs: true });
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([
    'logLifecycle.projectCreate',
    'logLifecycle.projectMaterialAttach',
    'logLifecycle.roundOpen',
    'logLifecycle.requestCreate',
  ]);
  expect(actions[0]?.input).toMatchObject({ kickoff: { reason: '등록 시작' } });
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
  ]);
  expect(actions[0]?.input).toMatchObject({ kickoff: { reason: 'Registration start' } });
});

it('disables the Logs file picker and associates the upload permission reason', async () => {
  mount({ round: false, workspace: true });
  const logs = await screen.findByRole('region', { name: '받은 로그' });
  const upload = within(logs).getByRole('button', { name: '파일 선택' });
  expect(upload).toBeDisabled();
  expect(upload).toHaveAccessibleDescription(/파일을 올릴 권한이 없습니다\./);
});

it('starts kickoff from an existing registered workspace with project management as the only write permission', async () => {
  const { actions } = mount({ round: false, workspace: true });
  const startKickoff = await screen.findByRole('button', { name: '착수 시작' });
  expect(startKickoff).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '설비 자료 0개' }));
  const materials = screen.getByRole('button', { name: '설비 자료 0개' });
  const materialPanel = document.getElementById(materials.getAttribute('aria-controls') ?? '');
  expect(materialPanel).toBeVisible();
  expect(materialPanel).toHaveTextContent('파일을 올릴 권한이 없습니다.');
  const upload = within(screen.getByRole('group', { name: '자료 파일 끌어 놓기' })).getByRole('button', { name: '파일 선택' });
  expect(upload).toBeDisabled();
  expect(upload).toHaveAccessibleDescription(/파일을 올릴 권한이 없습니다\./);

  fireEvent.click(startKickoff);
  await waitFor(() => expect(screen.queryByRole('button', { name: '착수 시작' })).toBeNull());
  expect(actions).toHaveLength(1);
  expect(actions[0]).toMatchObject({
    action: 'logLifecycle.projectSetStage',
    input: { id: projectId, toStage: 'kickoff', reason: '등록 시작' },
    expectedVersion: '1',
  });
});

it('renders pending received-log rows in file-name order for unsorted picks', async () => {
  const beforeUpload = new Promise<void>(() => {});
  mount({ beforeUpload });
  await ready();
  click('다음');
  pick('.gz,.zip', ['log-10.gz', 'log-2.gz', 'log-1.gz']);
  const first = await screen.findByText('log-1.gz');
  const second = screen.getByText('log-2.gz');
  const tenth = screen.getByText('log-10.gz');
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(second.compareDocumentPosition(tenth) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it.each([true, false])('registration resumes only after matching Project proof (matching Model: %s)', async matches => {
  let releaseModel!: () => void;
  const afterCreate = new Promise<void>(resolve => { releaseModel = resolve; });
  let releaseProject!: () => void;
  const projectHold = new Promise<void>(resolve => { releaseProject = resolve; });
  const project = vi.fn(async () => {
    await projectHold;
    return { id: projectId, modelId: matches ? modelId : roundId, stage: 'kickoff' };
  });
  const { actions } = mount({ proofFixture: { afterCreate, hideProject: true, project } });
  await review({ documents: true });
  click('등록');
  await waitFor(() => expect(actions.map(action => action.action)).toEqual([steps[0]]));
  expect(screen.getByRole('button', { name: '등록' })).toBeDisabled();
  await act(async () => releaseModel());
  await waitFor(() => expect(project).toHaveBeenCalledTimes(1));
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
  await act(async () => releaseProject());
  if (!matches) {
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    expect(button('등록')).toBeDisabled();
    expect(actions.map(action => action.action)).toEqual([steps[0]]);
    expect(project).toHaveBeenCalledTimes(1);
    return;
  }
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[1]]);
  expect(project).toHaveBeenCalledTimes(2);
});

it.each(['match', 'wrong project', 'retired'] as const)('registration waits for reproof and retires old continuation (%s)', async disposition => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const round = vi.fn(async () => {
    await held;
    return { id: roundId, projectId: disposition === 'wrong project' ? modelId : projectId, status: 'open' };
  });
  const { actions, refresh } = mount({ proofFixture: { latestRoundId: modelId, round } });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(round).toHaveBeenCalledTimes(1));
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[2]]);
  expect(actions[1]?.input).toMatchObject({ logUploads: { attachmentIds: logIds } });
  if (disposition === 'retired') refresh({ userId: 'another-actor' });
  await act(async () => release());
  if (disposition === 'match') {
    await waitFor(() => expect(location.pathname).toContain(projectId));
    expect(actions.map(action => action.action)).toEqual([steps[0], steps[2], steps[3]]);
    expect(actions[2]?.input).toMatchObject({ roundId });
  } else {
    if (disposition === 'retired') {
      await waitFor(() => expect(screen.queryByRole('button', { name: '등록하고 자동 검증 시작' })).toBeNull());
    } else {
      await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
      expect(button('등록하고 자동 검증 시작')).toBeDisabled();
    }
    expect(actions.map(action => action.action)).toEqual([steps[0], steps[2]]);
  }
  expect(round).toHaveBeenCalledTimes(1);
});

it('registration keeps the wizard while model banner is concealed', async () => {
  let release!: () => void;
  const afterCreate = new Promise<void>(resolve => { release = resolve; });
  const { actions } = mount({ proofFixture: { afterCreate } });
  await review();
  expect(screen.getByText(model.code, { exact: false })).toBeVisible();
  const submit = button('등록');
  fireEvent.click(submit);
  await waitFor(() => expect(screen.getByText(model.code, { exact: false })).not.toBeVisible());
  expect(button('등록')).toBe(submit);
  expect(submit).toBeDisabled();
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
  await act(async () => release());
  await waitFor(() => expect(location.pathname).toContain(projectId));
});

it('registration retries exact Project proof without sending create or changing the submitted attachments', async () => {
  const rejectProject = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const project = vi.fn(async () => ({ id: projectId, modelId, stage: 'kickoff' }));
  const { actions } = mount({ proofFixture: { hideProject: true, rejectProject, project } });
  await review({ documents: true });
  click('등록');
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
  expect(button('등록')).toBeDisabled();
  fireEvent.click(retry);
  await waitFor(() => expect(location.pathname).toContain(projectId));
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[1]]);
  expect(actions[1]?.input).toMatchObject({ projectId, attachmentIds: [modelId] });
  expect(rejectProject).toHaveBeenCalledTimes(3);
  expect(project).toHaveBeenCalledTimes(2);
});

it.each([false, true])('registration waits to navigate after a receipt arrives under hold (retired: %s)', async retired => {
  let releaseRequest!: () => void;
  const request = new Promise<void>(resolve => { releaseRequest = resolve; });
  let releaseModels!: () => void;
  const heldModels = new Promise<void>(resolve => { releaseModels = resolve; });
  let hold = false;
  const { actions, refresh } = mount({
    beforeWrite: step => step === 3 ? request : undefined,
    proofFixture: { holdRefresh: async () => { if (hold) await heldModels; } },
  });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  await waitFor(() => expect(actions.map(action => action.action)).toEqual([steps[0], steps[2], steps[3]]));
  hold = true;
  click('Refresh Models fixture');
  await waitFor(() => expect(screen.getByText(model.code, { exact: false })).not.toBeVisible());
  if (retired) refresh({ userId: 'another-actor' });
  await act(async () => releaseRequest());
  expect(location.pathname).toBe('/logDev/log-models');
  await act(async () => releaseModels());
  if (retired) {
    expect(location.pathname).toBe('/logDev/log-models');
    expect(screen.queryByRole('button', { name: '등록하고 자동 검증 시작' })).toBeNull();
  } else {
    await waitFor(() => expect(location.pathname).toContain(projectId));
  }
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[2], steps[3]]);
});

it.each([false, true])('dismisses the open Model-step calendar and protects the date (forced input: %s)', async forceInput => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let hold = false;
  const { modelReads } = mount({ proofFixture: { holdRefresh: async () => { if (hold) await held; } } });
  const input = await ready();
  fireEvent.change(input, { target: { value: '2026-12-20' } });
  click('달력 열기');
  const calendar = await screen.findByRole('table', { name: /2026/ });
  const selectedDay = within(calendar).getByRole('button', { pressed: true });
  const anotherDay = within(calendar).getAllByRole('button').find(day => day !== selectedDay)!;

  hold = true;
  click('Refresh Models fixture');
  await waitFor(() => expect(input).toBeDisabled());
  expect(screen.queryByRole('table', { name: /2026/ })).toBeNull();
  fireEvent.keyDown(anotherDay, { key: 'Enter' });
  fireEvent.click(anotherDay);
  if (forceInput) fireEvent.change(input, { target: { value: '2026-12-21' } });
  else await userEvent.type(input, '2026-12-21');
  expect(modelReads).toEqual([false]);

  await act(async () => release());
  await waitFor(() => expect(input).toBeEnabled());
  expect(screen.queryByRole('table', { name: /2026/ })).toBeNull();
  if (!forceInput) {
    expect(input).toHaveValue('2026-12-20');
    click('달력 열기');
    expect(within(await screen.findByRole('table', { name: /2026/ })).getByRole('button', { pressed: true })).toHaveTextContent('20');
    await userEvent.keyboard('{Escape}');
  }
  click('다음');
  click('로그 없이 등록');
  expect(screen.getByText('목표일', { selector: 'dt' }).nextElementSibling).toHaveTextContent('2026-12-20');
});

it.each([
  { step: 0, result: invalid(['modelId'], 'not_found') },
  { step: 0, result: invalid(['modelId'], 'inactive') },
  { step: 1, result: { ...saved(null), outcome: 'not_found' } as const },
  { step: 2, result: invalid(['projectId'], 'not_found') },
  { step: 3, result: invalid(['roundId'], 'not_found') },
  { step: 3, result: invalid(['roundId'], 'round_closed') },
])('retires registration after current target loss reported by step $step ($result.fieldErrors)', async ({ step, result }) => {
  const { actions } = mount({ writeRefusal: index => index === step ? result : undefined });
  await review({ documents: true, logs: true });
  const submit = button('등록하고 자동 검증 시작');
  fireEvent.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('항목을 찾을 수 없거나 읽을 수 없습니다.');
  expect(submit).toBeDisabled();
  expect(screen.queryByRole('link', { name: '작업 공간 열기' })).toBeNull();
  fireEvent.submit(submit.closest('form')!);
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, step + 1));
  expect(location.pathname).toBe('/logDev/log-models');
});

it.each([true, false])('requires a new exact Project answer after a server stage change (found: %s)', async found => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const project = vi.fn(async () => {
    await held;
    return found ? { id: projectId, modelId, stage: 'alpha' } : null;
  });
  const { actions } = mount({
    proofFixture: { project },
    writeRefusal: step => step === 2 ? invalid(['expectedStage'], 'project_stage_changed') : undefined,
  });
  await review({ logs: true });
  click('등록하고 자동 검증 시작');
  expect(await screen.findByRole('alert')).toHaveTextContent('개발 단계가 바뀌었습니다');
  const retry = button('다시 시도');
  expect(retry).toBeDisabled();
  expect(screen.queryByRole('link', { name: '작업 공간 열기' })).toBeNull();
  await waitFor(() => expect(project).toHaveBeenCalledTimes(1));
  await act(async () => release());
  if (found) {
    const link = await screen.findByRole('link', { name: '작업 공간 열기' });
    expect(link).toHaveAttribute('href', expect.stringContaining(projectId));
  } else {
    expect(await screen.findByRole('alert')).toHaveTextContent('항목을 찾을 수 없거나 읽을 수 없습니다.');
    expect(screen.queryByRole('link', { name: '작업 공간 열기' })).toBeNull();
  }
  expect(retry).toBeDisabled();
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[2]]);
});


it.each([
  { step: 1, receipt: { attachmentIds: [projectId] } },
  { step: 3, receipt: { requestId: 'invalid' } },
])('keeps registration at step $step after an unconfirmed success receipt', async ({ step, receipt }) => {
  const { actions } = mount({ writeRefusal: index => index === step ? saved(receipt) : undefined });
  await review({ documents: true, logs: true });
  click('등록하고 자동 검증 시작');
  expect(await screen.findByRole('button', { name: '다시 시도' })).toBeDisabled();
  expect(actions.map(action => action.action)).toEqual(steps.slice(0, step + 1));
  expect(location.pathname).toBe('/logDev/log-models');
});


it.each([true, false])('withholds Request when the exact Round is closed or absent (closed: %s)', async closed => {
  const round = vi.fn(async () => closed ? { id: roundId, projectId, status: 'closed' } : null);
  const { actions } = mount({ proofFixture: { latestRoundId: modelId, round } });
  await review({ logs: true });
  const submit = button('등록하고 자동 검증 시작');
  fireEvent.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('항목을 찾을 수 없거나 읽을 수 없습니다.');
  expect(round).toHaveBeenCalledTimes(1);
  expect(submit).toBeDisabled();
  expect(screen.queryByRole('link', { name: '작업 공간 열기' })).toBeNull();
  expect(actions.map(action => action.action)).toEqual([steps[0], steps[2]]);
});


it.each(['ownerActorId', 'softwareId'])('returns a create refusal for %s to the editable Model step', async field => {
  const { actions } = mount({ writeRefusal: step => step === 0 ? invalid([field], 'not_found') : undefined });
  await review();
  click('등록');
  expect(await screen.findByRole('combobox', { name: field === 'ownerActorId' ? '담당자' : 'SW 버전' }))
    .toHaveAccessibleDescription(expect.stringContaining('찾을 수 없'));
  expect(actions.map(action => action.action)).toEqual([steps[0]]);
});

const closedModelProject = { projectId, stage: 'completed', latestRound: null } as const;
const projectKind = () => screen.getByRole('combobox', { name: '개발 종류' });

function kindFixture() {
  let barrier: Promise<void> | undefined;
  let modelProject: Model['project'] = null;
  const host = mount({ proofFixture: { holdRefresh: () => barrier!, modelProject: () => modelProject } });
  return {
    ...host,
    recheck: () => {
      const held = deferred();
      barrier = held.promise;
      click('Refresh Models fixture');
      return async () => {
        modelProject = closedModelProject;
        await act(async () => { held.resolve(); });
      };
    },
  };
}

it('derives an untouched registration kind from the current Model answer', async () => {
  const { recheck } = kindFixture();
  await ready();
  expect(projectKind()).toHaveTextContent('신규');
  const answer = recheck();
  await waitFor(() => expect(projectKind()).toBeDisabled());
  expect(projectKind()).not.toHaveTextContent(/신규|재개발/);
  await answer();
  await waitFor(() => expect(projectKind()).toHaveTextContent('재개발'));
});

async function chooseKind(label: string, method: 'keyboard' | 'pointer' = 'pointer') {
  const shims = {
    hasPointerCapture: () => false,
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    scrollIntoView: () => {},
  };
  const original = Object.getOwnPropertyDescriptors(Element.prototype);
  for (const [name, value] of Object.entries(shims)) {
    Object.defineProperty(Element.prototype, name, { configurable: true, value });
  }
  try {
    const user = userEvent.setup();
    projectKind().focus();
    await user.keyboard('{Enter}');
    const option = await screen.findByRole('option', { name: label });
    if (method === 'keyboard') fireEvent.keyDown(option, { key: 'Enter' });
    else await user.click(option);
  } finally {
    for (const name of Object.keys(shims)) {
      if (Object.hasOwn(original, name)) Object.defineProperty(Element.prototype, name, original[name]!);
      else Reflect.deleteProperty(Element.prototype, name);
    }
  }
}

it('retains an explicitly chosen registration kind across Model reproof', async () => {
  const { recheck } = kindFixture();
  await ready();
  await chooseKind('신규', 'keyboard');
  const answer = recheck();
  await waitFor(() => expect(projectKind()).toBeDisabled());
  expect(projectKind()).toHaveTextContent('신규');
  await answer();
  await waitFor(() => expect(projectKind()).toBeEnabled());
  expect(projectKind()).toHaveTextContent('신규');
});

it('restores legacy and current registration draft kinds', async () => {
  const { refresh } = mount({ scoped: true, legacyDraft: true });
  await screen.findByText('MEM valid');
  click('Save legacy kind');
  let held = deferred();
  refresh({ modelRead: held.promise });
  expect(screen.queryByRole('combobox', { name: '개발 종류' })).toBeNull();
  held.resolve();
  await ready();
  expect(projectKind()).toHaveTextContent('재개발');

  await chooseKind('신규');
  expect(projectKind()).toHaveTextContent('신규');
  held = deferred();
  refresh({ modelRead: held.promise });
  expect(screen.queryByRole('combobox', { name: '개발 종류' })).toBeNull();
  held.resolve();
  await ready();
  expect(projectKind()).toHaveTextContent('신규');
});

it('submits the current admitted registration kind', async () => {
  const { actions, recheck } = kindFixture();
  await review();
  const answer = recheck();
  await waitFor(() => expect(button('등록')).toBeDisabled());
  fireEvent.submit(button('등록').closest('form')!);
  expect(actions).toEqual([]);
  await answer();
  await waitFor(() => expect(button('등록')).toBeEnabled());
  click('등록');
  await waitFor(() => expect(actions.map(action => action.input)).toEqual([expect.objectContaining({ modelId, kind: 'redevelopment' })]));
});

it.each([
  ['staged documents', '.pdf', 'spec.pdf', '다시 선택', false],
  ['staged logs', '.gz,.zip', logNames[0]!, '선택한 파일 모두 지우기', false],
  ['documents that were not taken', '.pdf', 'spec.pdf', '다시 선택', true],
] as const)('keeps the focus of the button that clears %s in the attachments, one Tab before the file chooser (#4971)', async (_what, accept, name, label, failed) => {
  mount(failed ? { uploadOverride: file => ({ ...saved(null), data: { id: 'not-a-receipt', name: file, size: 9, mimeType: 'application/pdf' } }) } : {});
  await ready();
  if (accept !== '.pdf') click('다음');
  pick(accept, [name]);
  const clear = await screen.findByRole('button', { name: label });
  clear.focus();
  await userEvent.keyboard('{Enter}');
  expect(clear).not.toBeInTheDocument();
  await waitFor(() => expect(document.activeElement === document.body).toBe(false));
  expect(document.activeElement?.contains(button('파일 선택'))).toBe(true);
  await userEvent.tab();
  expect(button('파일 선택')).toHaveFocus();
});
