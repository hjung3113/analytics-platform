// @vitest-environment jsdom
// Leaving a Round or project with an unsent validation-issue comment (#4757): every move that drops the text asks once, and no move that keeps it asks.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type ActionResponse, type ApiResponse, type MenuAction, type RoundWorkspace } from '@ap/contracts';
import { KernelFormSurfaceHost } from '@ap/components';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { Cpu } from 'lucide-react';
import { manifests } from '../../index';
import { FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE, type Project, type RoundDetail } from '../../endpoints';
import LifecyclePage from '../LifecyclePage';
import { loadCommentEditor } from './comment-editor-support';

const registry = createRegistry({
  permissions: [ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, FOLLOWUP_REQUEST],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});
const id = (n: number) => `0000000a-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ISSUE = id(1), PROJECT = id(2), ROUND = id(3), OTHER_ISSUE = id(4), OTHER_PROJECT = id(5), FILE_ID = id(6), ACTOR = id(7);
const FILE = 'synthetic-rows.csv', AT = '2026-12-04T09:00:00Z', TEXT = '보내지 않은 댓글';
const wait = { timeout: 8000 };
vi.setConfig({ testTimeout: 30_000 });

const project = (projectId: string) => ({
  id: projectId, modelId: projectId, model: { code: 'ETCH-300', name: '식각', vendorName: '설비사' }, kind: 'new', stage: 'alpha',
  owner: { id: ACTOR, displayName: 'Developer' }, softwareId: null, targetDate: null, nextStages: [], reopenTo: null, openRound: { id: ROUND, seq: 3 }, version: '1',
  gateTarget: null, gate: { latest: null },
}) as Project;
const round = {
  id: ROUND, projectId: PROJECT, seq: 3, stage: 'alpha', status: 'open', version: '1', sampleManifestDigest: '',
  sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { reasons: [], decisions: {} }, basis: {},
} as unknown as RoundDetail;
const reply = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const answer = (over: Partial<ActionResponse<unknown>> = {}) => ({ outcome: 'ok', data: { id: ISSUE }, fieldErrors: [], replayed: false, version: null, correlationId: 'test', ...over }) as ActionResponse<never>;
const session = testSession(['platform:view', ISSUE_CONTRIBUTE, ISSUE_TRIAGE], { user: { id: ACTOR } });
let respond: (request: MenuAction) => ActionResponse<never> | Promise<ActionResponse<never>>;
let writes: MenuAction[];
const adapter = testAdapter({
  session: () => session,
  menuQuery: async request => {
    const params = request.params as Record<string, unknown>;
    switch (request.endpoint) {
      case 'logLifecycle.issueAttachmentPreview': return reply({
        attachmentId: FILE_ID, sha256: 'a'.repeat(64), rows: [1, 2, 3].map(row => ({ row, cells: ['value', String(row)] })), format: 'text', encoding: 'utf-8', delimiter: 'comma',
        sheet: null, sheets: [], encodingReplaced: false, nextFrom: null, truncated: { columns: false, cells: false },
      });
      case 'logLifecycle.validationIssueActivity': return reply({ rows: [{
        kind: 'attachment', id: FILE_ID, attachmentId: FILE_ID, fileName: FILE, sizeBytes: 38, action: 'attached', reason: null, actorId: ACTOR, at: AT,
      }] });
      case 'logLifecycle.projectDetail': return reply(project(PROJECT));
      case 'logLifecycle.roundWorkspace': return reply({
        project: { ...project(PROJECT), softwareLabel: null }, materials: { rows: [] },
        rounds: [{ id: round.id, seq: round.seq, stage: round.stage, status: round.status, sampleCount: 0,
          validation: null, gateDecision: null, latestRequestCreatedAt: null, latestAttempt: null,
          roundLogFiles: { roundId: round.id, seq: round.seq, rows: [] }, latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null }],
      } satisfies RoundWorkspace);
      case 'logLifecycle.roundDetail': return reply(round);
      case 'logLifecycle.validationIssueDetail': return reply({
        id: params.issueId, projectId: PROJECT, firstRoundId: ROUND, title: params.issueId === OTHER_ISSUE ? 'Other validation issue' : 'Synthetic validation issue', body: 'Details',
        expected: null, actual: null, repro: null, reporterActorId: ACTOR, createdAt: AT, displayNo: 1,
        state: 'reported', assigneeActorId: null, lastTransition: null, stateVersion: '0', occurrences: { rows: [] },
        allowedTransitions: [{ toState: 'dismissed', requirements: {
          reason: 'required', assigneeActorId: 'optional', basisCommentId: 'optional', occurrenceId: 'forbidden', duplicateOfIssueId: 'optional',
        } }],
      });
      default: return reply({ rows: [], total: 0 });
    }
  },
  menuAction: async request => { writes.push(request); return respond(request); },
});

let platform: ReturnType<typeof usePlatform>;
/** Mounts the screen by address the way the app's outlet does: another menu or another project is another instance. */
function Outlet() {
  platform = usePlatform();
  const route = platform.route;
  return route && 'projectId' in route.params ? <LifecyclePage key={JSON.stringify([route.menu.id, route.params])} params={route.params} /> : <p>다른 화면</p>;
}
/** Stands in for the shell's one question. */
function Question() {
  const request = useLeaveRequest();
  return request && <div role="alertdialog" aria-label="이동 확인">
    <button type="button" onClick={request.cancel}>머무르기</button>
    <button type="button" onClick={request.confirm}>변경 버리고 이동</button>
  </div>;
}
function Slot() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

// Load the lazy comment editor first, so its import time does not count against a wait inside a test (#4079).
beforeAll(loadCommentEditor);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  writes = [];
  respond = () => answer();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const editor = () => screen.findByRole('textbox', { name: '댓글 작성' }, wait);
const expectText = (text: string) => waitFor(async () => expect((await editor()).textContent).toBe(text), wait);
const question = () => screen.queryAllByRole('alertdialog', { name: '이동 확인' });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const send = () => press('댓글 남기기');
async function type(text = TEXT) {
  fireEvent.paste(await editor(), { clipboardData: { files: [], items: [], getData: (kind: string) => (kind === 'text/plain' ? text : '') } });
  await expectText(text);
}
async function cite() {
  fireEvent.click(await within(await screen.findByRole('region', { name: '첨부' }, wait)).findByRole('button', { name: `${FILE} 미리보기` }, wait));
  const dialog = within(await screen.findByRole('dialog', { name: FILE }, wait));
  fireEvent.click(await dialog.findByRole('button', { name: '2행' }, wait));
  fireEvent.click(dialog.getByRole('button', { name: '인용' }));
  await screen.findByRole('button', { name: '인용 제거' }, wait);
}
const toList = () => act(() => { platform.navigate(platform.linkTo('log-models')); });
const toProject = (projectId: string) => act(() => { platform.navigate(platform.linkTo('log-model-project', { params: { projectId } })); });
const toRound = () => act(() => { platform.navigate(platform.linkTo('log-model-round', { params: { projectId: PROJECT, roundId: ROUND }, page: { issue: ISSUE } })); });
/** jsdom delivers a traversal in later tasks, and a held Back adds the way forward again. */
const back = () => act(async () => { window.history.back(); for (let hop = 0; hop < 8; hop += 1) await new Promise(done => { setTimeout(done, 0); }); });
async function open() {
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>
    <KernelFormSurfaceHost><Outlet /><Question /></KernelFormSurfaceHost><Slot />
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  toRound();
  await editor();
}
async function closeIssue() {
  press('상세 닫기');
  await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
}

it.each([
  ['another menu', toList, () => screen.findByText('다른 화면')],
  ['another project', () => toProject(OTHER_PROJECT), () => waitFor(() => expect(window.location.pathname).toContain(OTHER_PROJECT))],
  ['Back', back, () => screen.findByText('다른 화면')],
] as const)('asks once before %s; staying keeps the text and discarding moves on', async (_name, move, arrived) => {
  await open();
  const here = window.location.pathname;
  await type();
  await move();
  expect(question()).toHaveLength(1);
  press('머무르기');
  expect(window.location.pathname).toBe(here);
  await expectText(TEXT);

  await move();
  press('변경 버리고 이동');
  await arrived();
  expect(question()).toHaveLength(0);
  toRound();
  await expectText('');
});

it('asks for a file reference without text', async () => {
  await open();
  await cite();
  toList();
  expect(question()).toHaveLength(1);
});

it('does not ask for an empty or whitespace editor', async () => {
  await open();
  await type('   ');
  toList();
  await screen.findByText('다른 화면');
  expect(question()).toHaveLength(0);
});

it('keeps the text without asking when the drawer closes or shows another issue, and asks for it from there', async () => {
  await open();
  await type();
  await closeIssue();
  expect(question()).toHaveLength(0);
  act(() => { platform.setPage({ issue: OTHER_ISSUE }); });
  await screen.findByRole('heading', { name: /Other validation issue/ }, wait);
  await expectText('');
  expect(question()).toHaveLength(0);

  toList();
  expect(question()).toHaveLength(1);
  press('머무르기');
  act(() => { platform.setPage({ issue: ISSUE }); });
  await expectText(TEXT);
});

it('asks while the comment is being sent and not once it is saved', async () => {
  let deliver!: (response: ActionResponse<never>) => void;
  respond = () => new Promise(resolve => { deliver = resolve; });
  await open();
  await type();
  send();
  await waitFor(() => expect(writes).toHaveLength(1), wait);
  toList();
  expect(question()).toHaveLength(1);
  press('머무르기');
  await act(async () => { deliver(answer()); });
  await expectText('');

  toList();
  await screen.findByText('다른 화면');
  expect(question()).toHaveLength(0);
});

it('asks while a send is unconfirmed, until the same request is confirmed', async () => {
  respond = () => answer({ outcome: 'unknown', data: null });
  await open();
  await type();
  send();
  const replay = await screen.findByRole('button', { name: '같은 요청 다시 보내기' }, wait);
  toList();
  expect(question()).toHaveLength(1);
  press('머무르기');

  respond = () => answer();
  fireEvent.click(replay);
  await expectText('');
  toList();
  await screen.findByText('다른 화면');
  expect(question()).toHaveLength(0);
});

it('asks one question for a comment and an open state change, and discarding drops both', async () => {
  await open();
  await type();
  press('상태 변경');
  fireEvent.click(await screen.findByRole('radio', { name: '기각' }, wait));
  toList();
  expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
  press('변경 버리고 이동');
  await screen.findByText('다른 화면');
  toRound();
  await expectText('');
  expect(screen.queryByRole('radio', { name: '기각' })).toBeNull();
});
