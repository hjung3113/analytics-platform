// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, RoundWorkspace } from '@ap/contracts';
import { I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

vi.mock('@ap/app-host', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/app-host')>(),
  startAppHost: async (options: { onAssembly(assembly: object): void }) => options.onAssembly({}),
}));

function RouteHost() {
  const { pathname } = usePlatform();
  const matched = registry.matchRoute(pathname);
  if (!matched) return null;
  const Screen = matched.menu.component!;
  return <Suspense fallback={null}><Screen params={matched.params} /></Suspense>;
}

function DetailHost() {
  const { ref } = useDetailPanelSlotHost();
  return <aside ref={ref} />;
}

const previousRole = getRole();
let restoreGeometry: () => void;

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try {
    await import('../../main');
  } finally {
    root.remove();
  }
});

beforeEach(() => {
  setRole('engineer');
  restoreGeometry = stubCompactTableGeometry(1200);
  localStorage.setItem('platform:lang', 'en');
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  restoreGeometry();
  setRole(previousRole);
  localStorage.removeItem('platform:lang');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const WORKSPACE = 'logLifecycle.roundWorkspace';
const PROJECT = '14470000-0000-4000-8000-000000000101';
const ROUND = '14470000-0000-4000-8000-000000000201';
const REQUEST = '14470000-0000-4000-8000-000000000301';
const ATTEMPT = '14470000-0000-4000-8000-000000000401';
const RULE = '14470000-0000-4000-8000-000000000501';
const ISSUE = '14470000-0000-4000-8000-000001808501';
const OTHER_PROJECT = '14470000-0000-4000-8000-000000000102';
const OTHER_ROUND = '14470000-0000-4000-8000-000000000202';
const REVIEW_URL = `/log/models/${PROJECT}?v=1&round=${ROUND}&stage=review&view=vf-review&request=${REQUEST}&attempt=${ATTEMPT}&vfItem=VF-002`;

type DecisionReply = 'ok' | 'binding_stale';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function mockAdapter() {
  return createMockAdapter({
    equipmentAxes: EQUIPMENT_AXES,
    endpoints: MOCK_ENDPOINTS,
    registry,
    permissions: registry.permissions,
    latency: 0,
  });
}

function mount(url: string, adapter = mockAdapter()) {
  window.history.replaceState(null, '', url);
  return render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
        <DetailPanelSlotProvider><RouteHost /><DetailHost /></DetailPanelSlotProvider>
      </PlatformProvider>
    </I18nProvider>,
  );
}

function decisionResponse(reply: DecisionReply): ActionResponse<unknown> {
  if (reply === 'ok') {
    return { outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'decide-ok' };
  }
  return {
    outcome: 'invalid',
    data: null,
    version: null,
    fieldErrors: [{ path: ['verdictRevision'], code: 'binding_stale' }],
    replayed: false,
    correlationId: 'decide-stale',
  };
}

type RecheckOptions = {
  decisionReply?: DecisionReply;
  workspaceOutcome?: 'ok' | 'forbidden' | 'error';
  initialWorkspace?: (workspace: RoundWorkspace) => RoundWorkspace;
  refreshedWorkspace?: (workspace: RoundWorkspace) => RoundWorkspace;
  onAction?: (request: Parameters<ReturnType<typeof mockAdapter>['menuAction']>[0]) => Promise<ActionResponse<unknown>> | undefined;
  uploadFile?: ReturnType<typeof mockAdapter>['uploadFile'];
};

async function startWorkspaceRecheck(options: RecheckOptions = {}) {
  const {
    decisionReply = 'binding_stale',
    workspaceOutcome = 'ok',
    initialWorkspace,
    refreshedWorkspace,
    onAction,
    uploadFile,
  } = options;
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  const runAction = adapter.menuAction.bind(adapter);
  const decisionGate = deferred<void>();
  const workspaceGate = deferred<void>();
  const rechecking = vi.fn();
  let holdWorkspace = false;

  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    if (holdWorkspace && request.endpoint === WORKSPACE) {
      rechecking();
      await workspaceGate.promise;
      if (workspaceOutcome === 'forbidden') {
        return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied' } as ApiResponse<unknown>;
      }
      if (workspaceOutcome === 'error') {
        return { outcome: 'error', data: null, assessments: [], trust: null, message: 'transient', recovery: { retryable: true }, correlationId: 'err' } as ApiResponse<unknown>;
      }
    }
    const answer = await read(request, signal);
    if (request.endpoint === WORKSPACE && answer.outcome === 'ok' && answer.data) {
      const transform = holdWorkspace ? refreshedWorkspace ?? initialWorkspace : initialWorkspace;
      if (transform) return { ...answer, data: transform(answer.data as RoundWorkspace) };
    }
    return answer;
  });

  const action = vi.spyOn(adapter, 'menuAction').mockImplementation(async (request, signal) => {
    if (request.action === 'logLifecycle.itemDecide') {
      await decisionGate.promise;
      holdWorkspace = true;
      return decisionResponse(decisionReply);
    }
    const custom = onAction?.(request);
    if (custom) return custom;
    return runAction(request, signal);
  });

  if (uploadFile) {
    vi.spyOn(adapter, 'uploadFile').mockImplementation(uploadFile);
  }

  const baseSession = adapter.session.bind(adapter);
  let cachedSession: ReturnType<typeof baseSession> | null = null;
  vi.spyOn(adapter, 'session').mockImplementation(() => cachedSession ?? baseSession());

  const view = mount(REVIEW_URL, adapter);
  const drawer = await screen.findByRole('dialog', { name: 'VF-002' });
  fireEvent.click(within(drawer).getByRole('radio', { name: 'Confirm' }));
  fireEvent.change(within(drawer).getByLabelText(/Reason \(one line\)/), { target: { value: 'Recheck race draft' } });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Record decision' }));
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'logLifecycle.itemDecide' }));
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close details' }));

  return {
    adapter,
    action,
    view,
    revokePermission(permission: string) {
      const current = cachedSession ?? baseSession();
      cachedSession = {
        ...current,
        user: { ...current.user, permissions: current.user.permissions.filter(item => item !== permission) },
      };
      view.rerender(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
            <DetailPanelSlotProvider><RouteHost /><DetailHost /></DetailPanelSlotProvider>
          </PlatformProvider>
        </I18nProvider>,
      );
    },
    restorePermissions() {
      cachedSession = null;
      view.rerender(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
            <DetailPanelSlotProvider><RouteHost /><DetailHost /></DetailPanelSlotProvider>
          </PlatformProvider>
        </I18nProvider>,
      );
    },
    async releaseDecision() {
      expect(rechecking).not.toHaveBeenCalled();
      await act(async () => { decisionGate.resolve(); });
      await waitFor(() => expect(rechecking).toHaveBeenCalled());
    },
    async releaseWorkspace() {
      await act(async () => { workspaceGate.resolve(); });
    },
  };
}

it.each(['ok', 'binding_stale'] as const)(
  'Race 1: keeps embedded Round History request draft locked across a %s decision recheck and restores it',
  async reply => {
    const recheck = await startWorkspaceRecheck({ decisionReply: reply });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Settings · History' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Register request' }));

    const dialog = () => screen.getByRole('dialog', { name: 'Register request' });
    const priorityTrigger = () => within(dialog()).getByRole('combobox', { name: 'Priority' });
    fireEvent.click(priorityTrigger());
    fireEvent.click(await screen.findByRole('option', { name: /2/ }));
    const validatorRadio = () => within(dialog()).getByRole('radio', { name: '"Validator (synthetic)"' });
    fireEvent.click(validatorRadio());
    expect(validatorRadio()).toBeChecked();
    expect(priorityTrigger()).toHaveTextContent(/2/);

    await recheck.releaseDecision();
    expect(dialog()).toBeVisible();
    expect(validatorRadio()).toBeChecked();
    expect(validatorRadio()).toBeDisabled();
    expect(priorityTrigger()).toBeDisabled();
    expect(within(dialog()).getByRole('button', { name: 'Register request' })).toBeDisabled();
    fireEvent.submit(validatorRadio().closest('form')!);
    expect(recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.requestCreate')).toHaveLength(0);

    await recheck.releaseWorkspace();
    await waitFor(() => expect(validatorRadio()).toBeEnabled());
    expect(validatorRadio()).toBeChecked();
    expect(priorityTrigger()).toHaveTextContent(/2/);
  },
  30_000,
);

it('Race 1: keeps embedded Round History close confirmation locked across recheck and allows closing it', async () => {
  const recheck = await startWorkspaceRecheck({ decisionReply: 'binding_stale' });
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Settings · History' }), { button: 0 });
  fireEvent.click(await screen.findByRole('button', { name: 'Close Round' }));

  const dialog = () => screen.getByRole('dialog', { name: 'Close Round' });
  expect(dialog()).toBeVisible();

  await recheck.releaseDecision();
  expect(dialog()).toBeVisible();
  expect(within(dialog()).getByRole('button', { name: 'Close Round' })).toBeDisabled();
  expect(within(dialog()).getByRole('button', { name: 'Close' })).toBeEnabled();
  fireEvent.submit(within(dialog()).getByRole('button', { name: 'Close Round' }).closest('form')!);
  expect(recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.roundClose')).toHaveLength(0);

  await recheck.releaseWorkspace();
  await waitFor(() => expect(within(dialog()).getByRole('button', { name: 'Close Round' })).toBeEnabled());
}, 30_000);

it.each(['ok', 'binding_stale'] as const)(
  'Race 2: holds material upload receipts during a %s recheck and sends projectMaterialAttach only after access is confirmed',
  async reply => {
    const uploadGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      decisionReply: reply,
      uploadFile: async file => {
        await uploadGate.promise;
        return {
          outcome: 'ok',
          data: { id: '14470000-0000-4000-8000-000000009901', name: file.name, size: file.file.size, mimeType: 'application/pdf' },
          fieldErrors: [],
          version: null,
          replayed: false,
          correlationId: 'upload-ok',
        };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Equipment materials/ }));
    const picker = document.querySelector<HTMLInputElement>('input[accept*=".pdf"]')!;
    fireEvent.change(picker, { target: { files: [new File(['spec'], 'spec.pdf', { type: 'application/pdf' })] } });

    await recheck.releaseDecision();
    await act(async () => { uploadGate.resolve(); });
    await act(async () => { await Promise.resolve(); });

    const attachCalls = () => recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.projectMaterialAttach');
    expect(attachCalls()).toHaveLength(0);

    await recheck.releaseWorkspace();
    await waitFor(() => expect(attachCalls()).toHaveLength(1));
    expect(attachCalls()[0]?.[0]).toMatchObject({
      action: 'logLifecycle.projectMaterialAttach',
      input: { projectId: PROJECT, attachmentIds: ['14470000-0000-4000-8000-000000009901'] },
    });
  },
  30_000,
);

it.each(['ok', 'binding_stale'] as const)(
  'Race 3: holds validationIssueLinkEvidence during a %s recheck and sends it only after access is confirmed',
  async reply => {
    const occurrenceGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      decisionReply: reply,
      onAction: request => {
        if (request.action === 'logLifecycle.validationIssueLinkOccurrence') {
          return occurrenceGate.promise.then(() => ({
            outcome: 'ok' as const,
            data: { id: '14470000-0000-4000-8000-000000009902', issueId: ISSUE, added: true },
            version: null,
            fieldErrors: [],
            replayed: false,
            correlationId: 'occ-ok',
          }));
        }
        if (request.action === 'logLifecycle.validationIssueLinkEvidence') {
          return Promise.resolve({
            outcome: 'ok' as const,
            data: { id: '14470000-0000-4000-8000-000000009902', issueId: ISSUE, count: 1 },
            version: null,
            fieldErrors: [],
            replayed: false,
            correlationId: 'ev-ok',
          });
        }
        return undefined;
      },
    });

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Results · Issues' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: /TIME-001/ }));
    const ruleDrawer = await screen.findByRole('dialog', { name: 'Rule detail' });
    const candidates = await within(ruleDrawer).findByRole('list', { name: 'Human-reported item to link' });
    fireEvent.click(await within(candidates).findByRole('button', { name: /종료 이벤트 순서 확인 필요/ }));
    fireEvent.click(within(ruleDrawer).getByRole('button', { name: 'Link rule result' }));
    await waitFor(() => expect(recheck.action).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'logLifecycle.validationIssueLinkOccurrence' }),
    ));

    await recheck.releaseDecision();
    await act(async () => { occurrenceGate.resolve(); });
    await act(async () => { await Promise.resolve(); });

    const evidenceCalls = () => recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.validationIssueLinkEvidence');
    expect(evidenceCalls()).toHaveLength(0);

    await recheck.releaseWorkspace();
    await waitFor(() => expect(evidenceCalls()).toHaveLength(1));
    expect(evidenceCalls()[0]?.[0]).toMatchObject({
      action: 'logLifecycle.validationIssueLinkEvidence',
      input: { occurrenceId: '14470000-0000-4000-8000-000000009902' },
    });
    const restoredRuleDrawer = await screen.findByRole('dialog', { name: 'Rule detail' });
    expect(await within(restoredRuleDrawer).findByText(/Rule result linked\..*Added 1 evidence location\./)).toBeVisible();
  },
  30_000,
);

it.each(['pending', 'error'] as const)(
  'Item 4: allows closing the management drawer while the workspace recheck is %s while keeping inputs locked',
  async mode => {
    const recheck = await startWorkspaceRecheck({ workspaceOutcome: mode === 'error' ? 'error' : 'ok' });
    fireEvent.click(await screen.findByRole('button', { name: 'Manage project' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Update project' }));
    const dialog = () => screen.getByRole('dialog', { name: 'Update project' });
    const date = () => within(dialog()).getByLabelText<HTMLInputElement>('Target date');
    fireEvent.change(date(), { target: { value: '2027-04-15' } });

    await recheck.releaseDecision();
    if (mode === 'error') {
      await recheck.releaseWorkspace();
      await waitFor(() => expect(within(dialog()).getByRole('button', { name: /Retry|Try again/ })).toBeVisible());
    }

    expect(date()).toBeDisabled();
    expect(within(dialog()).getByRole('button', { name: 'Update project' })).toBeDisabled();
    const closeButton = within(dialog()).getByRole('button', { name: 'Close' });
    expect(closeButton).toBeEnabled();
    fireEvent.click(closeButton);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Update project' })).toBeNull());
  },
  30_000,
);

it('Item 5: returns focus to the original log row when closing a restored log excerpt drawer after recheck', async () => {
  const name = 'test-archive.log';
  const recheck = await startWorkspaceRecheck({
    initialWorkspace: workspace => ({
      ...workspace,
      rounds: workspace.rounds.map(round => ({
        ...round,
        roundLogFiles: {
          ...round.roundLogFiles,
          rows: [{
            seq: 1,
            fileRef: `${ISSUE}#${name}`,
            entryName: name,
            attachmentId: ISSUE,
            contentSha256: 'a'.repeat(64),
            lineCount: 2,
            byteCount: 12,
            result: 'fail',
            deleted: false,
            change: null,
            firstFailure: { line: 2, ruleId: RULE },
          }],
        },
      })),
    }),
  });

  fireEvent.click(await screen.findByRole('button', { name: 'Logs' }));
  fireEvent.click(await screen.findByRole('button', { name }));
  const evidence = { name: 'Failure evidence' };
  expect(await screen.findByRole('dialog', evidence)).toBeVisible();

  await recheck.releaseDecision();
  expect(screen.queryByRole('dialog', evidence)).toBeNull();
  await recheck.releaseWorkspace();
  const restored = await screen.findByRole('dialog', evidence);
  expect(restored).toBeVisible();

  fireEvent.click(within(restored).getByRole('button', { name: 'Close details' }));
  await waitFor(() => expect(screen.queryByRole('dialog', evidence)).toBeNull());
  await waitFor(() => expect(screen.getByRole('button', { name })).toHaveFocus());
}, 30_000);

it('Item 4: allows closing the management drawer via drawer Close details while access check is pending', async () => {
  const recheck = await startWorkspaceRecheck();
  fireEvent.click(await screen.findByRole('button', { name: 'Manage project' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Update project' }));
  const dialog = () => screen.getByRole('dialog', { name: 'Update project' });
  await recheck.releaseDecision();
  expect(within(dialog()).getByLabelText('Target date')).toBeDisabled();
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Close details' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Update project' })).toBeNull());
}, 30_000);

it.each(['forbidden', 'closed-round', 'permission-loss', 'round-change', 'project-change', 'session-change'] as const)(
  'Race 1 boundary: discards embedded Round History request draft on %s',
  async reason => {
    const recheck = await startWorkspaceRecheck({
      workspaceOutcome: reason === 'forbidden' ? 'forbidden' : 'ok',
      refreshedWorkspace: reason === 'closed-round'
        ? workspace => ({
          ...workspace,
          project: { ...workspace.project, openRound: null },
          rounds: workspace.rounds.map(round => round.id === ROUND ? { ...round, status: 'closed' } : round),
        })
        : undefined,
    });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Settings · History' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Register request' }));
    const dialog = () => screen.getByRole('dialog', { name: 'Register request' });
    const validatorRadio = () => within(dialog()).getByRole('radio', { name: '"Validator (synthetic)"' });
    fireEvent.click(validatorRadio());
    expect(validatorRadio()).toBeChecked();

    await recheck.releaseDecision();
    expect(dialog()).toBeVisible();

    if (reason === 'permission-loss') {
      recheck.revokePermission('lifecycle:round-manage');
      await recheck.releaseWorkspace();
    } else if (reason === 'round-change') {
      act(() => {
        window.history.pushState(null, '', `/log/models/${PROJECT}?v=1&round=${OTHER_ROUND}&stage=review&view=history`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    } else if (reason === 'project-change') {
      act(() => {
        window.history.pushState(null, '', `/log/models/${OTHER_PROJECT}?v=1`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    } else if (reason === 'session-change') {
      act(() => { setRole('admin'); });
    } else {
      await recheck.releaseWorkspace();
    }

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Register request' })).toBeNull());
    if (reason === 'forbidden') {
      expect(screen.getByText(/You do not have access to this scope/)).toBeVisible();
    }
    expect(recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.requestCreate')).toHaveLength(0);
  },
  30_000,
);

it.each(['forbidden', 'permission-loss', 'project-change', 'session-change'] as const)(
  'Race 2 boundary: discards held material receipts on %s without sending projectMaterialAttach',
  async reason => {
    const uploadGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      workspaceOutcome: reason === 'forbidden' ? 'forbidden' : 'ok',
      uploadFile: async file => {
        await uploadGate.promise;
        return {
          outcome: 'ok',
          data: { id: '14470000-0000-4000-8000-000000009911', name: file.name, size: file.file.size, mimeType: 'application/pdf' },
          fieldErrors: [],
          version: null,
          replayed: false,
          correlationId: 'upload-ok',
        };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Equipment materials/ }));
    const picker = document.querySelector<HTMLInputElement>('input[accept*=".pdf"]')!;
    fireEvent.change(picker, { target: { files: [new File(['spec'], 'spec.pdf', { type: 'application/pdf' })] } });

    await recheck.releaseDecision();
    await act(async () => { uploadGate.resolve(); });
    await act(async () => { await Promise.resolve(); });

    const attachCalls = () => recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.projectMaterialAttach');
    expect(attachCalls()).toHaveLength(0);

    if (reason === 'permission-loss') {
      recheck.revokePermission('lifecycle:round-manage');
      await recheck.releaseWorkspace();
      await waitFor(() => expect(screen.getByText(/You do not have permission for this action/)).toBeVisible());
      // Restoring permission later must never send the discarded receipts.
      recheck.restorePermissions();
      await act(async () => { await Promise.resolve(); });
    } else if (reason === 'project-change') {
      act(() => {
        window.history.pushState(null, '', `/log/models/${OTHER_PROJECT}?v=1`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await recheck.releaseWorkspace();
    } else if (reason === 'session-change') {
      act(() => { setRole('admin'); });
      await recheck.releaseWorkspace();
    } else {
      await recheck.releaseWorkspace();
      expect(await screen.findByText(/You do not have access to this scope/)).toBeVisible();
    }

    expect(attachCalls()).toHaveLength(0);
  },
  30_000,
);

it.each(['forbidden', 'closed-round', 'permission-loss', 'round-change', 'project-change', 'session-change'] as const)(
  'Race 3 boundary: discards held validationIssueLinkEvidence on %s and surfaces saved occurrence when screen stays visible',
  async reason => {
    const occurrenceGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      workspaceOutcome: reason === 'forbidden' ? 'forbidden' : 'ok',
      refreshedWorkspace: reason === 'closed-round'
        ? workspace => ({
          ...workspace,
          project: { ...workspace.project, openRound: null },
          rounds: workspace.rounds.map(round => round.id === ROUND ? { ...round, status: 'closed' } : round),
        })
        : undefined,
      onAction: request => {
        if (request.action === 'logLifecycle.validationIssueLinkOccurrence') {
          return occurrenceGate.promise.then(() => ({
            outcome: 'ok' as const,
            data: { id: '14470000-0000-4000-8000-000000009912', issueId: ISSUE, added: true },
            version: null,
            fieldErrors: [],
            replayed: false,
            correlationId: 'occ-ok',
          }));
        }
        return undefined;
      },
    });

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Results · Issues' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: /TIME-001/ }));
    const ruleDrawer = await screen.findByRole('dialog', { name: 'Rule detail' });
    const candidates = await within(ruleDrawer).findByRole('list', { name: 'Human-reported item to link' });
    fireEvent.click(await within(candidates).findByRole('button', { name: /종료 이벤트 순서 확인 필요/ }));
    fireEvent.click(within(ruleDrawer).getByRole('button', { name: 'Link rule result' }));
    await waitFor(() => expect(recheck.action).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'logLifecycle.validationIssueLinkOccurrence' }),
    ));

    await recheck.releaseDecision();
    await act(async () => { occurrenceGate.resolve(); });
    await act(async () => { await Promise.resolve(); });

    const evidenceCalls = () => recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.validationIssueLinkEvidence');
    expect(evidenceCalls()).toHaveLength(0);

    if (reason === 'permission-loss') {
      recheck.revokePermission('lifecycle:issue-link');
      await recheck.releaseWorkspace();
    } else if (reason === 'round-change') {
      act(() => {
        window.history.pushState(null, '', `/log/models/${PROJECT}?v=1&round=${OTHER_ROUND}&stage=review&view=verify`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await recheck.releaseWorkspace();
    } else if (reason === 'project-change') {
      act(() => {
        window.history.pushState(null, '', `/log/models/${OTHER_PROJECT}?v=1`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await recheck.releaseWorkspace();
    } else if (reason === 'session-change') {
      act(() => { setRole('admin'); });
      await recheck.releaseWorkspace();
    } else {
      await recheck.releaseWorkspace();
    }

    if (reason === 'closed-round' || reason === 'permission-loss') {
      const restored = await screen.findByRole('dialog', { name: 'Rule detail' });
      expect(await within(restored).findByText(/Rule result linked\./)).toBeVisible();
      expect(within(restored).getByRole('button', { name: 'Open item' })).toBeVisible();
      expect(within(restored).getByText(/You do not have permission for this action/)).toBeVisible();
      expect(within(restored).queryByText(/Added \d+ evidence/)).toBeNull();
    } else if (reason === 'forbidden') {
      expect(await screen.findByText(/You do not have access to this scope/)).toBeVisible();
    }

    expect(evidenceCalls()).toHaveLength(0);
  },
  30_000,
);
