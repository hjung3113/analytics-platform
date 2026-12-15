// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { useLayoutEffect, type ComponentProps, type MouseEventHandler } from 'react';
import { groupId, spaceId, type ApiResponse, type MenuAction, type MenuQuery, type RoundWorkspace } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import type { Project, RoundDetail } from '@ap/feature-screens/operator-screens/log-lifecycle';
import {
  actionNamed, endpointNamed, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE,
  PROJECT_MANAGE, ROUND_MANAGE, roundWorkspaceEndpoint,
} from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';

import { actionOk, assertNoExposedSentinels, deferred, errorResponse, okResponse as ok } from './criteria-support';

vi.setConfig({ testTimeout: 30_000 });

// Record callbacks from committed UI props while leaving the original controls and portals in place.
let sendOpening: ((open: boolean) => void) | undefined;
let materialOpening: MouseEventHandler<HTMLButtonElement> | undefined;
let retrying: MouseEventHandler<HTMLButtonElement> | undefined;

vi.mock('@ap/ui', async importOriginal => {
  const ui = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...ui,
    Popover: function ObservedPopover(props: ComponentProps<typeof ui.Popover>) {
      useLayoutEffect(() => { if (props.onOpenChange) sendOpening = props.onOpenChange; }, [props.onOpenChange]);
      return <ui.Popover {...props} />;
    },
    Button: function ObservedButton(props: ComponentProps<typeof ui.Button>) {
      const { children, onClick } = props;
      useLayoutEffect(() => { if (children === 'spec-x8.pdf 삭제') materialOpening = onClick; }, [children, onClick]);
      return <ui.Button {...props} />;
    },
  };
});

vi.mock('@ap/feature-screens/operator-screens/log-lifecycle', async importOriginal => {
  const lifecycle = await importOriginal<typeof import('@ap/feature-screens/operator-screens/log-lifecycle')>();
  return {
    ...lifecycle,
    WriteError: function ObservedWriteError(props: ComponentProps<typeof lifecycle.WriteError>) {
      const { onRetry, result } = props;
      useLayoutEffect(() => { if (result?.retry && onRetry) retrying = onRetry; }, [onRetry, result]);
      return <lifecycle.WriteError {...props} />;
    },
  };
});

function invokeSavedClick(callback: MouseEventHandler<HTMLButtonElement>) {
  // An independent, enabled button supplies the React event even if the original control is gone.
  const probe = render(<button type="button" onClick={callback}>Invoke saved callback</button>);
  fireEvent.click(probe.getByRole('button', { name: 'Invoke saved callback' }));
  probe.unmount();
}

const ID = '14470000-0000-4000-8000-000000008001';
const MAT_ID = '14470000-0000-4000-8000-000000008002';
const AT = '2026-12-01T00:30:00Z';
const HASH = 'a'.repeat(64);

const registry = createRegistry({
  permissions: [PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그 개발', en: 'Log dev' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});

const project: Project = {
  id: ID, modelId: ID, model: { code: 'ETCH-X8', name: '식각 X8', vendorName: '한빛설비' },
  softwareId: null, softwareLabel: 'SW-X8', stage: 'alpha', kind: 'new',
  owner: { id: ID, displayName: '김개발' }, targetDate: '2026-12-31', nextStages: ['beta'],
  reopenTo: null, openRound: { id: ID, seq: 3 }, gateTarget: 'beta', gate: { latest: null }, version: '1',
};

const round: RoundDetail = {
  id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', sampleCount: 1,
  sampleManifestDigest: HASH, specPin: null, note: null, version: '1', createdAt: AT,
  sampleSet: { sourceOwner: 'team', files: [] },
  gateDecisions: [],
  gateAvailability: {
    targetStage: 'beta', projectVersion: '1', reasons: [],
    decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } },
    basis: {},
  },
};

const workspace: RoundWorkspace = {
  project: { ...project, softwareLabel: 'SW-X8', gateAvailability: { allowed: true, reasons: [] } },
  materials: {
    rows: [{ id: MAT_ID, name: 'spec-x8.pdf', sizeBytes: 1024, mimeType: 'application/pdf', uploadedByActorId: ID, linkedAt: AT }],
  },
  rounds: [{
    id: ID, seq: 3, stage: 'alpha', status: 'open', sampleCount: 1, validation: 'pass',
    gateDecision: 'approved', latestRequestCreatedAt: AT, latestCompletedVerdict: 'pass',
    latestAttempt: null, latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null,
    resultSent: null, roundLogFiles: { roundId: ID, seq: 3, rows: [] },
  }],
};

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} data-testid="detail-slot" />;
}

let restoreGeometry: () => void;

beforeEach(() => {
  sendOpening = undefined;
  materialOpening = undefined;
  retrying = undefined;
  restoreGeometry = stubCompactTableGeometry(900);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
});

afterEach(() => {
  cleanup();
  restoreGeometry();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function flushQueries() {
  await act(async () => {
    await settleQueries();
  });
}

describe('X8 — Draft surfaces across save re-reads (comparison with main; B9, C13, S46, S47)', () => {
  it('C13 (S46): WorkspaceSend popover keeps typed recipient, open state, and focus during re-read', async () => {
    let barrier: ReturnType<typeof deferred<void>> | null = null;
    const refreshWs = {
      ...actionNamed('projectUpdate'),
      id: 'criteria.x8.sendRefresh',
      invalidates: [roundWorkspaceEndpoint, endpointNamed('roundDetail')],
    };
    let triggerSave: () => Promise<void> = async () => {};

    function Trigger() {
      const action = useMenuAction(refreshWs);
      triggerSave = async () => { await action.run({ id: ID }, { expectedVersion: '1' }); };
      return null;
    }

    const session = testSession(
      ['platform:view', PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, 'console:access'],
      { user: { id: ID } },
    );
    const adapter = testAdapter({
      session: () => session,
      menuAction: async () => actionOk(),
      menuQuery: async (q: MenuQuery) => {
        if (q.endpoint === 'logLifecycle.roundWorkspace') {
          if (barrier) await barrier.promise;
          return ok(workspace);
        }
        if (q.endpoint === 'logLifecycle.roundDetail') {
          if (barrier) await barrier.promise;
          return ok(round);
        }
        if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
        return ok({ rows: [], total: 0 });
      },
    });

    window.history.replaceState(null, '', `/logDev/log-model-project/${ID}?v=1&stage=send&round=${ID}`);
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry} savedViews={createFakeSavedViewStore()}>
          <DetailPanelSlotProvider>
            <Trigger />
            <LifecyclePage params={{ projectId: ID }} />
            <DetailHost />
          </DetailPanelSlotProvider>
        </PlatformProvider>
      </I18nProvider>,
    );

    const openSend = await screen.findByRole('button', { name: /보냄.*기록/ });
    fireEvent.click(openSend);
    const input = await screen.findByRole('textbox', { name: /받는 사람/ });
    input.focus();
    fireEvent.change(input, { target: { value: 'SNTL-SEND-DRAFT' } });
    expect(input).toHaveValue('SNTL-SEND-DRAFT');
    expect(input).toHaveFocus();

    barrier = deferred<void>();
    await act(async () => { await triggerSave(); });
    await flushQueries();

    // B9 / C13: open popover with typed input must stay mounted, visible, focused, with submit disabled while pending
    const duringInput = screen.queryByRole('textbox', { name: /받는 사람/ });
    expect(duringInput).toBeVisible();
    expect(duringInput).toHaveValue('SNTL-SEND-DRAFT');
    expect(duringInput).toBe(input);
    expect(duringInput).toHaveFocus();

    barrier.resolve();
    await flushQueries();
    expect(screen.getByRole('textbox', { name: /받는 사람/ })).toHaveValue('SNTL-SEND-DRAFT');
  });

  it('C13 (S47): MaterialDeleteDialog keeps typed reason, open state, and focus during re-read', async () => {
    let barrier: ReturnType<typeof deferred<void>> | null = null;
    const refreshWs = {
      ...actionNamed('projectUpdate'),
      id: 'criteria.x8.materialRefresh',
      invalidates: [roundWorkspaceEndpoint],
    };
    let triggerSave: () => Promise<void> = async () => {};

    function Trigger() {
      const action = useMenuAction(refreshWs);
      triggerSave = async () => { await action.run({ id: ID }, { expectedVersion: '1' }); };
      return null;
    }

    const session = testSession(
      ['platform:view', PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, 'console:access'],
      { user: { id: ID } },
    );
    const adapter = testAdapter({
      session: () => session,
      menuAction: async () => actionOk(),
      menuQuery: async (q: MenuQuery) => {
        if (q.endpoint === 'logLifecycle.roundWorkspace') {
          if (barrier) await barrier.promise;
          return ok(workspace);
        }
        if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
        if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
        return ok({ rows: [], total: 0 });
      },
    });

    window.history.replaceState(null, '', `/logDev/log-model-project/${ID}?v=1`);
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry} savedViews={createFakeSavedViewStore()}>
          <DetailPanelSlotProvider>
            <Trigger />
            <LifecyclePage params={{ projectId: ID }} />
            <DetailHost />
          </DetailPanelSlotProvider>
        </PlatformProvider>
      </I18nProvider>,
    );

    const materialsToggle = await screen.findByRole('button', { name: /자료/ });
    fireEvent.click(materialsToggle);
    const deleteBtn = await screen.findByRole('button', { name: /spec-x8\.pdf.*삭제/ });
    fireEvent.click(deleteBtn);

    const dialog = within(await screen.findByRole('dialog'));
    const reason = await dialog.findByRole('textbox', { name: /사유/ });
    reason.focus();
    fireEvent.change(reason, { target: { value: 'SNTL-MAT-DELETE-REASON' } });
    expect(reason).toHaveValue('SNTL-MAT-DELETE-REASON');
    expect(reason).toHaveFocus();

    barrier = deferred<void>();
    await act(async () => { await triggerSave(); });
    await flushQueries();

    // B9 / C13: open material-delete dialog must stay open and keep typed reason & node identity while pending
    const duringReason = screen.queryByRole('textbox', { name: /사유/ });
    expect(duringReason).toBeVisible();
    expect(duringReason).toHaveValue('SNTL-MAT-DELETE-REASON');
    expect(duringReason).toBe(reason);
    expect(duringReason).toHaveFocus();

    barrier.resolve();
    await flushQueries();
    expect(screen.getByRole('textbox', { name: /사유/ })).toHaveValue('SNTL-MAT-DELETE-REASON');
  });

});


const OLD_RECEIPT = 'SNTL-OLD-SEND-RECEIPT';
const currentWorkspace = { ...workspace, rounds: workspace.rounds.map(entry => ({
  ...entry, resultSent: { recipient: OLD_RECEIPT, at: AT, actorId: ID },
})) };

function mountDraft({ material = false, failOnce = false, sendReceipt }: {
  material?: boolean; failOnce?: boolean; sendReceipt?: Promise<void>;
} = {}) {
  const permissions = ['platform:view', PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, 'console:access'] as const;
  let session = testSession(permissions, { user: { id: ID } });
  const listeners = new Set<() => void>();
  const actions: MenuAction[] = [];
  const queries: MenuQuery[] = [];
  let workspaceAnswer: ApiResponse<never> | Promise<ApiResponse<never>> = ok(currentWorkspace);
  let roundAnswer: ApiResponse<never> | Promise<ApiResponse<never>> = ok(round);
  const refresh = (name: string, invalidates: NonNullable<ReturnType<typeof actionNamed>['invalidates']>) =>
    ({ ...actionNamed('projectUpdate'), id: `fixture.${name}`, invalidates });
  const refreshWorkspace = refresh('refreshWorkspace', [roundWorkspaceEndpoint]);
  const refreshRound = refresh('refreshRound', [endpointNamed('roundDetail')]);
  let invalidate: (source: 'workspace' | 'round') => Promise<unknown> = async () => undefined;
  function Trigger() {
    const parent = useMenuAction(refreshWorkspace);
    const child = useMenuAction(refreshRound);
    const { setPage } = usePlatform();
    invalidate = source => (source === 'workspace' ? parent : child).run({ id: ID }, { expectedVersion: '1' });
    return <button type="button" onClick={() => setPage({ stage: 'send', round: ID })}>Refresh fixture stage</button>;
  }
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    menuQuery: q => {
      queries.push(q);
      if (q.endpoint === 'logLifecycle.roundWorkspace') return Promise.resolve(workspaceAnswer);
      if (q.endpoint === 'logLifecycle.roundDetail') return Promise.resolve(roundAnswer);
      if (q.endpoint === 'logLifecycle.projectDetail') return Promise.resolve(ok(project));
      return Promise.resolve(ok({ rows: [], total: 0 }));
    },
    menuAction: async action => {
      if (action.action.startsWith('fixture.')) return actionOk();
      actions.push(action);
      if (failOnce && actions.length === 1) throw new Error('synthetic lost receipt');
      if (sendReceipt) await sendReceipt;
      return actionOk();
    },
  });
  window.history.replaceState(null, '', `/logDev/log-model-project/${ID}?v=1${material ? '&stage=materials' : `&stage=send&round=${ID}`}`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={createFakeSavedViewStore()}>
    <DetailPanelSlotProvider><Trigger /><LifecyclePage params={{ projectId: ID }} /><DetailHost /></DetailPanelSlotProvider>
  </PlatformProvider></I18nProvider>);
  return {
    actions, queries,
    async hold(source: 'workspace' | 'round') {
      const pending = deferred<ApiResponse<never>>();
      if (source === 'workspace') workspaceAnswer = pending.promise;
      else roundAnswer = pending.promise;
      await act(async () => { await invalidate(source); });
      await flushQueries();
      return async (result = ok(source === 'workspace' ? currentWorkspace : round)) => {
        if (source === 'workspace') workspaceAnswer = result;
        else roundAnswer = result;
        await act(async () => { pending.resolve(result); });
        await flushQueries();
      };
    },
    revokeDelete: () => act(() => {
      session = testSession(permissions.filter(right => right !== 'console:access'), { user: { id: ID } });
      listeners.forEach(listener => listener());
    }),
  };
}

const sendTrigger = () => screen.findByRole('button', { name: '3차 보냄 다시 기록' });
const sendRecipient = () => screen.getByRole('textbox', { name: '받는 사람' });
const materialTrigger = () => screen.findByRole('button', { name: 'spec-x8.pdf 삭제' });
function fillDraft(input: HTMLElement, draft: string) {
  input.focus();
  fireEvent.change(input, { target: { value: draft } });
  return input;
}
const retryName = '같은 요청 다시 확인';

it('keeps the existing send draft dismissible and locks sends/retries during an independent Round hold', async () => {
  const { actions, queries, hold } = mountDraft({ failOnce: true });
  const trigger = await sendTrigger();
  const savedOpen = sendOpening;
  expect(savedOpen).toBeTypeOf('function');
  expect(screen.getByText(new RegExp(OLD_RECEIPT))).toBeVisible();
  fireEvent.click(trigger);
  const input = fillDraft(sendRecipient(), 'D4164 recipient');
  const submit = within(screen.getByRole('dialog')).getByRole('button', { name: /보냄.*기록/ });
  fireEvent.click(submit);
  const retry = await screen.findByRole('button', { name: retryName });
  const savedRetry = retrying;
  expect(savedRetry).toBeTypeOf('function');
  expect(actions).toHaveLength(1);
  input.focus();
  const parentReads = queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace').length;
  const childReads = queries.filter(q => q.endpoint === 'logLifecycle.roundDetail').length;
  const releaseRound = await hold('round');
  expect(queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(parentReads);
  expect(queries.filter(q => q.endpoint === 'logLifecycle.roundDetail')).toHaveLength(childReads + 1);
  expect(sendRecipient()).toBe(input);
  expect(input).toHaveFocus();
  expect(input).toHaveValue('D4164 recipient');
  assertNoExposedSentinels([OLD_RECEIPT, '3차 보냄 다시 기록']);
  expect(retry).not.toBeInTheDocument();
  fireEvent.click(retry);
  invokeSavedClick(savedRetry!);
  expect(actions).toHaveLength(1);
  fireEvent.submit(input.closest('form')!);
  expect(actions).toHaveLength(1);
  await releaseRound(errorResponse('error'));
  expect(input).toHaveFocus();
  fireEvent.submit(input.closest('form')!);
  expect(actions).toHaveLength(1);
  const proveRound = await hold('round');
  const releaseWorkspace = await hold('workspace');
  await proveRound();
  expect(input).toHaveFocus();
  fireEvent.submit(input.closest('form')!);
  expect(actions).toHaveLength(1);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toBeDisabled();
  fireEvent.click(trigger);
  act(() => savedOpen!(true));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await releaseWorkspace();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
  fireEvent.click(trigger);
  expect(sendRecipient()).toHaveValue('D4164 recipient');
  fireEvent.click(await screen.findByRole('button', { name: retryName }));
  await waitFor(() => expect(actions).toHaveLength(2));
  expect(actions.map(action => action.input)).toEqual([
    { roundId: ID, recipient: 'D4164 recipient' },
    { roundId: ID, recipient: 'D4164 recipient' },
  ]);
  expect(actions[1]?.idempotencyKey).toBe(actions[0]?.idempotencyKey);
});

it.each(['round first', 'workspace first'] as const)('retires a workspace send draft on confirmed Round loss', async order => {
  const receipt = deferred();
  const { actions, hold } = mountDraft({ sendReceipt: receipt.promise });
  fireEvent.click(await sendTrigger());
  const input = fillDraft(sendRecipient(), 'retire this recipient');
  fireEvent.submit(input.closest('form')!);
  await waitFor(() => expect(actions).toHaveLength(1));
  const releaseWorkspace = await hold('workspace');
  const releaseRound = await hold('round');
  expect(input).toBeVisible();
  if (order === 'workspace first') await releaseWorkspace();
  await releaseRound(ok(null));
  expect(screen.queryByRole('textbox', { name: '받는 사람' })).not.toBeInTheDocument();
  if (order === 'round first') await releaseWorkspace();
  await act(async () => { receipt.resolve(); });
  expect(actions).toHaveLength(1);
  expect(screen.queryByText('보냄을 기록했습니다.')).not.toBeInTheDocument();
  const admitRound = await hold('round');
  await admitRound();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(await sendTrigger());
  expect(sendRecipient()).toHaveValue('');
});

it('conceals the material name and locks deletion while rechecking the selected file', async () => {
  const { actions, hold } = mountDraft({ material: true, failOnce: true });
  const opener = await materialTrigger();
  const savedOpen = materialOpening;
  expect(savedOpen).toBeTypeOf('function');
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole('dialog');
  const input = fillDraft(within(dialog).getByRole('textbox', { name: '사유' }), 'D4164 material reason');
  fireEvent.submit(input.closest('form')!);
  const retry = await screen.findByRole('button', { name: retryName });
  const savedRetry = retrying;
  expect(savedRetry).toBeTypeOf('function');
  expect(actions).toHaveLength(1);
  input.focus();
  const release = await hold('workspace');
  expect(within(dialog).getByRole('textbox', { name: '사유' })).toBe(input);
  expect(input).toHaveFocus();
  expect(input).toHaveValue('D4164 material reason');
  assertNoExposedSentinels(['spec-x8.pdf']);
  expect(dialog).toHaveAccessibleName('삭제');
  expect(within(dialog).getByRole('button', { name: '삭제' })).toHaveAttribute('aria-disabled', 'true');
  fireEvent.submit(input.closest('form')!);
  expect(retry).not.toBeInTheDocument();
  fireEvent.click(retry);
  expect(actions).toHaveLength(1);
  invokeSavedClick(savedRetry!);
  expect(actions).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
  const confirmation = await screen.findByRole('alertdialog');
  expect(confirmation).toBeVisible();
  fireEvent.click(within(confirmation).getByRole('button', { name: '계속 작성' }));
  const renamed = { ...currentWorkspace, materials: { rows: [{ ...workspace.materials.rows[0]!, name: 'd-current.pdf' }] } };
  await release(ok(renamed));
  expect(dialog).toHaveAccessibleName('d-current.pdf 삭제');
  expect(input).toHaveValue('D4164 material reason');
  fireEvent.click(await screen.findByRole('button', { name: retryName }));
  await waitFor(() => expect(actions).toHaveLength(2));
  expect(actions.map(action => action.input)).toEqual([
    { projectId: ID, attachmentId: MAT_ID, reason: 'D4164 material reason' },
    { projectId: ID, attachmentId: MAT_ID, reason: 'D4164 material reason' },
  ]);
  expect(actions[1]?.idempotencyKey).toBe(actions[0]?.idempotencyKey);
  await waitFor(() => expect(screen.getByRole('button', { name: 'd-current.pdf 삭제' })).toHaveFocus());
  const currentOpener = screen.getByRole('button', { name: 'd-current.pdf 삭제' });
  fireEvent.click(currentOpener);
  const nextDialog = screen.getByRole('dialog');
  fillDraft(within(nextDialog).getByRole('textbox', { name: '사유' }), 'discard during recheck');
  const recheck = await hold('workspace');
  fireEvent.click(within(nextDialog).getByRole('button', { name: '닫기' }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(opener).not.toBeInTheDocument();
  invokeSavedClick(savedOpen!);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await recheck(ok(renamed));
  await waitFor(() => expect(screen.getByRole('button', { name: 'd-current.pdf 삭제' })).toHaveFocus());
  expect(actions).toHaveLength(2);
});

it.each(['file replacement', 'permission loss', 'workspace loss'] as const)('retires material deletion after file or permission loss', async loss => {
  const { actions, hold, revokeDelete } = mountDraft({ material: true });
  const opener = await materialTrigger();
  const savedOpen = materialOpening;
  expect(savedOpen).toBeTypeOf('function');
  fireEvent.click(opener);
  const input = fillDraft(screen.getByRole('textbox', { name: '사유' }), 'discard old material reason');
  const release = await hold('workspace');
  expect(input).toHaveFocus();
  fireEvent.submit(input.closest('form')!);
  expect(actions).toHaveLength(0);
  const replacement = { ...currentWorkspace, materials: { rows: [{ ...workspace.materials.rows[0]!, id: ID, name: 'replacement.pdf' }] } };
  if (loss === 'permission loss') {
    revokeDelete();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  }
  await release(loss === 'workspace loss' ? errorResponse('forbidden') : ok(replacement));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(opener);
  invokeSavedClick(savedOpen!);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  if (loss === 'file replacement') {
    const replacementOpener = await screen.findByRole('button', { name: 'replacement.pdf 삭제' });
    fireEvent.click(replacementOpener);
    expect(screen.getByRole('textbox', { name: '사유' })).toHaveValue('');
  }
  expect(actions).toHaveLength(0);
});

it.each(['Send', 'Material'] as const)('blocks a saved %s retry and opener after its owner retires', async surface => {
  const material = surface === 'Material';
  const { actions, hold } = mountDraft({ material, failOnce: true });
  const opener = material ? await materialTrigger() : await sendTrigger();
  const savedSendOpen = sendOpening;
  const savedMaterialOpen = materialOpening;
  expect(material ? savedMaterialOpen : savedSendOpen).toBeTypeOf('function');
  fireEvent.click(opener);
  const input = fillDraft(screen.getByRole('textbox', { name: material ? '사유' : '받는 사람' }), 'retired draft');
  fireEvent.submit(input.closest('form')!);
  const retry = await screen.findByRole('button', { name: retryName });
  const savedRetry = retrying;
  expect(savedRetry).toBeTypeOf('function');
  expect(actions).toHaveLength(1);

  const release = await hold(material ? 'workspace' : 'round');
  const replacement = { ...currentWorkspace, materials: { rows: [{ ...workspace.materials.rows[0]!, id: ID, name: 'replacement.pdf' }] } };
  await release(ok(material ? replacement : null));
  expect(retry).not.toBeInTheDocument();
  expect(opener).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  if (material) invokeSavedClick(savedMaterialOpen!);
  else act(() => savedSendOpen!(true));
  invokeSavedClick(savedRetry!);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(actions).toHaveLength(1);
});
