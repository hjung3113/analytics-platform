// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, RoundWorkspace } from '@ap/contracts';
import { KernelFormSurfaceHost } from '@ap/components';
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
        <DetailPanelSlotProvider><KernelFormSurfaceHost><RouteHost /><DetailHost /></KernelFormSurfaceHost></DetailPanelSlotProvider>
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
  workspaceOutcome?: 'ok' | 'forbidden' | 'error' | 'absent';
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
      if (workspaceOutcome === 'absent') {
        return { outcome: 'ok', data: null, assessments: [], trust: null, correlationId: 'absent' } as ApiResponse<unknown>;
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
            <DetailPanelSlotProvider><KernelFormSurfaceHost><RouteHost /><DetailHost /></KernelFormSurfaceHost></DetailPanelSlotProvider>
          </PlatformProvider>
        </I18nProvider>,
      );
    },
    restorePermissions() {
      cachedSession = null;
      view.rerender(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
            <DetailPanelSlotProvider><KernelFormSurfaceHost><RouteHost /><DetailHost /></KernelFormSurfaceHost></DetailPanelSlotProvider>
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
    await waitFor(() => expect(priorityTrigger()).toBeEnabled());
    fireEvent.click(priorityTrigger());
    fireEvent.click(await screen.findByRole('option', { name: /2/ }));
    const validatorRadio = () => within(dialog()).getByRole('radio', { name: '"Validator (synthetic)"' });
    fireEvent.click(validatorRadio());
    expect(validatorRadio()).toBeChecked();
    expect(priorityTrigger()).toHaveTextContent(/2/);
    const closeDetails = within(dialog()).getByRole('button', { name: 'Close details' });
    act(() => closeDetails.focus());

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
    expect(closeDetails).toHaveFocus();
  },
  30_000,
);

it('Race 1: keeps embedded Round History close confirmation locked across recheck and allows closing it', async () => {
  const recheck = await startWorkspaceRecheck({ decisionReply: 'binding_stale' });
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Settings · History' }), { button: 0 });
  const opener = await screen.findByRole('button', { name: 'Close Round' });
  act(() => opener.focus());
  fireEvent.click(opener);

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
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog', { name: 'Close Round' })).toBeNull();
  await waitFor(() => expect(opener).toHaveFocus());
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
    // The changed date is unsent text, so closing asks first (#4801), also while the form is locked.
    const question = screen.getByRole('alertdialog', { name: 'Discard what you were writing?' });
    expect(question).toBeVisible();
    expect(dialog()).toBeVisible();
    fireEvent.click(within(question).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Update project' })).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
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

it.each(['forbidden', 'absent', 'closed-round', 'permission-loss', 'round-change', 'project-change', 'session-change', 'scope-change'] as const)(
  'Race 1 boundary: discards embedded Round History request draft on %s',
  async reason => {
    const recheck = await startWorkspaceRecheck({
      workspaceOutcome: reason === 'forbidden' ? 'forbidden' : reason === 'absent' ? 'absent' : 'ok',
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
    await waitFor(() => expect(validatorRadio()).toBeEnabled());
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
    } else if (reason === 'scope-change') {
      act(() => {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}&scopeId=MEM`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await recheck.releaseWorkspace();
    } else {
      await recheck.releaseWorkspace();
    }

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Register request' })).toBeNull());
    if (reason === 'forbidden') {
      expect(screen.getByText(/You do not have access to this scope/)).toBeVisible();
    } else if (reason === 'absent') {
      expect(screen.getByText(/Item not found or unreadable\./)).toBeVisible();
    }
    expect(recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.requestCreate')).toHaveLength(0);
  },
  30_000,
);

it.each(['forbidden', 'absent', 'permission-loss', 'project-change', 'session-change', 'scope-change'] as const)(
  'Race 2 boundary: discards held material receipts on %s without sending projectMaterialAttach',
  async reason => {
    const uploadGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      workspaceOutcome: reason === 'forbidden' ? 'forbidden' : reason === 'absent' ? 'absent' : 'ok',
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
      await waitFor(() => expect(screen.getByText(/Uploaded files were stored\./)).toBeVisible());
      expect(screen.getByText(/Skipped attaching files to the project because you do not have permission\./)).toBeVisible();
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
    } else if (reason === 'scope-change') {
      act(() => {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}&scopeId=MEM`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await recheck.releaseWorkspace();
    } else if (reason === 'absent') {
      await recheck.releaseWorkspace();
      expect(await screen.findByText(/Item not found or unreadable\./)).toBeVisible();
    } else {
      await recheck.releaseWorkspace();
      expect(await screen.findByText(/You do not have access to this scope/)).toBeVisible();
    }

    expect(attachCalls()).toHaveLength(0);
  },
  30_000,
);

it.each(['forbidden', 'absent', 'closed-round', 'permission-loss', 'round-change', 'project-change', 'session-change', 'scope-change'] as const)(
  'Race 3 boundary: discards held validationIssueLinkEvidence on %s and surfaces saved occurrence when screen stays visible',
  async reason => {
    const occurrenceGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      workspaceOutcome: reason === 'forbidden' ? 'forbidden' : reason === 'absent' ? 'absent' : 'ok',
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
    } else if (reason === 'scope-change') {
      act(() => {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}&scopeId=MEM`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await recheck.releaseWorkspace();
    } else {
      await recheck.releaseWorkspace();
    }

    if (reason === 'closed-round' || reason === 'permission-loss') {
      const restored = await screen.findByRole('dialog', { name: 'Rule detail' });
      expect(await within(restored).findByText(/Rule result linked\..*Evidence locations were not added\./)).toBeVisible();
      expect(within(restored).getByRole('button', { name: 'Open item' })).toBeVisible();
      if (reason === 'closed-round') {
        expect(within(restored).getByText(/Skipped adding evidence locations because the Round is closed\./)).toBeVisible();
        expect(within(restored).queryByText(/permission/i)).toBeNull();
      } else {
        expect(within(restored).getByText(/Skipped adding evidence locations because you do not have permission to link items\./)).toBeVisible();
      }
      expect(within(restored).queryByText(/Added \d+ evidence/)).toBeNull();
    } else if (reason === 'forbidden') {
      expect(await screen.findByText(/You do not have access to this scope/)).toBeVisible();
    } else if (reason === 'absent') {
      expect(await screen.findByText(/Item not found or unreadable\./)).toBeVisible();
    }

    expect(evidenceCalls()).toHaveLength(0);
  },
  30_000,
);

it('C2: retires a failed material attach retry across permission loss and restoration', async () => {
  const recheck = await startWorkspaceRecheck({
    uploadFile: async file => ({
      outcome: 'ok',
      data: { id: '14470000-0000-4000-8000-000000009921', name: file.name, size: file.file.size, mimeType: 'application/pdf' },
      fieldErrors: [],
      version: null,
      replayed: false,
      correlationId: 'upload-ok',
    }),
    onAction: request => {
      if (request.action === 'logLifecycle.projectMaterialAttach') {
        return Promise.resolve({
          outcome: 'unknown' as const,
          data: null,
          version: null,
          fieldErrors: [],
          replayed: false,
          correlationId: 'attach-unknown',
        });
      }
      return undefined;
    },
  });

  fireEvent.click(await screen.findByRole('button', { name: /Equipment materials/ }));
  const picker = document.querySelector<HTMLInputElement>('input[accept*=".pdf"]')!;
  fireEvent.change(picker, { target: { files: [new File(['spec'], 'spec.pdf', { type: 'application/pdf' })] } });

  const attachCalls = () => recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.projectMaterialAttach');
  await waitFor(() => expect(attachCalls()).toHaveLength(1));
  expect(await screen.findByRole('button', { name: 'Re-check same request' })).toBeVisible();

  await recheck.releaseDecision();
  recheck.revokePermission('lifecycle:round-manage');
  await recheck.releaseWorkspace();
  await waitFor(() => expect(screen.getByRole('button', { name: /Equipment materials/ })).toBeVisible());
  recheck.restorePermissions();
  await waitFor(() => expect(screen.queryByText(/You do not have permission to upload files/)).toBeNull());

  expect(screen.queryByRole('button', { name: 'Re-check same request' })).toBeNull();
  expect(attachCalls()).toHaveLength(1);
}, 30_000);

it('C2: ignores a late material attach result from an earlier permission generation', async () => {
  const attachGate = deferred<void>();
  const recheck = await startWorkspaceRecheck({
    uploadFile: async file => ({
      outcome: 'ok',
      data: { id: '14470000-0000-4000-8000-000000009922', name: file.name, size: file.file.size, mimeType: 'application/pdf' },
      fieldErrors: [],
      version: null,
      replayed: false,
      correlationId: 'upload-ok',
    }),
    onAction: request => {
      if (request.action === 'logLifecycle.projectMaterialAttach') {
        return attachGate.promise.then(() => ({
          outcome: 'unknown' as const,
          data: null,
          version: null,
          fieldErrors: [],
          replayed: false,
          correlationId: 'attach-late-unknown',
        }));
      }
      return undefined;
    },
  });

  fireEvent.click(await screen.findByRole('button', { name: /Equipment materials/ }));
  const picker = document.querySelector<HTMLInputElement>('input[accept*=".pdf"]')!;
  fireEvent.change(picker, { target: { files: [new File(['spec'], 'spec.pdf', { type: 'application/pdf' })] } });

  const attachCalls = () => recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.projectMaterialAttach');
  await waitFor(() => expect(attachCalls()).toHaveLength(1));

  recheck.revokePermission('lifecycle:round-manage');
  recheck.restorePermissions();

  await act(async () => { attachGate.resolve(); });
  await act(async () => { await Promise.resolve(); });

  expect(screen.queryByRole('button', { name: 'Re-check same request' })).toBeNull();
  expect(screen.queryByText(/Could not confirm the outcome/)).toBeNull();
}, 30_000);

it.each(['closed-round', 'permission-loss'] as const)(
  'C3: reports confirmed occurrence and skipped evidence when %s settles before the occurrence reply arrives',
  async reason => {
    const occurrenceGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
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
            data: { id: '14470000-0000-4000-8000-000000009931', issueId: ISSUE, added: true },
            version: null,
            fieldErrors: [],
            replayed: false,
            correlationId: 'occ-late-ok',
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

    // Settle the recheck BEFORE the occurrence reply arrives.
    await recheck.releaseDecision();
    if (reason === 'permission-loss') recheck.revokePermission('lifecycle:issue-link');
    await recheck.releaseWorkspace();
    const settledDrawer = await screen.findByRole('dialog', { name: 'Rule detail' });
    expect(within(settledDrawer).queryByRole('button', { name: 'Link rule result' })).toBeNull();

    // Now deliver the confirmed occurrence reply.
    await act(async () => { occurrenceGate.resolve(); });
    await act(async () => { await Promise.resolve(); });

    const evidenceCalls = () => recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.validationIssueLinkEvidence');
    expect(evidenceCalls()).toHaveLength(0);
    expect(await within(settledDrawer).findByText(/Rule result linked\..*Evidence locations were not added\./)).toBeVisible();
    expect(within(settledDrawer).getByRole('button', { name: 'Open item' })).toBeVisible();
    if (reason === 'closed-round') {
      expect(within(settledDrawer).getByText(/Skipped adding evidence locations because the Round is closed\./)).toBeVisible();
      expect(within(settledDrawer).queryByText(/permission/i)).toBeNull();
    } else {
      expect(within(settledDrawer).getByText(/Skipped adding evidence locations because you do not have permission to link items\./)).toBeVisible();
    }
    fireEvent.click(within(settledDrawer).getByRole('button', { name: 'Open item' }));
    expect(await screen.findByRole('dialog', { name: /VI-\d+/ })).toBeVisible();
  },
  30_000,
);

it.each(['forbidden', 'absent', 'round-change', 'project-change', 'session-change', 'scope-change'] as const)(
  'C3: drops late occurrence delivery and clears discarded status on %s',
  async reason => {
    const occurrenceGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      workspaceOutcome: reason === 'forbidden' ? 'forbidden' : reason === 'absent' ? 'absent' : 'ok',
      onAction: request => {
        if (request.action === 'logLifecycle.validationIssueLinkOccurrence') {
          return occurrenceGate.promise.then(() => ({
            outcome: 'ok' as const,
            data: { id: '14470000-0000-4000-8000-000000009932', issueId: ISSUE, added: true },
            version: null,
            fieldErrors: [],
            replayed: false,
            correlationId: 'occ-late-drop',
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
    if (reason === 'round-change') {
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
    } else if (reason === 'scope-change') {
      act(() => {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}&scopeId=MEM`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await recheck.releaseWorkspace();
    } else {
      await recheck.releaseWorkspace();
    }

    await act(async () => { occurrenceGate.resolve(); });
    await act(async () => { await Promise.resolve(); });

    expect(recheck.action.mock.calls.filter(([req]) => req.action === 'logLifecycle.validationIssueLinkEvidence')).toHaveLength(0);
    expect(screen.queryByText(/Rule result linked\./)).toBeNull();
  },
  30_000,
);

it.each(['round-change', 'project-change', 'session-change', 'scope-change'] as const)(
  'C3: clears an already-shown confirmed-occurrence status on %s',
  async reason => {
    const occurrenceGate = deferred<void>();
    const recheck = await startWorkspaceRecheck({
      onAction: request => {
        if (request.action === 'logLifecycle.validationIssueLinkOccurrence') {
          return occurrenceGate.promise.then(() => ({
            outcome: 'ok' as const,
            data: { id: '14470000-0000-4000-8000-000000009933', issueId: ISSUE, added: true },
            version: null,
            fieldErrors: [],
            replayed: false,
            correlationId: 'occ-clear-ok',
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
    recheck.revokePermission('lifecycle:issue-link');
    await recheck.releaseWorkspace();

    const restored = await screen.findByRole('dialog', { name: 'Rule detail' });
    expect(await within(restored).findByText(/Rule result linked\..*Evidence locations were not added\./)).toBeVisible();

    if (reason === 'round-change') {
      act(() => {
        window.history.pushState(null, '', `/log/models/${PROJECT}?v=1&round=${OTHER_ROUND}&stage=review&view=verify`);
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
      act(() => {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}&scopeId=MEM`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    }

    await waitFor(() => expect(screen.queryByText(/Rule result linked\./)).toBeNull());
  },
  30_000,
);

it('C4: displays Korean partial-save and skipped-step notices using GLOSSARY terms (차수, not Round)', async () => {
  localStorage.setItem('platform:lang', 'ko');
  const uploadGate = deferred<void>();
  const occurrenceGate = deferred<void>();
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
    }
    const answer = await read(request, signal);
    if (holdWorkspace && request.endpoint === WORKSPACE && answer.outcome === 'ok' && answer.data) {
      const workspace = answer.data as RoundWorkspace;
      return {
        ...answer,
        data: {
          ...workspace,
          project: { ...workspace.project, openRound: null },
          rounds: workspace.rounds.map(round => round.id === ROUND ? { ...round, status: 'closed' } : round),
        },
      };
    }
    return answer;
  });

  vi.spyOn(adapter, 'menuAction').mockImplementation(async (request, signal) => {
    if (request.action === 'logLifecycle.itemDecide') {
      await decisionGate.promise;
      holdWorkspace = true;
      return decisionResponse('binding_stale');
    }
    if (request.action === 'logLifecycle.validationIssueLinkOccurrence') {
      await occurrenceGate.promise;
      return {
        outcome: 'ok' as const,
        data: { id: '14470000-0000-4000-8000-000000009941', issueId: ISSUE, added: true },
        version: null,
        fieldErrors: [],
        replayed: false,
        correlationId: 'occ-ko-ok',
      };
    }
    return runAction(request, signal);
  });

  vi.spyOn(adapter, 'uploadFile').mockImplementation(async file => {
    await uploadGate.promise;
    return {
      outcome: 'ok',
      data: { id: '14470000-0000-4000-8000-000000009942', name: file.name, size: file.file.size, mimeType: 'application/pdf' },
      fieldErrors: [],
      version: null,
      replayed: false,
      correlationId: 'upload-ko-ok',
    };
  });

  const baseSession = adapter.session.bind(adapter);
  let cachedSession: ReturnType<typeof baseSession> | null = null;
  vi.spyOn(adapter, 'session').mockImplementation(() => cachedSession ?? baseSession());

  const view = mount(REVIEW_URL, adapter);
  const drawer = await screen.findByRole('dialog', { name: 'VF-002' });
  fireEvent.click(within(drawer).getByRole('radio', { name: '확인' }));
  fireEvent.change(within(drawer).getByLabelText(/사유/), { target: { value: '한국어 문구 확인' } });
  fireEvent.click(within(drawer).getByRole('button', { name: '결정 기록' }));
  fireEvent.click(within(drawer).getByRole('button', { name: '상세 닫기' }));

  fireEvent.click(await screen.findByRole('button', { name: /설비 자료/ }));
  const picker = document.querySelector<HTMLInputElement>('input[accept*=".pdf"]')!;
  fireEvent.change(picker, { target: { files: [new File(['spec'], 'spec.pdf', { type: 'application/pdf' })] } });

  fireEvent.mouseDown(screen.getByRole('tab', { name: '결과·결함' }), { button: 0 });
  fireEvent.click(await screen.findByRole('button', { name: /TIME-001/ }));
  const ruleDrawer = await screen.findByRole('dialog', { name: '규칙 상세' });
  const candidates = await within(ruleDrawer).findByRole('list', { name: '연결할 사람 등록 항목' });
  fireEvent.click(await within(candidates).findByRole('button', { name: /종료 이벤트 순서 확인 필요/ }));
  fireEvent.click(within(ruleDrawer).getByRole('button', { name: '규칙 결과 연결' }));

  await act(async () => { decisionGate.resolve(); });
  await waitFor(() => expect(rechecking).toHaveBeenCalled());
  await act(async () => { uploadGate.resolve(); occurrenceGate.resolve(); });
  await act(async () => { await Promise.resolve(); });

  const current = baseSession();
  cachedSession = {
    ...current,
    user: { ...current.user, permissions: current.user.permissions.filter(item => item !== 'lifecycle:round-manage') },
  };
  view.rerender(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
        <DetailPanelSlotProvider><KernelFormSurfaceHost><RouteHost /><DetailHost /></KernelFormSurfaceHost></DetailPanelSlotProvider>
      </PlatformProvider>
    </I18nProvider>,
  );

  await act(async () => { workspaceGate.resolve(); });

  await waitFor(() => expect(screen.getByText(/파일은 저장되었습니다\./)).toBeVisible());
  expect(screen.getByText(/권한이 없어 개발 건 자료 연결을 건너뛰었습니다\./)).toBeVisible();

  const restored = await screen.findByRole('dialog', { name: '규칙 상세' });
  expect(await within(restored).findByText(/규칙 결과를 연결했습니다\..*근거 위치는 추가하지 않았습니다\./)).toBeVisible();
  expect(within(restored).getByText(/차수가 종료되어 근거 위치 추가를 건너뛰었습니다\./)).toBeVisible();
  expect(within(restored).queryByText(/Round/)).toBeNull();
}, 30_000);

it('C5: keeps a held project material attach when switching to another Round in the same readable project', async () => {
  const uploadGate = deferred<void>();
  const recheck = await startWorkspaceRecheck({
    uploadFile: async file => {
      await uploadGate.promise;
      return {
        outcome: 'ok',
        data: { id: '14470000-0000-4000-8000-000000009951', name: file.name, size: file.file.size, mimeType: 'application/pdf' },
        fieldErrors: [],
        version: null,
        replayed: false,
        correlationId: 'upload-c5-ok',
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

  // Switch to another Round in the same readable project while the attach is held.
  act(() => {
    window.history.pushState(null, '', `/log/models/${PROJECT}?v=1&round=${OTHER_ROUND}&stage=review`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

  await recheck.releaseWorkspace();
  await waitFor(() => expect(attachCalls()).toHaveLength(1));
  expect(attachCalls()[0]?.[0]).toMatchObject({
    action: 'logLifecycle.projectMaterialAttach',
    input: { projectId: PROJECT, attachmentIds: ['14470000-0000-4000-8000-000000009951'] },
  });
}, 30_000);
