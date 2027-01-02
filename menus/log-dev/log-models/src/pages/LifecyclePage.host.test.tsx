// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent, waitFor as waitForDom, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useI18n, useMenuAction, usePlatform } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession, ToastProbe, useLeaveRequest } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { richContentPlainText, DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { groupId, roundLogBudgetCutoff, roundLogRefusal, roundLogUpload, spaceId, type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery, type RoundWorkspace, type UploadFileInput, type UploadedFile } from '@ap/contracts';
import type { Model, Project, RequestDetail, RoundDetail, RuleResult } from '../endpoints';
import { actionNamed, endpointNamed, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, PROJECT_MANAGE, ROUND_MANAGE } from '../endpoints';

// The real Kernel host renders the whole Round workbench per test (3–5 s under CI load); the 5 s default of that time would end a test while its first lazy read is still pending.
vi.setConfig({ testTimeout: 30_000 });
import { manifests } from '../index';
import { setRoundSourceView } from '../round-source-slot';
import type { IssueActivityEntry, TipTapDoc, ValidationIssueDetail } from '../endpoints';
import LifecyclePage from './LifecyclePage';
import LegacyRoundEntry from './LegacyRoundEntry';
import { loadCommentEditor } from './__tests__/comment-editor-support';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AT = '2026-11-07T00:00:00Z';
const project: Project = { id: ID, modelId: ID, model: { code: 'ETCH-300', name: '식각', vendorName: '설비사' }, kind: 'new', stage: 'alpha', softwareId: null, owner: { id: ID, displayName: '김개발' }, targetDate: null, nextStages: ['beta'], reopenTo: null, openRound: { id: ID, seq: 3 }, version: '7', gateTarget: 'beta', gate: { latest: null } };
const round: RoundDetail = { id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT, specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '7', reasons: [], decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} } };
const attempt = (id: string): RequestDetail['attempts'][number] => ({ id, attemptNo: 1, outcome: 'succeeded', workerActorId: ID, verdict: 'fail', manifestMatches: true, counts: { FAIL: 13, PASS: 13 }, requiredUnchecked: 0, ruleCount: 26, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '' });
const request = (id: string): RequestDetail => ({ id, roundId: ID, roundSeq: 3, projectId: ID, modelId: ID, modelCode: 'ETCH-300', softwareLabel: null, priority: 1, immediate: false, state: 'succeeded', attemptCount: 1, maxAttempts: 3, leaseExpiresAt: null, lastHeartbeatAt: null, requestedBy: { id: ID, displayName: '김개발' }, createdAt: AT, endedAt: AT, latestVerdict: 'fail', version: '9', cancelReason: null, attempts: [attempt(id)] });
const rules: RuleResult[] = Array.from({ length: 26 }, (_, i) => ({ id: `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, '0')}`, ruleId: `R-${String(i + 1).padStart(3, '0')}`, result: i % 2 ? 'FAIL' : 'PASS', required: i % 2 === 1, expected: '기대', observed: '관측', evidence: [], hasExcerpt: false }));
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const registry = createRegistry({ permissions: [PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK], spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '개발 모델 관리', en: 'Model development' }, homeMenuId: 'log-models' }], groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }], menus: manifests });
function DetailHost() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
let restoreGeometry: () => void;
let browserPreferences: ReturnType<typeof memoryStorage>;
let root: Root;
let container: HTMLDivElement;
// Load the lazy comment editor first, so its import time does not count against a wait inside a test (#4079).
beforeAll(loadCommentEditor);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  browserPreferences = memoryStorage();
  vi.stubGlobal('localStorage', browserPreferences);
  vi.stubGlobal('sessionStorage', memoryStorage());
  restoreGeometry = stubCompactTableGeometry(900);
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); restoreGeometry(); vi.restoreAllMocks(); });

/** Optional extra server reads (#1808 issue endpoints); unset = the Kernel gets `ok(null)` as before. */
let extraRead: ((q: MenuQuery<Record<string, unknown>>) => ApiResponse<never> | Promise<ApiResponse<never>> | undefined) | null = null;
/** The mounted screen's live language switch (the reader changing language on the open screen). */
let switchLanguage: (lang: 'ko' | 'en') => void = () => { throw new Error('No screen mounted'); };
function LeaveProbe() { const leave = useLeaveRequest(); return leave && <button type="button" onClick={leave.confirm}>변경 버리고 이동</button>; }
function LanguageProbe() { switchLanguage = useI18n().setLang; return null; }
const lifetimeRefresh = (name: string) => ({
  ...actionNamed('projectUpdate'), id: `syntheticLifetime.${name}`, invalidates: [endpointNamed(name)],
});
const lifetimeReads = {
  roundDetail: lifetimeRefresh('roundDetail'),
  projectDetail: lifetimeRefresh('projectDetail'),
  roundDiscussion: lifetimeRefresh('roundDiscussion'),
  models: lifetimeRefresh('models'),
  rounds: lifetimeRefresh('rounds'),
  roundResults: { ...lifetimeRefresh('roundDetail'), id: 'syntheticLifetime.roundResults',
    invalidates: ['roundDetail', 'requestDetail', 'ruleResults'].map(endpointNamed) },
  closeRequests: { ...lifetimeRefresh('requests'), id: 'syntheticLifetime.closeRequests',
    invalidates: ['requests', 'requestDetail'].map(endpointNamed) },
};
type LifetimeRead = keyof typeof lifetimeReads;
function vfReadOwner(params: Record<string, unknown>) {
  return { projectId: ID, roundId: params.roundId, requestId: params.requestId, attemptId: params.attemptId };
}

function mount(search = '', count = 1, route = 'round', extra: (typeof ISSUE_CONTRIBUTE)[] | NonNullable<typeof extraRead> = [], options: { projectId?: string; roundPath?: string; uploadFile?: NonNullable<Parameters<typeof testAdapter>[0]>['uploadFile']; administerMaterials?: boolean; omitGatePermission?: boolean; probes?: boolean; contribute?: boolean; link?: boolean; migrateRound?: boolean } = {}) {
  const projectId = options.projectId ?? ID;
  const extraPermissions = Array.isArray(extra) ? extra : [];
  const override = typeof extra === 'function' ? extra : undefined;
  const queries: MenuQuery<Record<string, unknown>>[] = [];
  const sent: { request: MenuAction; resolve(value: ActionResponse<unknown>): void }[] = [];
  const listeners = new Set<() => void>();
  const materialPermissions = options.administerMaterials ? ['console:access' as const] : [];
  const permissions = ['platform:view' as const, PROJECT_MANAGE, ROUND_MANAGE, ...(options.omitGatePermission ? [] : [GATE_DECIDE]), ...extraPermissions, ...(options.contribute ? [ISSUE_CONTRIBUTE] : []), ...(options.link ? [ISSUE_LINK] : []), ...materialPermissions];
  let session = testSession(permissions, { user: { id: ID } });
  const adapter = testAdapter({ ...(options.uploadFile ? { uploadFile: options.uploadFile } : {}), session: () => session, subscribe: l => { listeners.add(l); return () => listeners.delete(l); }, menuQuery: async q => {
    queries.push(q as MenuQuery<Record<string, unknown>>);
    const p = q.params as Record<string, unknown>;
    const overridden = override?.(q as MenuQuery<Record<string, unknown>>);
    if (overridden) return overridden;
    if (q.endpoint === 'logLifecycle.models') {
      const filters = (p.filters ?? []) as { id: string; value?: string[] }[];
      const rows: Model[] = [{ id: B, code: 'MODEL-B', name: '다른 모델', vendorName: '설비사', vendorId: ID, processes: [], updatedAt: AT, validation: 'none', pendingRequests: 0, gateDecision: null, project: { projectId: B, stage: 'alpha', latestRound: { id: B, seq: 1, status: 'open' } } }];
      const selected = rows.filter(m => !filters.some(f => f.id === 'id' && !f.value?.includes(m.id)));
      return ok({ rows: selected, total: selected.length });
    }
    if (q.endpoint === 'logLifecycle.rounds') return ok({ rows: [{ ...round, createdBy: ID }], total: 1 });
    if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
    if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
      project: { ...project, softwareLabel: null },
      materials: { rows: [] },
      rounds: [{ id: round.id, seq: round.seq, stage: round.stage, status: round.status, sampleCount: 0,
        validation: null, gateDecision: null, latestRequestCreatedAt: null, latestAttempt: null,
        roundLogFiles: { roundId: round.id, seq: round.seq, rows: [] }, latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null }],
    } satisfies RoundWorkspace);
    if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
    if (q.endpoint === 'logLifecycle.requests') return ok({ rows: Array.from({ length: count }, (_, i) => request(i === 0 ? ID : i === 1 ? B : `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`)).slice(Number(p.page ?? 0) * 25, (Number(p.page ?? 0) + 1) * 25), total: count });
    if (q.endpoint === 'logLifecycle.requestDetail') return ok(request(String(p.requestId)));
    if (q.endpoint === 'logLifecycle.ruleResults') {
      let rows = rules.filter(r => (!p.results || (p.results as string[]).includes(r.result)) && (!p.required || r.required));
      if ((p.sorting as { id: string }[] | undefined)?.[0]?.id === 'result') rows = [...rows].sort((a, b) => a.result.localeCompare(b.result));
      return ok({ rows: rows.slice(Number(p.page ?? 0) * 25, (Number(p.page ?? 0) + 1) * 25), total: rows.length });
    }
    if (q.endpoint === 'logLifecycle.evidenceStates') {
      // Mirrors the server's rules over the fixture: no stored excerpt means not_submitted, and a different pinned hash for the same file means hash_mismatch.
      const found = rules.find(r => r.id === p.ruleResultId);
      return ok(found ? { rows: found.evidence.map((e, evidenceIndex) => ({ ruleResultId: found.id, evidenceIndex, evidenceRef: { fileRef: e.fileRef, line: e.line, fileSha256: e.fileSha256 }, excerptState: e.hasExcerpt ? 'not_loaded' : 'not_submitted', sourceState: round.sampleSet.files.some(f => f.fileRef === e.fileRef && f.sha256 !== e.fileSha256) ? 'hash_mismatch' : 'not_checked' })) } : null);
    }
    return extraRead?.(q as MenuQuery<Record<string, unknown>>) ?? ok(null);
  }, menuAction: req => req.action.startsWith('syntheticLifetime.')
    ? Promise.resolve({ outcome: 'ok', data: null, fieldErrors: [], version: '7', replayed: false, correlationId: 'synthetic-refresh' })
    : new Promise(resolve => sent.push({ request: req, resolve })) });
  let refreshRead: (name: LifetimeRead) => Promise<void> = async () => { throw new Error('Missing read probe'); };
  let updateProject: () => void = () => { throw new Error('Missing action probe'); };
  function LifetimeProbe() {
    const action = useMenuAction(actionNamed('projectUpdate'));
    const round = useMenuAction(lifetimeReads.roundDetail);
    const projectDetail = useMenuAction(lifetimeReads.projectDetail);
    const discussion = useMenuAction(lifetimeReads.roundDiscussion);
    const models = useMenuAction(lifetimeReads.models);
    const rounds = useMenuAction(lifetimeReads.rounds);
    const roundResults = useMenuAction(lifetimeReads.roundResults);
    const closeRequests = useMenuAction(lifetimeReads.closeRequests);
    refreshRead = async name => {
      const write = { roundDetail: round, projectDetail, roundDiscussion: discussion, models, rounds, roundResults, closeRequests }[name];
      await write.run({ id: ID }, { expectedVersion: '7' });
    };
    updateProject = () => { void action.run({ id: ID, ownerActorId: ID }, { expectedVersion: '7' }); };
    return null;
  }
  let params: Record<string, string> = {};
  if (options.roundPath) {
    const initialQuery = options.migrateRound && !search ? '' : `?v=1${search}`;
    window.history.replaceState(null, '', options.roundPath + initialQuery);
    const match = registry.matchRoute(window.location.pathname);
    if (match?.menu.id !== 'log-model-round') {
      throw new Error(`Expected log-model-round to match ${window.location.pathname}`);
    }
    params = match.params;
  } else {
    let pathname: string;
    switch (route) {
      case 'models':
        pathname = '/logDev/log-models';
        break;
      case 'requests':
        pathname = '/logDev/log-validation-requests';
        break;
      case 'project':
        pathname = `/logDev/log-model-project/${projectId}`;
        params = { projectId };
        break;
      default:
        pathname = `/logDev/log-model-round/${ID}/${ID}`;
        params = route === 'round' ? { projectId, roundId: ID } : { projectId };
    }
    window.history.replaceState(null, '', `${pathname}?v=1${search}`);
  }
  const history = vi.spyOn(window.history, 'pushState');
  function MigratedRoundRoute() {
    const { route: matched } = usePlatform();
    return matched?.menu.id === 'log-model-round' ? <LegacyRoundEntry /> : <LifecyclePage params={matched?.params ?? {}} />;
  }
  const render = () => act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>{options.migrateRound ? <MigratedRoundRoute /> : <LifecyclePage params={params} />}<DetailHost /><ToastProbe /><LanguageProbe /><LeaveProbe />{options.probes && <LifetimeProbe />}</DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
  render();
  return {
    queries, sent, history,
    setLivePermission: (grant: typeof GATE_DECIDE | typeof ISSUE_CONTRIBUTE, enabled: boolean) => {
      // Change one grant within the generation. Adapter notifications also replace the Kernel session generation.
      Object.assign(session, { user: { ...session.user, permissions: enabled ? permissions : permissions.filter(permission => permission !== grant) } });
      render();
    },
    refresh: (name: LifetimeRead) => act(async () => refreshRead(name)),
    updateProject: () => act(updateProject),
    switchSession: () => act(() => { session = testSession(permissions, { user: { id: B } }); listeners.forEach(l => l()); }),
    setGatePermission: ({ enabled }: { enabled: boolean }) => act(() => {
      session = testSession(enabled ? permissions : permissions.filter(permission => permission !== GATE_DECIDE), { user: { id: ID } });
      listeners.forEach(l => l());
    }),
  };
}
const issueRow = (id: string, title: string) => ({ id, projectId: ID, firstRoundId: ID, title, reporterActorId: ID, createdAt: AT, lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0 });
const issueDetail = (id: string, title: string, body: string): ValidationIssueDetail => ({
  ...issueRow(id, title), body, expected: null, actual: null, repro: null, occurrences: { rows: [] },
  displayNo: 12, state: 'reported', assigneeActorId: null, lastTransition: null, stateVersion: '0', allowedTransitions: [],
});
const plainDoc = (text: string): TipTapDoc => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const activityComment = (id: string, body: string, actorId = ID, bodyRichContent: TipTapDoc | null = null): IssueActivityEntry =>
  ({ kind: 'comment', id, body, actorId, bodyRichContent, correctsCommentId: null, references: [], at: AT });
const editorSelector = '[role="textbox"][aria-label="댓글 작성"]';
function pasteComment(value: string, html = '') {
  const editor = element(editorSelector);
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { files: [], items: [], getData: (type: string) => type === 'text/html' ? html : type === 'text/plain' ? value : '' },
  });
  act(() => editor.dispatchEvent(event));
}
function element(selector: string, parent: ParentNode = document): HTMLElement {
  const found = parent.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}
function button(name: string | RegExp, parent: ParentNode = document): HTMLButtonElement {
  const found = [...parent.querySelectorAll<HTMLButtonElement>('button')].find(b => typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''));
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}
const click = (node: HTMLElement) => act(() => node.click());
const text = (value: string, parent: ParentNode = document) => [...parent.querySelectorAll('*')].some(n => n.textContent === value);
async function waitFor(assertion: () => void) {
  for (let i = 0; i < 50; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 49) throw error; }
  }
}
function activateRoundTab(name: string) { const node = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(n => n.textContent?.startsWith(name)); if (!node) throw new Error('Missing tab ' + name); act(() => { node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); }); }
const workspaceRoundTab = (name: string) => within(element('[role="tablist"][aria-label="차수 상세 보기"]')).getByRole('tab', { name });
const roundSelector = () => within(container).getByRole('combobox', { name: '차수 목록' });
function selectWorkspaceRound(label: string) {
  fireEvent.click(roundSelector());
  fireEvent.click(within(document.body).getByRole('option', { name: label }));
}
const rulesRegion = () => element('section[aria-label="규칙 결과"]');
const requestsRegion = () => element('section[aria-label="차수 검증 실행 요청"]');
const query = () => new URLSearchParams(window.location.search);
async function traverse(direction: 'back' | 'forward' | number) {
  await act(async () => {
    const arrived = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
    if (typeof direction === 'number') window.history.go(direction);
    else window.history[direction]();
    await arrived;
  });
}
const ready = () => waitFor(() => expect(text('R-002')).toBe(true));
function change(selector: string, value: string) {
  const node = element(selector) as HTMLInputElement;
  act(() => {
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('lifecycle interactions with the real Kernel host', () => {
  it.each([
    ['canonical', ID],
    ['uppercase', ID.toUpperCase()],
    ['mixed-case', `A${ID.slice(1)}`],
  ])('admits a %s Round link with the canonical Round response', async (_spelling, roundId) => {
    const roundPath = `/logDev/log-model-round/${ID}/${roundId}`;
    const t = mount('', 1, 'round', [], { roundPath });

    await ready();
    expect(t.queries.find(q => q.endpoint === 'logLifecycle.roundDetail')?.params).toEqual({ roundId: ID });
    expect(window.location.pathname).toBe(roundPath);
  });

  it('refuses a mixed-case Round link under a different development project', async () => {
    const roundPath = `/logDev/log-model-round/${B}/A${ID.slice(1)}`;
    const t = mount('', 1, 'round', q => q.endpoint === 'logLifecycle.projectDetail' ? ok({ ...project, id: B }) : undefined, { roundPath });

    await waitFor(() => expect(within(container).getByRole('alert')).toHaveTextContent('이 개발 건에 속한 차수가 아닙니다.'));
    expect(text('R-002')).toBe(false);
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.ruleResults')).toBe(false);
  });

  it('re-reads evidence states on every drawer open and never re-shows a prior answer after revocation', async () => {
    const ev = { fileRef: 'synthetic://sample-01', line: 7, fileSha256: 'a'.repeat(64), hasExcerpt: true };
    let revoked = false;
    const t = mount('&result=all', 1, 'round', q => {
      const p = q.params as Record<string, unknown>;
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: rules.map(r => r.ruleId === 'R-002' ? { ...r, evidence: [ev], hasExcerpt: true } : r), total: rules.length });
      if (q.endpoint === 'logLifecycle.evidenceStates') return ok(revoked ? null : { rows: [{ ruleResultId: p.ruleResultId, evidenceIndex: 0, evidenceRef: { fileRef: ev.fileRef, line: ev.line, fileSha256: ev.fileSha256 }, excerptState: 'not_loaded', sourceState: 'not_checked' }] });
      return undefined;
    });
    await ready();
    const evidenceReads = () => t.queries.filter(q => q.endpoint === 'logLifecycle.evidenceStates');
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    await waitFor(() => expect(button('발췌 보기')).toBeTruthy());
    expect(evidenceReads()).toHaveLength(1);
    expect(evidenceReads()[0]?.params).toEqual({ ruleResultId: rules[1]?.id });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('발췌 열람 전');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('원본 미확인');
    click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    revoked = true;
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    // Immediately after reopening, the previous answer is not shown while the new read is pending.
    expect(document.querySelector('[role="dialog"]')?.textContent ?? '').not.toContain('발췌 열람 전');
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('근거 상태를 읽을 수 없습니다'));
    expect(evidenceReads()).toHaveLength(2);
    expect([...document.querySelectorAll('button')].some(b => b.textContent === '발췌 보기')).toBe(false);
  });

  it('never shows a cached excerpt body or evidence state after close, revocation and an offline reopen', async () => {
    const BODY = 'SYNTHETIC BODY · 합성 발췌';
    const ev = { fileRef: 'synthetic://sample-01', line: 7, fileSha256: 'a'.repeat(64), hasExcerpt: true };
    const denied = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' } as ApiResponse<never>;
    let revoked = false;
    const t = mount('&result=all', 1, 'round', q => {
      const p = q.params as Record<string, unknown>;
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: rules.map(r => r.ruleId === 'R-002' ? { ...r, evidence: [ev], hasExcerpt: true } : r), total: rules.length });
      if (q.endpoint === 'logLifecycle.evidenceStates') return ok(revoked ? null : { rows: [{ ruleResultId: p.ruleResultId, evidenceIndex: 0, evidenceRef: { fileRef: ev.fileRef, line: ev.line, fileSha256: ev.fileSha256 }, excerptState: 'not_loaded', sourceState: 'not_checked' }] });
      if (q.endpoint === 'logLifecycle.excerpt') return revoked ? denied : ok({ deleted: false, excerpt: BODY });
      return undefined;
    });
    const reads = (name: string) => t.queries.filter(q => q.endpoint === `logLifecycle.${name}`).length;
    const dialog = () => document.querySelector('[role="dialog"]')?.textContent ?? '';
    const page = () => document.body.textContent ?? '';
    const network = (online: boolean) => act(() => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });
    try {
      await ready();
      click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
      await waitFor(() => expect(button('발췌 보기')).toBeTruthy());
      click(button('발췌 보기'));
      await waitFor(() => expect(dialog()).toContain(BODY));
      expect(reads('excerpt')).toBe(1);
      // Closing the excerpt returns to the rule drawer, which reads the states again.
      click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(button('발췌 보기')).toBeTruthy());
      expect(reads('evidenceStates')).toBe(2);
      // Revoked and offline: a reopened excerpt starts with no prior body and sends nothing until the connection returns.
      revoked = true;
      network(false);
      click(button('발췌 보기'));
      await waitFor(() => expect(dialog()).toContain('로그 발췌'));
      await act(async () => { await settleQueries(); });
      expect(page()).not.toContain(BODY);
      expect(reads('excerpt')).toBe(1);
      network(true);
      await waitFor(() => expect(dialog()).toContain('권한 없음 · 이 원본의 발췌 열람 권한이 없습니다.'));
      expect(reads('excerpt')).toBe(2);
      expect(page()).not.toContain(BODY);
      click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(dialog()).toContain('근거 상태를 읽을 수 없습니다'));
      click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
      // Offline reopen of the rule drawer: no cached `not_loaded` row or 발췌 보기 button, no request until online.
      const before = reads('evidenceStates');
      network(false);
      click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
      await waitFor(() => expect(dialog()).toContain('규칙 상세'));
      expect(dialog()).not.toContain('R-002');
      await act(async () => { await settleQueries(); });
      expect(dialog()).not.toContain('발췌 열람 전');
      expect([...document.querySelectorAll('button')].some(b => b.textContent === '발췌 보기')).toBe(false);
      expect(reads('evidenceStates')).toBe(before);
      network(true);
      await waitFor(() => expect(dialog()).toContain('근거 상태를 읽을 수 없습니다'));
      expect(reads('evidenceStates')).toBe(before + 1);
      expect(page()).not.toContain(BODY);
    } finally {
      network(true);
    }
  });

  it.each([['modelId', ID, { id: 'id', op: 'in', value: [ID] }], ['processId', 'none', { id: 'processes', op: 'isEmpty' }]])('projects the hierarchy %s page key into the existing list condition', async (key, value, condition) => {
    const queries: MenuQuery<Record<string, unknown>>[] = [];
    const adapter = testAdapter({ menuQuery: async q => { queries.push(q as MenuQuery<Record<string, unknown>>); return ok({ rows: [], total: 0 }); } });
    window.history.replaceState(null, '', `/logDev/log-models?v=1&${key}=${value}`);
    act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><LifecyclePage params={{}} /><DetailHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
    await waitFor(() => expect(queries.find(q => q.endpoint === 'logLifecycle.models')?.params.filters).toContainEqual(condition));
  });
  it('keeps an overlong model search editable and commits the next valid draft once', async () => {
    const t = mount('&q=MODEL&page=2', 1, 'models');
    await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.models' && q.params.q === 'MODEL')).toBe(true));
    const replace = vi.spyOn(window.history, 'replaceState');
    const selector = 'input[type="search"]';
    const search = element(selector) as HTMLInputElement;
    const pasted = 'x'.repeat(201);
    const waitForDebounce = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });

    act(() => search.focus());
    change(selector, pasted);
    await waitForDebounce();
    expect(document.querySelector(selector)).toBe(search);
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe(pasted);
    expect(within(element('[data-testid="log-models"]')).getByRole('alert').textContent).toBe('검색어를 200자 이내로 입력해 주세요.');
    expect(query().get('q')).toBe('MODEL');
    expect(query().get('page')).toBe('2');
    expect(t.history).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();

    change(selector, 'MODEL-');
    change(selector, 'MODEL-B');
    expect(query().get('q')).toBe('MODEL');
    await waitForDebounce();
    await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.models' && q.params.q === 'MODEL-B' && q.params.page === 0)).toBe(true));
    expect(query().get('q')).toBe('MODEL-B');
    expect(query().has('page')).toBe(false);
    expect(within(element('[data-testid="log-models"]')).queryByRole('alert')).toBeNull();
    expect(t.history).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it.each(['before', 'after'] as const)('keeps a model search space typed %s the first URL acknowledgement', async timing => {
    window.history.replaceState(null, '', '/logDev/log-models?v=1&q=Restored');
    window.history.pushState(null, '', window.location.href);
    mount('', 1, 'models');
    const search = await within(document.body).findByRole('searchbox', { name: '모델 코드·이름 검색' }) as HTMLInputElement;
    const replace = vi.spyOn(window.history, 'replaceState');
    const selector = 'input[type="search"]';
    const waitForDebounce = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });

    change(selector, timing === 'before' ? 'Alpha ' : 'Alpha');
    await waitForDebounce();
    expect(query().get('q')).toBe('Alpha');
    expect(replace).toHaveBeenCalledTimes(1);
    replace.mockClear();

    if (timing === 'after') {
      change(selector, `${search.value} `);
      await waitForDebounce();
    }
    expect(search.value).toBe('Alpha ');
    expect(replace).not.toHaveBeenCalled();

    change(selector, `${search.value}Beta`);
    await waitForDebounce();
    expect(search.value).toBe('Alpha Beta');
    expect(replace).toHaveBeenCalledTimes(1);
    expect(query().get('q')).toBe('Alpha Beta');

    change(selector, `${search.value} `);
    await waitForDebounce();
    await traverse('back');
    expect(search.value).toBe('Restored');
    expect(query().get('q')).toBe('Restored');
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('uses the small button variant for request registration in the page head', async () => {
    mount('', 1, 'requests');
    await waitFor(() => {
      expect(button('요청 등록', element('header')).className.split(' ')).toEqual(expect.arrayContaining(['h-8', 'px-3']));
    });
  });
  it('uses 차수 in the requests menu description, which menu search shows and the page head does not (#4694)', async () => {
    const text = '차수별 검증 실행 요청·시도·결과와 취소 이력';
    expect(manifests.find(menu => menu.id === 'log-validation-requests')?.description).toMatchObject({ ko: text });
    mount('', 1, 'requests');
    await waitFor(() => { expect(element('header').textContent).not.toBe(''); });
    expect(within(element('header')).queryByTitle(text)).toBeNull();
    expect(element('header').textContent).not.toContain(text);
  });
  it('uses 차수 in request registration errors returned by the server', async () => {
    const t = mount('', 1, 'requests', q => {
      if (q.endpoint === 'logLifecycle.rounds') return ok({ rows: [{ ...round, projectId: B }] });
      if (q.endpoint === 'logLifecycle.queueStatus') {
        return ok({ runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: true }, serverAt: AT, immediateLimit: 2, withinWindow: true });
      }
    });
    await waitFor(() => expect(button('요청 등록')).toBeTruthy());
    click(button('요청 등록'));
    await waitFor(() => expect(document.querySelector('[role="combobox"]#request-project')).not.toBeNull());
    click(element('[role="combobox"]#request-project'));
    click(await within(document.body).findByRole('option', { name: 'MODEL-B · 다른 모델' }));
    await waitFor(() => expect(document.querySelector('[role="combobox"]#request-round')).not.toBeNull());
    click(element('[role="combobox"]#request-round'));
    click(await within(document.body).findByRole('option', { name: `${round.seq}차` }));
    const drawer = element('[role="dialog"]');
    click(button('요청 등록', drawer));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.requestCreate'));

    await act(async () => t.sent[0]!.resolve({
      outcome: 'invalid', data: null, version: null, replayed: false, correlationId: 'synthetic',
      fieldErrors: [{ path: ['roundId'], code: 'round_closed' }],
    }));
    expect(within(drawer).getByRole('alert').textContent).toContain('차수: 종료된 차수에는 요청을 등록할 수 없습니다.');
  });

  it('keeps request registration model search independent from the requests modelId filter', async () => {
    const t = mount(`&modelId=${ID}`, 1, 'requests');
    await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.requests' && q.params.modelId === ID)).toBe(true));
    click(button('요청 등록'));
    await waitFor(() => expect(document.querySelector('#request-model')).not.toBeNull());
    change('#request-model', 'MODEL-B');
    await waitFor(() => {
      const search = [...t.queries].reverse().find(q => q.endpoint === 'logLifecycle.models' && q.params.q === 'MODEL-B');
      expect(search).toBeDefined();
      expect(search?.params.filters ?? []).toEqual([]);
    });
    click(element('[role="combobox"]#request-project'));
    await waitFor(() => expect(text('MODEL-B · 다른 모델')).toBe(true));
    expect(query().get('modelId')).toBe(ID);
  });
  it('keeps the original model search focused while free Request registration waits for the selected Round', async () => {
    const choice = ok({ rows: [{ ...round, projectId: B }] });
    let hold = false;
    let reveal!: (reply: ApiResponse<never>) => void;
    const pending = new Promise<ApiResponse<never>>(resolve => { reveal = resolve; });
    const host = mount('', 1, 'requests', q => {
      if (q.endpoint === 'logLifecycle.rounds') return hold ? pending : choice;
      if (q.endpoint === 'logLifecycle.queueStatus') {
        return ok({ runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: true }, serverAt: AT, immediateLimit: 2, withinWindow: true });
      }
    }, { probes: true });
    const user = userEvent.setup();
    await waitFor(() => expect(button('요청 등록')).toBeEnabled());
    click(button('요청 등록'));
    const dialog = within(await within(document.body).findByRole('dialog', { name: '요청 등록' }));
    const model = dialog.getByRole('textbox', { name: '모델 검색' });
    const projectPicker = () => dialog.getByRole('combobox', { name: /개발 건 선택/ });
    const roundPicker = () => dialog.getByRole('combobox', { name: /^차수/ });
    const submit = dialog.getByRole('button', { name: '요청 등록' });
    change('#request-model', 'MODEL-B');
    await waitFor(() => expect(projectPicker()).toBeEnabled());
    click(projectPicker());
    click(await within(document.body).findByRole('option', { name: 'MODEL-B · 다른 모델' }));
    await waitFor(() => expect(roundPicker()).toBeEnabled());
    click(roundPicker());
    click(await within(document.body).findByRole('option', { name: `${round.seq}차` }));
    await waitFor(() => expect(submit).toBeEnabled());
    act(() => model.focus());

    hold = true;
    await host.refresh('rounds');
    await waitFor(() => expect(submit).toBeDisabled());
    expect(model).toHaveFocus();
    expect(model).not.toBeDisabled();
    expect(projectPicker()).toBeDisabled();
    expect(dialog.queryByRole('combobox', { name: /^차수/ })).toBeNull();
    await user.keyboard('X{Enter}');
    click(projectPicker());
    click(submit);
    expect(within(document.body).queryByRole('listbox')).toBeNull();
    await user.click(model);
    await user.keyboard('Y');
    expect(model).toHaveValue('MODEL-B');
    expect(host.sent).toHaveLength(0);

    await act(async () => reveal(choice));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(dialog.getByRole('textbox', { name: '모델 검색' })).toBe(model);
    expect(model).toHaveFocus();
    expect(roundPicker()).toHaveTextContent(`${round.seq}차`);
    await user.keyboard('{End}Z');
    expect(model).toHaveValue('MODEL-BZ');
  });
  it.each(['rounds', 'models'] as const)('retires the free Request attempt when its %s proof ends', async loss => {
    const selected = { ...round, projectId: B };
    const viable = { ...selected, id: B, seq: selected.seq + 1 };
    let modelMissing = false;
    let selectedClosed = false;
    const host = mount('', 1, 'requests', q => {
      if (q.endpoint === 'logLifecycle.models' && modelMissing) return ok({ rows: [], total: 0 });
      if (q.endpoint === 'logLifecycle.rounds') {
        expect(q.params.projectId).toBe(B);
        return ok({ rows: [selectedClosed ? { ...selected, status: 'closed' } : selected, viable] });
      }
      if (q.endpoint === 'logLifecycle.queueStatus') return ok({
        runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: true },
        serverAt: AT, immediateLimit: 2, withinWindow: true,
      });
    }, { probes: true });
    await waitFor(() => expect(button('요청 등록')).toBeEnabled());
    click(button('요청 등록'));
    const view = await within(document.body).findByRole('dialog', { name: '요청 등록' });
    const dialog = within(view);
    const model = dialog.getByRole('textbox', { name: '모델 검색' });
    const submit = dialog.getByRole('button', { name: '요청 등록' });
    const roundPicker = () => dialog.getByRole('combobox', { name: /^차수/ });
    const closedNotice = '고른 차수가 닫혀 선택을 지웠습니다.';
    const retry = () => dialog.queryByRole('button', { name: '같은 요청 다시 확인' });
    async function choose(picker: RegExp, option: string) {
      await waitFor(() => expect(dialog.getByRole('combobox', { name: picker })).toBeEnabled());
      click(dialog.getByRole('combobox', { name: picker }));
      click(await within(document.body).findByRole('option', { name: option }));
    }
    await choose(/개발 건 선택/, 'MODEL-B · 다른 모델');
    await choose(/^차수/, `${selected.seq}차`);
    click(submit);
    await waitFor(() => expect(host.sent[0]?.request).toMatchObject({
      action: 'logLifecycle.requestCreate', input: { roundId: selected.id },
    }));
    const settle = (index: number, outcome: 'ok' | 'error' | 'unknown', data: unknown = null) => act(async () => host.sent[index]!.resolve({
      outcome, data, version: null, replayed: false, correlationId: 'synthetic-register', fieldErrors: [],
    }));
    await settle(0, loss === 'rounds' ? 'unknown' : 'error');
    await waitFor(() => expect(retry()).not.toHaveAttribute('aria-disabled'));
    expect(model).toBeDisabled();
    click(retry()!);
    await waitFor(() => expect(host.sent[1]?.request).toBe(host.sent[0]?.request));

    selectedClosed = true;
    if (loss === 'models') modelMissing = true;
    await host.refresh(loss);
    await waitFor(() => {
      expect(retry()).toBeNull();
      expect(dialog.getByRole('textbox', { name: '모델 검색' })).toBe(model);
      expect(model).toBeEnabled();
      expect(model).not.toHaveAttribute('readonly');
    });
    expect(host.sent).toHaveLength(2);
    if (loss === 'rounds') {
      expect(roundPicker()).toHaveTextContent('열린 차수 선택');
      expect(roundPicker()).toHaveAccessibleDescription(closedNotice);
    } else {
      expect(dialog.queryByText(closedNotice)).toBeNull();
    }
    if (loss === 'models') {
      modelMissing = false;
      change('#request-model', 'MODEL-B');
      await choose(/개발 건 선택/, 'MODEL-B · 다른 모델');
    }
    await choose(/^차수/, `${viable.seq}차`);
    expect(dialog.queryByText(closedNotice)).toBeNull();
    click(submit);
    await waitFor(() => expect(host.sent[2]?.request).toMatchObject({
      action: 'logLifecycle.requestCreate', input: { roundId: viable.id },
    }));
    expect(host.sent[2]!.request.idempotencyKey).not.toBe(host.sent[0]!.request.idempotencyKey);
    const close = dialog.getByRole('button', { name: '상세 닫기' });
    act(() => close.focus());
    expect(close).toHaveFocus();
    await settle(1, 'ok', { requestId: ID });
    expect(view).toBeInTheDocument();
    expect(retry()).toBeNull();
    expect(dialog.getByRole('combobox', { name: /^차수/ })).toHaveTextContent(`${viable.seq}차`);
    expect(close).toHaveFocus();
    await settle(2, 'ok', { requestId: B });
    await waitFor(() => expect(view).not.toBeInTheDocument());
  });
  it('preserves the placement node when opening a Round within the same project', async () => {
    const node = `v/${ID}/p/none/m/${B}`;
    mount(`&node=${encodeURIComponent(node)}`, 1, 'project');
    await waitFor(() => expect(document.body.textContent).not.toContain('주소의 node'));
    await waitFor(() => expect(button('로그')).toBeTruthy());
    click(button('로그'));
    await waitFor(() => expect(button('차수 상세')).toBeTruthy());
    click(button('차수 상세'));
    await waitFor(() => expect(window.location.pathname).toBe(`/logDev/log-model-project/${ID}`));
    expect(query().get('round')).toBe(ID);
    expect(query().get('node')).toBe(node);
  });
  it('keeps the one request and its results mounted on rule page two and returns with Previous', async () => {
    const t = mount('&result=all'); await ready();
    click(button('다음', rulesRegion()));
    await waitFor(() => expect(text('R-026')).toBe(true));
    expect(query().get('rulesPage')).toBe('2');
    expect(query().has('requestsPage')).toBe(false);
    expect(text('26건 · 2페이지', rulesRegion())).toBe(true);
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.requests').every(q => q.params.page === 0)).toBe(true);
    click(button('이전', rulesRegion()));
    await ready();
    expect(query().has('rulesPage')).toBe(false);
  });
  it('selects B and clears its dependent attempt and rule page in one host write', async () => {
    const t = mount(`&result=all&request=${ID}&attempt=${ID}&rulesPage=2`, 2);
    await waitFor(() => expect(text('R-026')).toBe(true));
    t.history.mockClear();
    activateRoundTab('설정·이력');
    await waitFor(() => expect(text('bbbbbbbb', requestsRegion())).toBe(true)); t.history.mockClear();
    click(button('bbbbbbbb', requestsRegion()));
    await ready();
    expect(query().get('request')).toBe(B);
    expect(query().has('attempt')).toBe(false);
    expect(query().has('rulesPage')).toBe(false);
    expect(t.history).toHaveBeenCalledTimes(1);
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.ruleResults' && q.params.attemptId === B)).toBe(true);
  });
  it('pages requests and clears request, attempt and rule page atomically', async () => {
    const t = mount(`&result=all&request=${ID}&attempt=${ID}&rulesPage=2`, 26);
    await waitFor(() => expect(text('R-026')).toBe(true)); t.history.mockClear();
    activateRoundTab('설정·이력'); t.history.mockClear();
    click(button('다음', requestsRegion()));
    await waitFor(() => expect(query().get('requestsPage')).toBe('2'));
    expect(['request', 'attempt', 'rulesPage'].some(k => query().has(k))).toBe(false);
    expect(t.history).toHaveBeenCalledTimes(1);
    await ready();
    click(button('이전', requestsRegion()));
    await waitFor(() => expect(query().has('requestsPage')).toBe(false));
  });
  it('keeps the Gate decisive attempt in 결과·결함 when the requests page turns, until a row is clicked', async () => {
    const OTHER = 'cccccccc-cccc-4ccc-8ccc-000000000025';
    const OLD_ATTEMPT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const ids = Array.from({ length: 26 }, (_, i) => i === 0 ? ID : i === 1 ? B : `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`);
    const queries: MenuQuery<Record<string, unknown>>[] = [];
    const detail = (id: string) => ({ ...request(id), attempts: [{ ...attempt(id === ID ? ID : OLD_ATTEMPT), attemptNo: id === ID ? 7 : 2 }] });
    const session = testSession(['platform:view', PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE], { user: { id: ID } });
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async q => {
        queries.push(q as MenuQuery<Record<string, unknown>>);
        const p = q.params as Record<string, unknown>;
        if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
        if (q.endpoint === 'logLifecycle.roundDetail') return ok({ ...round, gateAvailability: { ...round.gateAvailability, basis: { version: 1, decisiveAttemptId: ID, decisiveVerdict: 'fail', attempts: [{ attemptId: ID, requestId: ID }] } } });
        if (q.endpoint === 'logLifecycle.requests') return ok({ rows: ids.map(id => detail(id)).slice(Number(p.page ?? 0) * 25, (Number(p.page ?? 0) + 1) * 25), total: 26 });
        if (q.endpoint === 'logLifecycle.requestDetail') return ok(detail(String(p.requestId)));
        if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: rules.filter(r => r.result === 'FAIL'), total: 13 });
        return ok(null);
      },
    });
    window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${ID}?v=1`);
    act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><LifecyclePage params={{ projectId: ID, roundId: ID }} /><DetailHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
    await ready();
    const head = () => element('[aria-label="선택 시도 서버 판정"]').textContent ?? '';
    expect(head()).toContain('시도 #7');
    activateRoundTab('설정·이력');
    // Page 1 holds the decisive request: it is shown in 결과·결함 but not chosen, so no row reads as active.
    await waitFor(() => expect(text(ID.slice(0, 8), requestsRegion())).toBe(true));
    expect(document.querySelector('section[aria-label="차수 검증 실행 요청"] [aria-current="true"]')).toBeNull();
    click(button('다음', requestsRegion()));
    await waitFor(() => expect(query().get('requestsPage')).toBe('2'));
    await waitFor(() => expect(text('cccccccc', requestsRegion())).toBe(true));
    expect(query().has('request')).toBe(false);
    expect(head()).toContain('시도 #7');
    expect(head()).toContain(`요청 ${ID.slice(0, 8)}`);
    expect(queries.filter(q => q.endpoint === 'logLifecycle.ruleResults').every(q => q.params.attemptId === ID)).toBe(true);
    expect(document.querySelector('section[aria-label="차수 검증 실행 요청"] [aria-current="true"]')).toBeNull();
    click(button('cccccccc', requestsRegion()));
    await waitFor(() => expect(query().get('request')).toBe(OTHER));
    await waitFor(() => expect(head()).toContain('시도 #2'));
    await waitFor(() => expect(queries.some(q => q.endpoint === 'logLifecycle.ruleResults' && q.params.attemptId === OLD_ATTEMPT)).toBe(true));
  });
  it.each(['FAIL', 'required', 'sort'])('applies %s from an unfiltered URL with one host write and a rule-page reset', async control => {
    const t = mount('&result=all&rulesPage=2'); await waitFor(() => expect(text('R-026')).toBe(true)); t.history.mockClear();
    if (control === 'FAIL') click(button('실패 13'));
    else if (control === 'required') { activateRoundTab('설정·이력'); t.history.mockClear(); click(element('#rules-required')); }
    else {
      activateRoundTab('설정·이력'); t.history.mockClear();
      click(element('[role="combobox"][aria-label="결과 정렬"]'));
      await waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
      click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find(n => n.textContent === '결과순')!);
    }
    await waitFor(() => expect(query().get(control === 'FAIL' ? 'result' : control)).toBe(control === 'FAIL' ? 'FAIL' : control === 'required' ? 'true' : 'result'));
    expect(query().has('rulesPage')).toBe(false);
    expect(t.history).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(text('R-002')).toBe(true));
    if (control === 'FAIL') expect(button('실패 13').getAttribute('aria-pressed')).toBe('true');
  });
  it.each(['requestsPage', 'rulesPage'])('rejects malformed %s before reading Round data', async key => {
    const t = mount(`&${key}=zero`);
    await waitFor(() => expect(document.body.textContent).toContain('페이지'));
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.roundDetail')).toBe(false);
  });
  it.each([
    ['an old offset-less value as +09:00', '2026-11-07T09:30', '2026-11-07T09:30:00+09:00'],
    ['a value with its offset', encodeURIComponent('2026-11-07T09:30+01:00'), '2026-11-07T09:30:00+01:00'],
  ])('reads requestedFrom from %s (#2587)', async (_, value, from) => {
    const t = mount(`&requestedFrom=${value}`, 1, 'requests');
    await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.requests')).toBe(true));
    expect(t.queries.find(q => q.endpoint === 'logLifecycle.requests')?.params).toMatchObject({ from });
    expect(t.history).not.toHaveBeenCalled();
  });
  it.each(['garbage', '2026-02-30T09:30', encodeURIComponent('2026-11-07T09:30+25:00')])('rejects requestedTo=%s before reading requests (#2587)', async value => {
    const t = mount(`&requestedTo=${value}`, 1, 'requests');
    await waitFor(() => expect(document.body.textContent).toContain('requestedTo'));
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.requests')).toBe(false);
  });
  it('keeps the selected request marked while its compact attempt history and result action are open', async () => {
    mount(`&request=${ID}`, 1, 'requests');
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    await waitFor(() => expect(document.querySelector(`[data-row-id="${ID}"][aria-current="true"] [data-active-row-marker]`)).not.toBeNull());
    const drawer = element('[role="dialog"]');
    expect(within(document.body).getByRole('columnheader', { name: '차수' })).toBeTruthy();
    expect(drawer.textContent).toContain('· 3차');
    expect(drawer.querySelector('section[aria-label="시도 이력"]')).not.toBeNull();
    expect(drawer.querySelector('[role="table"]')).toBeNull();
    expect(button('차수 결과 열기', drawer)).toBeTruthy();
  });
  it.each(['gate', 'close', 'register'])('consumes a %s retry rejection after a session change', async kind => {
    const t = mount(); await ready();
    if (kind === 'gate') {
      click(button('Gate 결정'));
      click(element('[role="radio"][value="approved"]'));
      change('input[id^="gate-reason"]', '검토 완료');
      click(button('Gate 결정 기록'));
      click(button('기록', element('[role="alertdialog"]')));
    } else {
      activateRoundTab('설정·이력');
      const title = kind === 'close' ? '차수 종료' : '요청 등록';
      click(button(title));
      await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
      click(button(title, element('[role="dialog"]')));
    }
    await waitFor(() => expect(t.sent).toHaveLength(1));
    await act(async () => { t.sent[0]!.resolve({ outcome: 'unknown', data: null, fieldErrors: [], version: null, replayed: false, correlationId: 'retry-test' }); await settleQueries(); });
    await waitFor(() => expect(button('같은 요청 다시 확인')).not.toHaveAttribute('aria-disabled'));
    click(button('같은 요청 다시 확인'));
    await waitFor(() => expect(t.sent).toHaveLength(2));
    expect(t.sent[1]!.request).toBe(t.sent[0]!.request);
    t.switchSession();
    await act(async () => { t.sent[1]!.resolve({ outcome: 'ok', data: null, fieldErrors: [], version: '8', replayed: true, correlationId: 'retry-test' }); await settleQueries(); });
    expect(text('Gate 결정을 기록했습니다.')).toBe(false);
    // Vitest also fails this test on any unhandled AbortError from the actual retry callback.
  });
});

describe('Round «원본/시퀀스» tab (#1475)', () => {
  const FILE = { fileRef: 's3://synthetic/a.log', order: 2, sha256: 'a'.repeat(64) };
  const original = { sampleSet: round.sampleSet, first: rules[0]! };
  const tabs = () => document.querySelector('[role="tablist"][aria-label="차수 상세 보기"]');
  const tab = (name: string) => { const found = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(n => n.textContent?.startsWith(name)); if (!found) throw new Error('Missing tab ' + name + ' among ' + [...document.querySelectorAll('[role="tab"]')].map(n => JSON.stringify(n.textContent)).join()); return found; };
  // Radix Tabs activates on mouse down, not on click.
  const activate = (node: HTMLElement) => act(() => { node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
  function wire(sha = FILE.sha256) {
    round.sampleSet = { sourceOwner: 'team', files: [FILE] };
    rules[0] = { ...original.first, evidence: [{ fileRef: FILE.fileRef, line: 7, fileSha256: sha, hasExcerpt: false }] };
    setRoundSourceView(({ roundId, sampleSet }) => <div data-testid="fake-source">{roundId}|{sampleSet.files.map(f => `${f.order}:${f.fileRef}`).join(',')}</div>);
  }
  afterEach(() => { setRoundSourceView(null); round.sampleSet = original.sampleSet; rules[0] = original.first; });

  it('keeps the result workbench and explains unavailable Source when the app injects nothing', async () => {
    mount(); await ready();
    expect(tabs()).not.toBeNull();
    activate(tab('원본'));
    expect(text('원본 보기를 사용할 수 없습니다.')).toBe(true);
    expect(document.querySelector('[data-testid="result-first-workbench"]')).not.toBeNull();
  });
  it('shows the verification tab first, then mounts the injected body with this Round only after the tab opens', async () => {
    wire(); mount(); await ready();
    expect(tabs()).not.toBeNull();
    expect(document.querySelector('[data-testid="fake-source"]')).toBeNull();
    activate(tab('원본'));
    await waitFor(() => expect(document.querySelector('[data-testid="fake-source"]')?.textContent).toBe(`${ID}|2:${FILE.fileRef}`));
    expect(query().get('view')).toBe('source');
    expect(element('section[aria-label="규칙 결과"]').closest('[hidden]')).not.toBeNull();
    expect(document.querySelector('[data-testid="round-source-slot"]')?.textContent).toContain('읽기 전용');
    activate(tab('결과·결함'));
    await ready();
    expect(query().has('view')).toBe(false);
  });
  it('keeps a Gate draft while the Source tab is open and brings it back', async () => {
    wire(); mount(); await ready();
    click(button('Gate 결정'));
    change('input[id^="gate-reason"]', '근거 확인 중');
    activate(tab('원본'));
    await waitFor(() => expect(document.querySelector('[data-testid="fake-source"]')).not.toBeNull());
    expect(document.querySelector('input[id^="gate-reason"]')).toBeNull();
    activate(tab('결과·결함'));
    await waitFor(() => expect(document.querySelector('[data-testid="fake-source"]')).toBeNull());
    expect((element('input[id^="gate-reason"]') as HTMLInputElement).value).toBe('근거 확인 중');
    expect(element('input[id^="gate-reason"]').closest('[hidden]')).toBeNull();
  });
  it('「원본에서 보기」 on a rule result opens the tab on that line in one host write', async () => {
    wire(); const t = mount('&result=all'); await ready();
    click(button(/^R-001/));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull()); t.history.mockClear();
    const link = button('원본에서 보기', element('[role="dialog"]'));
    expect(link.getAttribute('aria-label')).toMatch(/^R-\d{3} s3:\/\/synthetic\/a\.log:7 원본에서 보기$/);
    click(link);
    await waitFor(() => expect(document.querySelector('[data-testid="fake-source"]')).not.toBeNull());
    expect(query().get('view')).toBe('source');
    expect(query().get('sourceFocus')).toBe('2:7');
    expect(query().get('sourceDrawer')).toBe('record');
    expect(t.history).toHaveBeenCalledTimes(1);
  });
  it('keeps 원본 확인 불가 with a hash warning when the evidence hash differs from the pinned sample', async () => {
    wire('b'.repeat(64)); mount('&result=all'); await ready();
    click(button(/^R-001/));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    expect(() => button('원본에서 보기', element('[role="dialog"]'))).toThrow();
    expect(text('원본 해시 불일치', element('[role="dialog"]'))).toBe(true);
    expect(text('원본 확인 불가', element('[role="dialog"]'))).toBe(true);
  });
  it('refuses a wrong view value with the invalid-value panel, and recovery clears only that key', async () => {
    wire(); mount('&view=bogus&request=' + ID);
    await waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('보기 값 “bogus”: 이 화면에서 쓸 수 없는 값입니다'));
    expect(document.querySelector('[data-testid="fake-source"]')).toBeNull();
    expect(tabs()).toBeNull();
    click(button('초기화'));
    await ready();
    expect(query().has('view')).toBe(false);
    expect(query().get('request')).toBe(ID);
    expect(tabs()).not.toBeNull();
  });
  it('accepts any positive safe-integer source line in the address, as the body does', async () => {
    wire(); mount('&view=source&sourceFocus=1:10000000000');
    await waitFor(() => expect(document.querySelector('[data-testid="fake-source"]')).not.toBeNull());
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});

describe('result-first selection (#1809)', () => {
  it('pins the request, completed attempt and rule UUID in a single URL write and restores focus on close', async () => {
    const t = mount('&result=all'); await ready(); t.history.mockClear();
    const opener = element('button[aria-label="R-002 · 기대 상세 열기"]');
    click(opener);
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-002\s*규칙 상세/));
    expect(element('button[aria-label="R-002 · 기대 상세 열기"]')).toBe(opener);
    expect(query().get('request')).toBe(ID);
    expect(query().get('attempt')).toBe(ID);
    expect(query().get('rule')).toBe(rules[1]?.id);
    expect(t.history).toHaveBeenCalledTimes(1);
    expect(window.location.search).not.toMatch(/fileRef|s3|excerpt|signed/i);
    click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(query().has('rule')).toBe(false);
    // An explicit returnFocusRef restores focus one task after the closing commit.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(document.activeElement).toBe(opener);
  });
  it('restores the completed attempt and rule selection on page two from a refreshed URL', async () => {
    mount(`&result=all&request=${ID}&attempt=${ID}&rulesPage=2&rule=${rules[25]?.id}`);
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-026\s*규칙 상세/));
    expect(text('26건 · 2페이지', rulesRegion())).toBe(true);
    expect(element(`[data-row-id="${rules[25]?.id}"]`).getAttribute('aria-current')).toBe('true');
  });
  it('restores the previous selected rule when the browser goes back', async () => {
    mount('&result=all'); await ready();
    click(element('button[aria-label="R-001 · 기대 상세 열기"]'));
    await waitFor(() => expect(query().get('rule')).toBe(rules[0]?.id));
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    await waitFor(() => expect(query().get('rule')).toBe(rules[1]?.id));
    await act(async () => { window.history.back(); await new Promise(resolve => setTimeout(resolve, 20)); });
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-001\s*규칙 상세/));
    expect(query().get('rule')).toBe(rules[0]?.id);
  });
  it.each(['rule', 'issue'])('rejects an unstable %s selection before reading Round data', async key => {
    const t = mount(`&${key}=s3%3A%2F%2Fsynthetic%2Ffile.log`);
    await waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain(key));
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.roundDetail')).toBe(false);
  });
  it('opens the request’s completed attempt directly in Round results', async () => {
    mount(`&request=${ID}`, 1, 'requests');
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('차수 결과 열기'));
    click(button('차수 결과 열기', element('[role="dialog"]')));
    await waitFor(() => expect(window.location.pathname).toBe(`/logDev/log-model-project/${ID}`));
    expect(query().get('round')).toBe(ID);
    expect(query().get('request')).toBe(ID);
    expect(query().get('attempt')).toBe(ID);
  });
});


describe('review-final regressions (#1809)', () => {
  it.each(['unknown', 'error'] as const)('retries the same Gate request after %s, tab and slot replacement', async outcome => {
    const t = mount('&result=all'); await ready();
    click(button('Gate 결정'));
    click(element('[role="radio"][value="approved"]'));
    change('input[id^="gate-reason"]', '합성 검토 완료');
    click(button('Gate 결정 기록'));
    click(button('기록', element('[role="alertdialog"]')));
    await waitFor(() => expect(t.sent).toHaveLength(1));
    await act(async () => { t.sent[0]!.resolve({ outcome, data: null, fieldErrors: [], version: null, replayed: false, correlationId: 'gate-retained' }); await settleQueries(); });
    activateRoundTab('설정·이력');
    expect(document.querySelector('input[id^="gate-reason"]')).toBeNull();
    activateRoundTab('결과·결함');
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-002\s*규칙 상세/));
    click(button('Gate 결정'));
    click(button('같은 요청 다시 확인'));
    await waitFor(() => expect(t.sent).toHaveLength(2));
    expect(t.sent[1]!.request).toBe(t.sent[0]!.request);
    await act(async () => { t.sent[1]!.resolve({ outcome: 'ok', data: null, fieldErrors: [], version: '8', replayed: true, correlationId: 'gate-retained' }); await settleQueries(); });
    await waitFor(() => expect(text('Gate 결정을 기록했습니다.')).toBe(true));
    expect((element('input[id^="gate-reason"]') as HTMLInputElement).disabled).toBe(false);
  });
  it('receives an in-flight Gate result while its panel is replaced', async () => {
    const t = mount('&result=all'); await ready();
    click(button('Gate 결정'));
    click(element('[role="radio"][value="approved"]'));
    change('input[id^="gate-reason"]', '합성 검토 완료');
    click(button('Gate 결정 기록'));
    click(button('기록', element('[role="alertdialog"]')));
    await waitFor(() => expect(t.sent).toHaveLength(1));
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    await waitFor(() => expect(document.querySelector('input[id^="gate-reason"]')).toBeNull());
    await act(async () => { t.sent[0]!.resolve({ outcome: 'ok', data: null, fieldErrors: [], version: '8', replayed: false, correlationId: 'gate-inflight' }); await settleQueries(); });
    click(button('Gate 결정'));
    await waitFor(() => expect(text('Gate 결정을 기록했습니다.')).toBe(true));
  });
  it('keeps selected rule detail across next page, reload and Back independently from table membership', async () => {
    mount('&result=all'); await ready();
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-002\s*규칙 상세/));
    click(button('다음', rulesRegion()));
    await waitFor(() => expect(text('R-026')).toBe(true));
    expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-002\s*규칙 상세/);
    const saved = window.location.search.slice('?v=1'.length);
    act(() => root.unmount()); root = createRoot(container);
    mount(saved);
    await waitFor(() => expect(text('R-026')).toBe(true));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-002\s*규칙 상세/));
    click(button('이전', rulesRegion())); await ready();
    await act(async () => { window.history.back(); await new Promise(resolve => setTimeout(resolve, 20)); });
    await waitFor(() => expect(query().get('rulesPage')).toBe('2'));
    expect(document.querySelector('[role="dialog"]')?.textContent).toMatch(/R-002\s*규칙 상세/);
  });
  it('reports a truly missing rule UUID only after searching the independent unfiltered pages', async () => {
    const t = mount(`&request=${ID}&attempt=${ID}&rule=${B}`); await ready();
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('선택한 규칙 결과를 찾을 수 없습니다.'));
    expect(query().get('rule')).toBe(B);
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.ruleResults' && q.params.page === 1 && !q.params.results && !q.params.required && !q.params.opinionGrade)).toBe(true);
  });
  it('shows the workspace for a zero-request Round with one projection read', async () => {
    const t = mount('', 0, 'project');
    await waitFor(() => expect(button('자동 검증 시작')).toBeTruthy());
    expect(document.body.textContent).toContain('올린 자료가 없습니다.');
    expect(roundSelector()).toHaveTextContent('3차 열림');
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(1);
  });
  it('keeps the exact issue opener connected and returns focus after close', async () => {
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [issueRow(B, '합성 결함')] }) : q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 결함', '합성 결함 설명')) : q.endpoint.startsWith('logLifecycle.validationIssue') ? ok({ rows: [] }) : undefined;
      mount(); await ready();
      await waitFor(() => expect(text('합성 결함')).toBe(true));
      const region = element('[role="region"][aria-label="사람 등록 항목"]');
      const opener = button('합성 결함', region);
      click(opener);
      await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('합성 결함 설명'));
      expect(button('합성 결함', region)).toBe(opener);
      expect(opener.isConnected).toBe(true);
      click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(document.activeElement).toBe(opener);
    } finally { extraRead = null; }
  });
  it('retains the server decisive attempt after registering a new queued request and lists its failing rules', async () => {
    let queued = false;
    const session = testSession(['platform:view', PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE], { user: { id: ID } });
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async q => {
        const params = q.params as Record<string, unknown>;
        if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
        if (q.endpoint === 'logLifecycle.roundDetail') return ok({ ...round, gateAvailability: { ...round.gateAvailability, basis: { version: 1, decisiveAttemptId: ID, decisiveVerdict: 'fail', attempts: [{ attemptId: ID, requestId: ID }] } } });
        if (q.endpoint === 'logLifecycle.requests') return ok({ rows: queued ? [{ ...request(B), state: 'queued', attempts: [], attemptCount: 0 }, request(ID)] : [request(ID)], total: queued ? 2 : 1 });
        if (q.endpoint === 'logLifecycle.requestDetail') return ok(params.requestId === B ? { ...request(B), state: 'queued', attempts: [], attemptCount: 0 } : request(ID));
        if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: rules.filter(r => r.result === 'FAIL'), total: 13 });
        if (q.endpoint === 'logLifecycle.queueStatus') return ok({ runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 22, toHour: 6 }, weekendAllDay: true }, immediateLimit: 5, withinWindow: true, serverAt: AT });
        return ok(null);
      },
      menuAction: async () => { queued = true; return { outcome: 'ok', data: { requestId: B }, version: '1', fieldErrors: [], replayed: false, correlationId: 'queued-host' }; },
    });
    window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${ID}?v=1`);
    act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><LifecyclePage params={{ projectId: ID, roundId: ID }} /><DetailHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
    await ready();
    expect(element('section[aria-label="규칙 결과"] [data-table-status-line]').textContent).toContain('전체 규칙 26건');
    activateRoundTab('설정·이력'); click(button('요청 등록'));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    click(button('요청 등록', element('[role="dialog"]')));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    activateRoundTab('결과·결함');
    await waitFor(() => expect(element('[aria-label="최신 실행 상태"]').textContent).toContain('요청 대기'));
    expect(element('section[aria-label="규칙 결과"] [data-table-status-line]').textContent).toContain('전체 규칙 26건');
    expect(text('R-002')).toBe(true);
    click(button('Gate 결정'));
    await waitFor(() => expect(element('[aria-label="3차 서버 결정 근거"]').textContent).toContain('R-002'));
    expect(element('[aria-label="3차 서버 결정 근거"]').textContent).toContain('실패 13');
    expect(element('[aria-label="3차 서버 결정 근거"]').textContent).not.toContain('Gate 기준 시도 없음');
  });
});

describe('human validation records with the real Kernel host (#1808 N3)', () => {
  const response = (outcome: string, data: unknown, id: string): ActionResponse<unknown> => ({ outcome, data, version: null, fieldErrors: [], replayed: false, correlationId: id }) as ActionResponse<unknown>;
  function mountIssues(readIssues?: () => Promise<ApiResponse<never>>) {
    const server = { issues: [] as ReturnType<typeof issueDetail>[], comments: [] as IssueActivityEntry[], actions: [] as MenuAction[], queries: [] as MenuQuery<Record<string, unknown>>[] };
    const listeners = new Set<() => void>();
    let actor = ID;
    let session = testSession(['platform:view', ISSUE_CONTRIBUTE], { user: { id: actor } });
    const adapter = testAdapter({
      session: () => session, subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
      menuQuery: async q => {
        server.queries.push(q as MenuQuery<Record<string, unknown>>);
        const p = q.params as Record<string, unknown>;
        if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
        if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
        if (q.endpoint === 'logLifecycle.requests') return ok({ rows: [], total: 0 });
        if (q.endpoint === 'logLifecycle.validationIssues') return readIssues?.() ?? ok({ rows: server.issues.map(i => issueRow(i.id, i.title)) });
        if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok(server.issues.find(i => i.id === String(p.issueId).toLowerCase()) ?? null);
        // One entry per page exercises the cursor in a short activity feed.
        if (q.endpoint === 'logLifecycle.validationIssueActivity') return ok(p.cursor === 'page-2'
          ? { rows: server.comments.slice(0, -1) }
          : { rows: server.comments.slice(-1), ...(server.comments.length > 1 ? { olderCursor: 'page-2' } : {}) });
        if (q.endpoint === 'logLifecycle.roundDiscussion') return ok({ rows: [] });
        return ok(null);
      },
      menuAction: async req => {
        server.actions.push(req);
        const input = req.input as Record<string, unknown>;
        if (req.action === 'logLifecycle.validationIssueRegister') { server.issues.push(issueDetail(B, String(input.title), String(input.body))); return response('ok', { id: B }, 'register'); }
        const doc = input.bodyRichContent as TipTapDoc;
        const comment = activityComment(`cccccccc-cccc-4ccc-8ccc-${String(server.comments.length).padStart(12, '0')}`, richContentPlainText(doc), actor, doc);
        server.comments.push(comment);
        return response('ok', { id: comment.id, issueId: input.issueId }, 'comment');
      },
    });
    window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${ID}?v=1`);
    act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><LifecyclePage params={{ projectId: ID, roundId: ID }} /><DetailHost /><ToastProbe /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
    return { server, switchActor: (next: string) => act(() => { actor = next; session = testSession(['platform:view', ISSUE_CONTRIBUTE], { user: { id: next } }); listeners.forEach(l => l()); }) };
  }
  const dialog = () => element('[role="dialog"]');
  const commentBox = () => element(editorSelector);
  const waitForEditableComment = (draft?: string) => waitForDom(() => {
    const drawer = within(document.body).getByRole('dialog');
    const editor = within(drawer).getByRole('textbox', { name: '댓글 작성' });
    expect(editor).toHaveAttribute('contenteditable', 'true');
    if (draft !== undefined) expect(editor.textContent).toBe(draft);
  });

  it('puts issue registration and settings in the compact title row before the description and table', async () => {
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [issueRow(B, '합성 항목')] }) : undefined;
      mount('', 0, 'round', [ISSUE_CONTRIBUTE]);
      await waitFor(() => expect(text('합성 항목')).toBe(true));
      const card = element('section[aria-label="사람 등록 항목"]');
      const toolbar = element('[data-table-toolbar]', card);
      expect(toolbar.firstElementChild?.querySelector('h2')?.textContent).toBe('사람 등록 항목');
      const actions = toolbar.lastElementChild!;
      const summary = element('[data-table-status-line]', actions);
      const register = button('항목 등록', card);
      const settings = element('button[aria-label="표 설정"]', actions);
      expect(actions.contains(register)).toBe(true);
      expect(summary.textContent).toContain('사람 등록 항목 집계 불가 · 최근 활동순');
      expect(summary.compareDocumentPosition(register)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(register.compareDocumentPosition(settings)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect([register.tabIndex, settings.tabIndex]).toEqual([0, 0]);
      const description = toolbar.nextElementSibling!;
      expect(description.textContent).toBe('사람이 등록한 관찰·검토 항목입니다. 규칙 결과·판정·Gate와 별개입니다.');
      const header = element('[role="columnheader"]', card);
      expect(description.compareDocumentPosition(header)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    } finally { extraRead = null; }
  });

  it('opens the existing issue registration form from a populated issue table', async () => {
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [issueRow(B, '합성 항목')] }) : undefined;
      mount('', 0, 'round', [ISSUE_CONTRIBUTE]);
      await waitFor(() => expect(text('합성 항목')).toBe(true));
      const issues = element('[role="region"][aria-label="사람 등록 항목"]');
      click(button('항목 등록', issues));
      await waitFor(() => expect(document.querySelector('#issue-title')).not.toBeNull());
      expect(dialog().querySelector('#issue-body')).not.toBeNull();
      expect(button('항목 등록', dialog()).type).toBe('submit');
    } finally { extraRead = null; }
  });

  it('returns focus to the current registration button when the issue list fills while the drawer is open', async () => {
    let resolve!: (answer: ApiResponse<never>) => void;
    const pending = new Promise<ApiResponse<never>>(done => { resolve = done; });
    mountIssues(() => pending);
    const issues = () => element('[role="region"][aria-label="사람 등록 항목"]');
    await waitFor(() => expect(text('불러오는 중…', issues())).toBe(true));
    const loadingButton = button('항목 등록', issues());
    act(() => loadingButton.focus());
    click(loadingButton);
    await waitFor(() => expect(dialog().querySelector('#issue-title')).not.toBeNull());
    const close = button('닫기', dialog());
    act(() => close.focus());

    await act(async () => resolve(ok({ rows: [issueRow(B, '합성 항목')] })));
    await waitFor(() => expect(text('합성 항목', issues())).toBe(true));
    expect(loadingButton.isConnected).toBe(false);
    expect(document.activeElement).toBe(close);
    click(close);

    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    // DetailDrawer restores an explicit target in the task after its closing commit.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const register = button('항목 등록', issues());
    expect(document.activeElement === register).toBe(true);
  });

  it('registers without a rule, comments as another person, keeps the draft across tabs and pages newest activity', async () => {
    const t = mountIssues();
    await waitFor(() => expect(text('사람 등록 항목 없음')).toBe(true));
    click(button('항목 등록'));
    await waitFor(() => expect(document.querySelector('#issue-title')).not.toBeNull());
    change('#issue-title', '규칙 밖 관찰');
    change('#issue-body', '합성 자유 설명');
    click(button('항목 등록', dialog()));
    await waitFor(() => expect(dialog().textContent).toContain('합성 자유 설명'));
    expect(query().get('issue')).toBe(B);
    expect(t.server.actions[0]).toMatchObject({ action: 'logLifecycle.validationIssueRegister', input: { projectId: ID, firstRoundId: ID, title: '규칙 밖 관찰', body: '합성 자유 설명' } });
    expect(Object.keys(t.server.actions[0]!.input as object)).not.toContain('ruleResultId');
    // Another person with the contribute grant: the session change remounts and the drawer is restored from `issue`.
    t.switchActor(B);
    await waitForEditableComment();
    await waitFor(() => expect(dialog().textContent).toContain('이름 확인 불가'));
    expect(dialog().textContent).not.toContain('aaaaaaaa');
    pasteComment('다른 사람 첫 댓글');
    click(button('댓글 남기기', dialog()));
    const activityHas = (body: string) => text(body, element('[data-detail-region="activity"] ol', dialog()));
    await waitForDom(() => expect(activityHas('다른 사람 첫 댓글')).toBe(true));
    await waitForEditableComment('');
    pasteComment('탭 전환 초안');
    activateRoundTab('차수 토론');
    await waitFor(() => expect(document.querySelector(editorSelector)).toBeNull());
    activateRoundTab('결과·결함');
    await waitForEditableComment('탭 전환 초안');
    click(button('댓글 남기기', dialog()));
    await waitFor(() => expect(text('이전 활동')).toBe(true));
    expect(text('다른 사람 첫 댓글')).toBe(false);
    click(button('이전 활동', dialog()));
    await waitForDom(() => expect(activityHas('다른 사람 첫 댓글')).toBe(true));
    expect(activityHas('탭 전환 초안')).toBe(true);
    expect(text('다른 사람 첫 댓글')).toBe(true);
    expect(t.server.queries.some(q => q.endpoint === 'logLifecycle.validationIssueActivity' && q.params.cursor === 'page-2' && q.params.issueId === B)).toBe(true);
    const comments = t.server.actions.filter(a => a.action === 'logLifecycle.validationIssueComment');
    expect(comments.map(a => a.input)).toEqual([{ issueId: B, bodyRichContent: plainDoc('다른 사람 첫 댓글') }, { issueId: B, bodyRichContent: plainDoc('탭 전환 초안') }]);
    expect(new Set(t.server.actions.map(a => a.idempotencyKey)).size).toBe(3);
  });
  it.each([['denied', () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied' }) as unknown as ApiResponse<never>, '이 Scope에 접근 권한이 없습니다'], ['hidden', () => ok(null), '찾을 수 없거나 읽을 수 없습니다']] as const)('shows no cached issue body after access is %s on a session change', async (_, revokedAnswer, feedback) => {
    let revoked = false;
    try {
      extraRead = q => q.endpoint.startsWith('logLifecycle.validationIssue') && revoked ? revokedAnswer() : q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [issueRow(B, '합성 항목')] }) : q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 항목', '합성 보호 본문')) : q.endpoint.startsWith('logLifecycle.validationIssue') ? ok({ rows: [] }) : undefined;
      const t = mount(`&issue=${B}`); await ready();
      await waitFor(() => expect(text('합성 보호 본문')).toBe(true));
      revoked = true;
      t.switchSession();
      await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain(feedback));
      expect(document.body.textContent).not.toContain('합성 보호 본문');
    } finally { extraRead = null; }
  });
  const denied = () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied' }) as unknown as ApiResponse<never>;
  const network = (online: boolean) => act(() => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });
  it('never re-shows a closed issue body or thread in the same session after revocation, also on an offline reopen', async () => {
    let revoked = false;
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [issueRow(B, '합성 항목')] })
        : revoked && q.endpoint.startsWith('logLifecycle.validationIssue') ? denied()
        : q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 항목', '합성 보호 본문'))
        : q.endpoint === 'logLifecycle.validationIssueActivity' ? ok({ rows: [activityComment(ID, '합성 보호 댓글', B)] })
        : q.endpoint.startsWith('logLifecycle.validationIssue') ? ok({ rows: [] }) : undefined;
      const t = mount(); await ready();
      const reads = () => t.queries.filter(q => q.endpoint === 'logLifecycle.validationIssueDetail').length;
      const region = () => element('[role="region"][aria-label="사람 등록 항목"]');
      await waitFor(() => expect(text('합성 항목', region())).toBe(true));
      click(button('합성 항목', region()));
      await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('합성 보호 댓글'));
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('합성 보호 본문');
      click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
      // Same user and revision (no Kernel generation change): only the per-mount read keeps the old answer away.
      revoked = true;
      network(false);
      const before = reads();
      click(button('합성 항목', region()));
      await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
      await act(async () => { await settleQueries(); });
      expect(document.body.textContent).not.toContain('합성 보호 본문');
      expect(document.body.textContent).not.toContain('합성 보호 댓글');
      expect(reads()).toBe(before);
      network(true);
      await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
      expect(reads()).toBe(before + 1);
      expect(document.body.textContent).not.toContain('합성 보호 본문');
      expect(document.body.textContent).not.toContain('합성 보호 댓글');
    } finally { network(true); extraRead = null; }
  });
  it.each([false, true])('guards a readable item from a different project (source adapter %s)', async withSource => {
    if (withSource) setRoundSourceView(() => null);
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssueDetail'
        ? ok({ ...issueDetail(B, '다른 개발 건 제목', '다른 개발 건 본문'), projectId: B }) : undefined;
      const t = mount(`&issue=${B}`, 1, 'round', [ISSUE_CONTRIBUTE]);
      await ready();
      await waitFor(() => expect(dialog().textContent).toContain('이 개발 건에 속한 사람 등록 항목이 아닙니다.'));
      expect(dialog().textContent).not.toMatch(/다른 개발 건 제목|다른 개발 건 본문/);
      expect(document.querySelector(editorSelector)).toBeNull();
      expect(t.queries.some(q => q.endpoint === 'logLifecycle.validationIssueActivity')).toBe(false);
    } finally { extraRead = null; setRoundSourceView(null); }
  });

  it('preserves a rich draft after a definite field rejection and permits editing', async () => {
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 항목', '합성 설명'))
        : q.endpoint === 'logLifecycle.validationIssueActivity' ? ok({ rows: [] }) : undefined;
      const t = mount(`&issue=${B}`, 1, 'round', [ISSUE_CONTRIBUTE]);
      await waitForEditableComment();
      pasteComment('합성 서식', '<p><strong>합성 서식</strong></p>');
      click(button('댓글 남기기', dialog()));
      await waitFor(() => expect(t.sent).toHaveLength(1));
      await act(async () => t.sent[0]!.resolve({
        ...response('invalid', null, 'field-rejection'), fieldErrors: [{ path: ['bodyRichContent'], code: 'too_long' }],
      }));
      await waitFor(() => expect(dialog().textContent).toContain('댓글이 글자 수 제한을 넘었습니다.'));
      expect(commentBox().querySelector('strong')?.textContent).toBe('합성 서식');
      // The editor applies `editable` in a passive effect, after the commit that painted the rejection.
      await waitForEditableComment();
      expect(t.sent[0]!.request.input).toMatchObject({ issueId: B, bodyRichContent: {
        content: [{ content: [{ text: '합성 서식', marks: [{ type: 'bold' }] }] }],
      } });
    } finally { extraRead = null; }
  });

  it('resolves recurrence and only opens matching source evidence in the host Round', async () => {
    const hash = 'a'.repeat(64), fileRef = 'synthetic.log';
    const original = round.sampleSet;
    const occurrence = (id: string, roundId: string, line: number, fileSha256 = hash) => ({
      id, roundId, attemptId: null, ruleResultId: null, linkerActorId: ID, createdAt: AT,
      evidence: [{ fileRef, line, fileSha256 }],
    });
    const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    round.sampleSet = { ...original, files: [{ fileRef, sha256: hash, order: 1 }] };
    setRoundSourceView(() => <div>합성 원본 화면</div>);
    try {
      const t = mount(`&issue=${B}`, 1, 'round', q => {
        if (q.endpoint === 'logLifecycle.rounds') return ok({ rows: [round, { ...round, id: B, seq: 4 }] });
        if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok({
          ...issueDetail(B, '합성 항목', '합성 설명'),
          occurrences: q.params.cursor ? { rows: [occurrence('extra', C, 13)] } : {
            rows: [occurrence('matching', ID, 10), occurrence('hash', ID, 11, 'b'.repeat(64)), occurrence('other', B, 12)],
            nextCursor: 'next',
          },
        });
        if (q.endpoint === 'logLifecycle.validationIssueActivity') return ok({ rows: [] });
        return undefined;
      });
      await ready();
      await waitFor(() => expect(text('R-3 · 최초 관찰', dialog())).toBe(true));
      expect(dialog().textContent).toContain('해시 불일치');
      expect(dialog().textContent).toContain('다른 차수의 근거');
      expect(dialog().textContent).not.toContain('차수에서 재발');
      expect([...dialog().querySelectorAll('button')].filter(node => node.textContent === '원본에서 보기')).toHaveLength(1);
      // An action is a one-line bordered button, never a bare text link (lead.md §Screen check 6).
      const openSource = button('원본에서 보기', dialog());
      expect(openSource.classList.contains('border')).toBe(true);
      expect(openSource.classList.contains('underline-offset-4')).toBe(false);
      click(button('발생 더 보기', dialog()));
      await waitFor(() => expect(dialog().textContent).toContain('2개 차수에서 재발'));
      expect(dialog().textContent).toContain('차수 확인 불가');
      click(button('원본에서 보기', dialog()));
      await waitFor(() => expect(text('합성 원본 화면')).toBe(true));
      expect(t.queries.some(q => q.endpoint === 'logLifecycle.validationIssueDetail' && q.params.cursor === 'next')).toBe(true);
      expect(t.queries.some(q => q.endpoint === 'logLifecycle.excerpt')).toBe(false);
    } finally { round.sampleSet = original; setRoundSourceView(null); }
  });

  it('renders equal-time events in server order across pages and localizes the English drawer', async () => {
    browserPreferences.setItem('platform:lang', 'en');
    const at = '2026-01-02T00:00:00.123456Z';
    const correction: IssueActivityEntry = { kind: 'correction', id: B, actorId: ID, at, field: 'body', body: 'Corrected observation', correctsEventId: null };
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssueDetail'
        ? ok({ ...issueDetail(B, 'Synthetic observation', 'Synthetic description'), createdAt: at, state: 'investigating' })
        : q.endpoint === 'logLifecycle.validationIssueActivity'
          ? q.params.cursor ? ok({ rows: [{ ...activityComment(B, 'Earlier comment'), at }] }) : ok({ rows: [correction], olderCursor: 'older' })
          : undefined;
      mount(`&issue=${B}`, 1, 'round', [ISSUE_CONTRIBUTE]);
      await waitFor(() => expect(dialog().textContent).toContain('Corrected observation'));
      expect(dialog().textContent).toContain('VI-12');
      expect(dialog().textContent).toContain('Investigating');
      expect(dialog().textContent).toContain('R-3 · First observed');
      expect(dialog().querySelector('a[href*="log-model-round"]')).not.toBeNull();
      expect(dialog().textContent).not.toContain('Item registered');
      click(button('Older activity', dialog()));
      await waitFor(() => expect(dialog().textContent).toContain('Earlier comment'));
      const stream = dialog().querySelector('[data-detail-region="activity"]');
      expect(stream).not.toBeNull();
      const content = [...stream!.querySelectorAll('ol > li')].map(row => row.textContent);
      expect(content).toHaveLength(3);
      expect(content[0]).toContain('Item registered');
      expect(content[1]).toContain('Earlier comment');
      expect(content[2]).toContain('Corrected observation');
      expect([...stream!.querySelectorAll('time')]).toHaveLength(3);
      expect(stream!.textContent).toContain('Write a comment');
    } finally { extraRead = null; }
  });

  it('retains readable activity on timeout, restarts on an invalid cursor, and discards an old filter result', async () => {
    const failure = (outcome: 'timeout' | 'error', message: string) => ({ ...ok(null), outcome, message }) as ApiResponse<never>;
    let firstReads = 0;
    let olderReads = 0;
    let resolveLate: (value: ApiResponse<never>) => void = () => { throw Error('Older query did not start'); };
    try {
      extraRead = q => {
        if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok(issueDetail(B, '합성 항목', '합성 설명'));
        if (q.endpoint !== 'logLifecycle.validationIssueActivity') return undefined;
        if (q.params.categories) return ok({ rows: [activityComment(B, '댓글 필터 결과')] });
        if (!q.params.cursor) return ok({ rows: [activityComment(ID, `최신 페이지 ${++firstReads}`)], olderCursor: 'older' });
        olderReads++;
        if (olderReads === 1) return failure('timeout', 'client_timeout');
        if (olderReads === 2) return failure('error', 'cursor_invalid');
        return new Promise(resolve => { resolveLate = resolve; });
      };
      mount(`&issue=${B}`); await ready();
      await waitFor(() => expect(text('최신 페이지 1')).toBe(true));
      click(button('이전 활동', dialog()));
      await waitFor(() => expect(text('이전 활동을 읽지 못했습니다.')).toBe(true));
      expect(text('최신 페이지 1')).toBe(true);
      click(button('이전 활동', dialog()));
      await waitFor(() => expect(text('최신 페이지 2')).toBe(true));
      expect(text('최신 페이지 1')).toBe(false);
      click(button('이전 활동', dialog()));
      await waitFor(() => expect(olderReads).toBe(3));
      const filter = [...dialog().querySelectorAll<HTMLElement>('[role="radio"]')].find(radio => radio.textContent === '댓글');
      expect(filter).toBeDefined();
      click(filter!);
      await waitFor(() => expect(text('댓글 필터 결과')).toBe(true));
      await act(async () => { resolveLate(ok({ rows: [activityComment(ID, '오래된 필터 결과')] })); await settleQueries(); });
      expect(text('오래된 필터 결과')).toBe(false);
      expect(text('댓글 필터 결과')).toBe(true);
    } finally { extraRead = null; }
  });

  it.each([
    ['forbidden', denied, '이 Scope에 접근 권한이 없습니다'],
    ['hidden', () => ok(null), '이 항목의 활동을 찾을 수 없거나 읽을 수 없습니다.'],
    ['readable empty', () => ok({ rows: [] }), '표시할 활동이 없습니다.'],
  ] as const)('distinguishes %s activity and drops older private activity upon a session switch', async (_, answer, message) => {
    let changed = false;
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 항목', '합성 설명'))
        : q.endpoint === 'logLifecycle.validationIssueActivity' ? changed ? answer()
          : q.params.cursor ? ok({ rows: [activityComment(B, '비공개 이전 댓글')] })
          : ok({ rows: [activityComment(ID, '비공개 최근 댓글')], olderCursor: 'older' }) : undefined;
      const t = mount(`&issue=${B}`, 1, 'round', [ISSUE_CONTRIBUTE]); await ready();
      await waitFor(() => expect(text('비공개 최근 댓글')).toBe(true));
      click(button('이전 활동', dialog()));
      await waitFor(() => expect(text('비공개 이전 댓글')).toBe(true));
      changed = true; t.switchSession();
      await waitFor(() => expect(text('합성 설명')).toBe(true));
      if (message === '표시할 활동이 없습니다.') {
        const comments = [...dialog().querySelectorAll<HTMLElement>('[role="radio"]')].find(radio => radio.textContent === '댓글');
        expect(comments).toBeDefined();
        click(comments!);
      }
      await waitFor(() => expect(dialog().textContent).toContain(message));
      expect(dialog().textContent).not.toMatch(/비공개 이전 댓글|비공개 최근 댓글/);
      expect(document.querySelector(editorSelector) !== null).toBe(message === '표시할 활동이 없습니다.');
    } finally { extraRead = null; }
  });

  it('pages again from a fresh first page after a comment, under the server cutoff (51 comments, then a 52nd)', async () => {
    const comments = Array.from({ length: 51 }, (_, i) => activityComment(`cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`, `합성 댓글 ${i + 1}`));
    try {
      extraRead = q => {
        const p = q.params as Record<string, unknown>;
        if (q.endpoint === 'logLifecycle.validationIssues') return ok({ rows: [issueRow(B, '합성 항목')] });
        if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok(issueDetail(B, '합성 항목', '합성 본문'));
        if (q.endpoint === 'logLifecycle.validationIssueActivity') {
          // Cursor = first-page cutoff (row count at that time) and offset: comments written later never join an old chain.
          const limit = Number(p.limit ?? 50);
          const [cutoff, offset] = typeof p.cursor === 'string' ? p.cursor.split(':').map(Number) as [number, number] : [comments.length, 0];
          const rows = comments.slice(Math.max(0, cutoff - offset - limit), cutoff - offset);
          return ok({ rows, ...(offset + limit < cutoff ? { olderCursor: `${cutoff}:${offset + limit}` } : {}) });
        }
        return q.endpoint.startsWith('logLifecycle.validationIssue') ? ok({ rows: [] }) : undefined;
      };
      const t = mount('', 1, 'round', [ISSUE_CONTRIBUTE]); await ready();
      await waitFor(() => expect(text('합성 항목')).toBe(true));
      const opener = button('합성 항목');
      click(opener);
      await waitFor(() => expect(text('합성 댓글 50')).toBe(true));
      const commentsOnly = [...dialog().querySelectorAll<HTMLElement>('[role="radio"]')].find(radio => radio.textContent === '댓글');
      expect(commentsOnly).toBeDefined();
      click(commentsOnly!);
      await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.validationIssueActivity' && JSON.stringify(q.params.categories) === '["comment"]')).toBe(true));
      await waitFor(() => expect(text('합성 댓글 50')).toBe(true));
      click(button('이전 활동', dialog()));
      await waitFor(() => expect(text('합성 댓글 1')).toBe(true));
      expect([...dialog().querySelectorAll('button')].some(b => b.textContent === '이전 활동')).toBe(false);
      await waitForEditableComment();
      pasteComment('새 댓글 52');
      click(button('댓글 남기기', dialog()));
      await waitFor(() => expect(t.sent).toHaveLength(1));
      comments.push(activityComment('cccccccc-cccc-4ccc-8ccc-000000000052', '새 댓글 52'));
      await act(async () => { t.sent[0]!.resolve(response('ok', { id: ID, issueId: B }, 'comment-52')); await settleQueries(); });
      await waitFor(() => expect([...dialog().querySelectorAll('button')].some(b => b.textContent === '이전 활동')).toBe(true));
      await waitFor(() => expect(text('새 댓글 52')).toBe(true));
      expect(commentsOnly!.getAttribute('aria-checked')).toBe('true');
      expect(text('합성 댓글 1')).toBe(false);
      click(button('이전 활동', dialog()));
      await waitFor(() => expect(text('합성 댓글 1')).toBe(true));
      expect([...dialog().querySelectorAll('p')].filter(n => n.textContent === '합성 댓글 51')).toHaveLength(1);
      const replacement = button('합성 항목');
      expect(replacement === opener).toBe(false);
      click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(document.activeElement === replacement).toBe(true));
    } finally { extraRead = null; }
  });
  it('C2 opens an uppercase item deep link with canonical read and draft keys', async () => {
    extraRead = q => {
      if (q.endpoint === 'logLifecycle.validationIssueDetail' && String(q.params.issueId).toLowerCase() === B) {
        const detail = issueDetail(B, '합성 항목', '합성 본문');
        return ok({
          ...detail,
          occurrences: q.params.cursor ? { rows: [] } : { rows: [], nextCursor: 'case-page-2' },
        });
      }
      if (q.endpoint === 'logLifecycle.validationIssueActivity') return ok({ rows: [activityComment(ID, '기존 댓글')] });
      return undefined;
    };
    try {
      const t = mount(`&issue=${B.toUpperCase()}`, 1, 'round', [ISSUE_CONTRIBUTE]);
      await waitFor(() => expect(text('기존 댓글', dialog())).toBe(true));
      await waitForEditableComment();
      expect(text('합성 본문', dialog())).toBe(true);
      click(button('발생 더 보기', dialog()));
      await waitFor(() => expect(t.queries.some(q => q.params.cursor === 'case-page-2' && q.params.issueId === B)).toBe(true));
      await waitFor(() => expect(text('발생 더 보기', dialog())).toBe(false));
      const editor = commentBox();
      pasteComment('같은 항목 초안');
      act(() => {
        window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${ID}?v=1&issue=${B}`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => expect(commentBox().textContent).toBe('같은 항목 초안'));
      expect(commentBox()).toBe(editor);
      for (const endpoint of ['validationIssueDetail', 'validationIssueActivity']) {
        const reads = t.queries.filter(q => q.endpoint === `logLifecycle.${endpoint}`);
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.every(q => q.params.issueId === B)).toBe(true);
      }
    } finally { extraRead = null; }
  });

  function mountCommentReview(activity: IssueActivityEntry[] = []) {
    extraRead = q => q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 항목', '합성 본문'))
      : q.endpoint === 'logLifecycle.validationIssueActivity' ? ok({ rows: activity.slice() }) : undefined;
    return mount(`&issue=${B}`, 1, 'round', [ISSUE_CONTRIBUTE]);
  }

  async function startCommentReview(t: ReturnType<typeof mountCommentReview>) {
    await waitForEditableComment();
    pasteComment('재시도할 댓글');
    click(button('댓글 남기기', dialog()));
    await waitFor(() => expect(t.sent).toHaveLength(1));
  }

  it('C1 keeps the unknown send locked after a retry error and replays the original request', async () => {
    try {
      const stored: IssueActivityEntry[] = [];
      const t = mountCommentReview(stored);
      await startCommentReview(t);
      const doc = plainDoc('재시도할 댓글');
      expect(t.sent[0]!.request.input).toEqual({ issueId: B, bodyRichContent: doc });
      // The server saved the first request before the response was lost.
      stored.push(activityComment(ID, '재시도할 댓글', ID, doc));
      await act(async () => { t.sent[0]!.resolve(response('unknown', null, 'unknown')); await settleQueries(); });
      click(button('같은 요청 다시 보내기', dialog()));
      await waitFor(() => expect(t.sent).toHaveLength(2));
      await act(async () => { t.sent[1]!.resolve(response('error', null, 'retry-error')); await settleQueries(); });
      expect(commentBox().getAttribute('contenteditable')).toBe('false');
      expect(commentBox().textContent).toBe('재시도할 댓글');
      click(button('댓글 남기기', dialog()));
      expect(t.sent).toHaveLength(2);
      click(button('같은 요청 다시 보내기', dialog()));
      await waitFor(() => expect(t.sent).toHaveLength(3));
      for (const { request } of t.sent) expect(request).toBe(t.sent[0]!.request);
      await act(async () => { t.sent[2]!.resolve({ ...response('ok', { id: ID, issueId: B }, 'saved'), replayed: true }); await settleQueries(); });
      await waitFor(() => expect(commentBox().textContent).toBe(''));
      expect([...dialog().querySelectorAll('li')].filter(row => row.textContent?.includes('재시도할 댓글'))).toHaveLength(1);
      expect(element('[aria-label="toasts"]').textContent?.match(/댓글을 남겼습니다\./g)).toHaveLength(1);
    } finally { extraRead = null; }
  });

  it.each([false, true])('C4 preserves keyboard focus during replay and respects focus moved away (%s)', async moveFocus => {
    try {
      const t = mountCommentReview();
      await startCommentReview(t);
      await act(async () => { t.sent[0]!.resolve(response('unknown', null, 'unknown')); await settleQueries(); });
      const oldEditor = commentBox();
      const retry = button('같은 요청 다시 보내기', dialog());
      act(() => {
        retry.focus();
        retry.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      });
      await waitFor(() => expect(t.sent).toHaveLength(2));
      expect(document.activeElement).toBe(retry);
      expect(retry.getAttribute('aria-busy')).toBe('true');
      expect(retry.getAttribute('aria-disabled')).toBe('true');
      click(retry);
      expect(t.sent).toHaveLength(2);
      const close = element('button[aria-label="상세 닫기"]', dialog());
      if (moveFocus) act(() => close.focus());
      await act(async () => { t.sent[1]!.resolve({ ...response('ok', { id: ID, issueId: B }, 'saved'), replayed: true }); await settleQueries(); });
      await waitFor(() => {
        expect(commentBox()).not.toBe(oldEditor);
        expect(commentBox().textContent).toBe('');
        expect(document.activeElement).toBe(moveFocus ? close : commentBox());
      });
    } finally { extraRead = null; }
  });

  it.each([
    ['comment field invalid', 'invalid', [{ path: ['bodyRichContent'], code: 'too_long' }]],
    ['non-field invalid', 'invalid', [{ path: ['issueId'], code: 'not_found' }]],
    ['error', 'error', []],
    ['forbidden', 'forbidden', []],
  ] as const)('C5 announces a definite %s answer to a direct send through one live region', async (_label, outcome, fieldErrors) => {
    try {
      const t = mountCommentReview();
      await startCommentReview(t);
      await act(async () => t.sent[0]!.resolve({ ...response(outcome, null, `direct-${outcome}`), fieldErrors: [...fieldErrors] }));
      await waitFor(() => expect(dialog().querySelector('[role="alert"]')?.textContent).toBeTruthy());
      const message = dialog().querySelector('[role="alert"]')!.textContent;
      const notices = [...dialog().querySelectorAll('[role="alert"], [role="status"], [aria-live]')].filter(node => node.textContent === message);
      expect(notices).toHaveLength(1);
      expect(commentBox().textContent).toBe('재시도할 댓글');
    } finally { extraRead = null; }
  });

  it('returns keyboard focus to the fresh editor after sending and re-reading protected activity', async () => {
    const t = mountIssues();
    t.server.issues.push(issueDetail(B, '합성 항목', '합성 본문'));
    await waitFor(() => expect(text('합성 항목')).toBe(true));
    click(button('합성 항목'));
    await waitForEditableComment();
    const original = commentBox();
    pasteComment('보낼 댓글');
    const submit = button('댓글 남기기', dialog());
    act(() => submit.focus());
    expect(submit).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => {
      expect(commentBox()).not.toBe(original);
      expect(commentBox().textContent).toBe('');
      expect(document.activeElement).toBe(commentBox());
    });
    expect(text('댓글을 남겼습니다.', element('[aria-label="toasts"]'))).toBe(true);
  });

  it('UX-1 keeps keyboard focus in the composer after a Ctrl+Enter send re-reads protected activity', async () => {
    const t = mountIssues();
    t.server.issues.push(issueDetail(B, '합성 항목', '합성 본문'));
    await waitFor(() => expect(text('합성 항목')).toBe(true));
    click(button('합성 항목'));
    await waitForEditableComment();
    const original = commentBox();
    pasteComment('단축키 댓글');
    act(() => original.focus());
    // jsdom has no focus fixup. A browser blurs the editor when the send turns it read-only, before the activity is re-read.
    const fixup = new MutationObserver(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.getAttribute('contenteditable') === 'false') active.blur();
    });
    fixup.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['contenteditable'] });
    try {
      act(() => { original.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })); });
      await waitFor(() => {
        expect(commentBox()).not.toBe(original);
        expect(commentBox().textContent).toBe('');
        expect(document.activeElement).toBe(commentBox());
      });
    } finally { fixup.disconnect(); }
    expect(t.server.actions.filter(a => a.action === 'logLifecycle.validationIssueComment').map(a => a.input)).toEqual([{ issueId: B, bodyRichContent: plainDoc('단축키 댓글') }]);
  });

  it('never lets one issue’s retry join another issue’s in-flight comment, and retries with its own idempotency key', async () => {
    const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    try {
      extraRead = q => {
        const p = q.params as Record<string, unknown>;
        if (q.endpoint === 'logLifecycle.validationIssues') return ok({ rows: [issueRow(B, '항목 A'), issueRow(C, '항목 B')] });
        if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok(p.issueId === B ? issueDetail(B, '항목 A', '항목 A 설명') : issueDetail(C, '항목 B', '항목 B 설명'));
        return q.endpoint.startsWith('logLifecycle.validationIssue') ? ok({ rows: [] }) : undefined;
      };
      const t = mount('', 1, 'round', [ISSUE_CONTRIBUTE]); await ready();
      const region = () => element('[role="region"][aria-label="사람 등록 항목"]');
      const retry = () => button('같은 요청 다시 보내기', dialog());
      await waitFor(() => expect(text('항목 B', region())).toBe(true));
      click(button('항목 A', region()));
      await waitFor(() => expect(dialog().textContent).toContain('항목 A 설명'));
      await waitForEditableComment();
      pasteComment('초안 A');
      click(button('댓글 남기기', dialog()));
      await waitFor(() => expect(t.sent).toHaveLength(1));
      await act(async () => { t.sent[0]!.resolve(response('unknown', null, 'a-unknown')); await settleQueries(); });
      await waitFor(() => expect(retry()).toBeTruthy());
      click(button('항목 B', region()));
      await waitFor(() => expect(dialog().textContent).toContain('항목 B 설명'));
      await waitForEditableComment();
      pasteComment('초안 B');
      click(button('댓글 남기기', dialog()));
      await waitFor(() => expect(t.sent).toHaveLength(2));
      click(button('항목 A', region()));
      await waitFor(() => expect(dialog().textContent).toContain('항목 A 설명'));
      await waitFor(() => expect(retry()).toBeTruthy());
      // B's request is in flight: A's retry waits instead of joining B's promise and taking B's answer.
      expect(retry().disabled).toBe(true);
      click(retry());
      await act(async () => { t.sent[1]!.resolve(response('ok', { id: ID, issueId: C }, 'b-ok')); await settleQueries(); });
      expect(t.sent).toHaveLength(2);
      expect(t.sent[1]!.request).toMatchObject({ input: { issueId: C, bodyRichContent: plainDoc('초안 B') } });
      await waitFor(() => expect(commentBox().textContent).toBe('초안 A'));
      await waitFor(() => expect(retry().disabled).toBe(false));
      click(retry());
      await waitFor(() => expect(t.sent).toHaveLength(3));
      expect(t.sent[2]!.request).toBe(t.sent[0]!.request);
      expect(t.sent[2]!.request.idempotencyKey).not.toBe(t.sent[1]!.request.idempotencyKey);
      await act(async () => { t.sent[2]!.resolve({ ...response('ok', { id: ID, issueId: B }, 'a-ok'), replayed: true }); await settleQueries(); });
      await waitFor(() => expect(commentBox().textContent).toBe(''));
      expect([...element('[aria-label="toasts"]').children].map(li => li.textContent)).toEqual(['댓글을 남겼습니다.', '댓글을 남겼습니다.']);
    } finally { extraRead = null; }
  });
  it('sends a double-clicked comment once and resends the same request after an unknown answer', async () => {
    try {
      extraRead = q => q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [issueRow(B, '합성 항목')] }) : q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 항목', '합성 본문')) : q.endpoint.startsWith('logLifecycle.validationIssue') ? ok({ rows: [] }) : undefined;
      const t = mount(`&issue=${B}`, 1, 'round', [ISSUE_CONTRIBUTE]); await ready();
      await waitForEditableComment();
      pasteComment('한 번만 저장');
      const submit = button('댓글 남기기', dialog());
      await act(async () => { submit.click(); submit.click(); await Promise.resolve(); });
      await waitFor(() => expect(t.sent).toHaveLength(1));
      await act(async () => { await settleQueries(); });
      expect(t.sent).toHaveLength(1);
      expect(t.sent[0]!.request).toMatchObject({ action: 'logLifecycle.validationIssueComment', input: { issueId: B, bodyRichContent: plainDoc('한 번만 저장') } });
      await act(async () => { t.sent[0]!.resolve(response('unknown', null, 'comment-unknown')); await settleQueries(); });
      await waitFor(() => expect(text('같은 요청 다시 보내기')).toBe(true));
      click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
      click(button('합성 항목'));
      await waitFor(() => expect(commentBox().getAttribute('contenteditable')).toBe('false'));
      expect(commentBox().textContent).toBe('한 번만 저장');
      click(button('같은 요청 다시 보내기'));
      await waitFor(() => expect(t.sent).toHaveLength(2));
      expect(t.sent[1]!.request).toBe(t.sent[0]!.request);
      await act(async () => { t.sent[1]!.resolve({ ...response('ok', { id: ID, issueId: B }, 'comment-unknown'), replayed: true }); await settleQueries(); });
      await waitFor(() => expect(text('댓글을 남겼습니다.', element('[aria-label="toasts"]'))).toBe(true));
      await waitForEditableComment('');
    } finally { extraRead = null; }
  });
});

describe('attempt diagnostics with the real Kernel host (#1815 B2)', () => {
  const row = { producer: 'synthetic-validator', itemKey: 'timing:segment:1', origin: 'rule', ruleResultId: rules[1]!.id, bodyState: 'live', title: '합성 진단', evidenceCount: 0, tableCount: 0, rowCounts: [] };
  const diagnostics = { access: 'granted', documents: [{ producer: row.producer, producerVersion: '1', schemaVersion: 1, itemCount: 1, createdAt: AT }], rows: [row], total: 1 };
  const diagnosticRead = (q: MenuQuery<Record<string, unknown>>) => q.endpoint === 'logLifecycle.diagnostics' ? ok(diagnostics) : q.endpoint === 'logLifecycle.diagnosticItem' ? ok({ item: { ...row, explanation: '합성 보호 진단 본문', evidenceRefs: [], tables: [] } }) : undefined;
  it.each([false, true])('keeps rule and diagnosis selection on the same attempt in results (explicit missing: %s)', async missing => {
    const selection = missing ? '&diagnostic=synthetic-validator:missing' : '';
    const t = mount(`&round=${ID}&stage=validate&view=verify&request=${B}&attempt=${B}${selection}`, 2, 'project', diagnosticRead);
    await waitFor(() => expect(text(missing ? '찾을 수 없음 · 진단 항목을 찾을 수 없습니다.' : '합성 보호 진단 본문')).toBe(true));
    const table = within(container).getByRole('table', { name: '규칙 결과' });
    const issues = within(container).getByRole('region', { name: '사람 등록 항목' });
    const diagnosis = within(container).getByRole('region', { name: '진단' });
    expect(table).toBeVisible();
    expect(issues).toBeVisible();
    expect(diagnosis).toBeVisible();
    expect(table.compareDocumentPosition(issues) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(issues.compareDocumentPosition(diagnosis) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(container).queryByRole('tab', { name: '진단' })).toBeNull();
    expect(t.queries.find(q => q.endpoint === 'logLifecycle.ruleResults')?.params.attemptId).toBe(B);
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnostics').map(q => q.params.attemptId)).toEqual([B]);
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem').map(q => q.params))
      .toEqual([{ attemptId: B, producer: row.producer, itemKey: missing ? 'missing' : row.itemKey }]);
    expect(query().get('diagnostic')).toBe(missing ? 'synthetic-validator:missing' : null);
    if (missing) expect(text('합성 보호 진단 본문')).toBe(false);
    click(button('합성 진단'));
    await waitFor(() => expect(text('합성 보호 진단 본문')).toBe(true));
    expect(query().get('diagnostic')).toBe(`${row.producer}:${row.itemKey}`);
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    await waitFor(() => expect(query().get('rule')).toBe(row.ruleResultId));
    expect(query().get('diagnostic')).toBe(`${row.producer}:${row.itemKey}`);
  });
  it('restores and writes the diagnostic selection on the project workspace', async () => {
    const selected = { ...row, itemKey: 'timing:segment:2', title: '두 번째 합성 진단' };
    const copiedSelection = `${selected.producer}:${selected.itemKey}`;
    mount(`&stage=validate&view=diagnostics&diagnostic=${encodeURIComponent(copiedSelection)}&diagnosticRule=${row.ruleResultId}`, 1, 'project', q => {
      if (q.endpoint === 'logLifecycle.diagnostics') return ok({ ...diagnostics, rows: [row, selected], total: 2 });
      if (q.endpoint === 'logLifecycle.diagnosticItem' && q.params.itemKey === selected.itemKey) {
        return ok({ item: { ...selected, explanation: '복원된 진단 본문', evidenceRefs: [], tables: [] } });
      }
      return diagnosticRead(q);
    });
    await waitFor(() => expect(text('복원된 진단 본문')).toBe(true));
    const list = within(element('[data-testid="diagnostic-list-frame"]'));
    expect(list.getByRole('heading', { name: '진단 목록' })).not.toHaveClass('sr-only');
    expect(list.getByLabelText('스크롤 가능한 행 영역')).not.toHaveAttribute('data-table-auto-fit');
    expect(within(container).getByRole('tab', { name: '결과·결함' })).toHaveAttribute('aria-selected', 'true');
    expect(button('규칙 필터 해제')).toBeTruthy();
    click(button('합성 진단'));
    await waitFor(() => expect(text('합성 보호 진단 본문')).toBe(true));
    expect(query().get('diagnostic')).toBe(`${row.producer}:${row.itemKey}`);
  });
  it.each(['verify', 'diagnostics'])('hands the focus from the rule filter that is cleared to the diagnostics below it, and leaves it alone afterwards (%s, #4819)', async view => {
    mount(`&round=${ID}&stage=validate&view=${view}&request=${ID}&attempt=${ID}&diagnosticRule=${row.ruleResultId}`, 1, 'project', diagnosticRead);
    await waitFor(() => expect(button('규칙 필터 해제')).toBeTruthy());
    const frames = () => act(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));
    await frames();
    const clear = button('규칙 필터 해제');
    clear.focus();
    click(clear);
    expect(clear.isConnected).toBe(false);
    await act(async () => {});
    const region = within(container).getByRole('region', { name: '진단' });
    expect(document.activeElement === document.body).toBe(false);
    expect(region.contains(document.activeElement)).toBe(true);
    const jump = button('진단으로 이동');
    jump.focus();
    await frames();
    expect(document.activeElement === jump).toBe(true);
  });
  it.each([['clears', 'forward'], ['restores', 'back']] as const)('hands the focus from a list row that leaves when browser history %s the rule filter, once (#4819)', async (_what, direction) => {
    mount(`&round=${ID}&stage=validate&view=diagnostics&request=${ID}&attempt=${ID}&diagnosticRule=${row.ruleResultId}`, 1, 'project', diagnosticRead);
    const frames = () => act(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));
    await waitFor(() => expect(button('규칙 필터 해제')).toBeTruthy());
    click(button('규칙 필터 해제'));
    if (direction === 'forward') {
      await traverse('back');
      await waitFor(() => expect(button('규칙 필터 해제')).toBeTruthy());
    }
    await waitFor(() => expect(button('합성 진단')).toBeTruthy());
    await frames();
    const line = button('합성 진단');
    line.focus();
    expect(document.activeElement === line).toBe(true);
    // Every place the focus goes, in order: the lost row must be answered once, by the part that holds the list.
    const went: EventTarget[] = [];
    const note = (event: FocusEvent) => { if (event.target) went.push(event.target); };
    document.addEventListener('focusin', note);
    try {
      await traverse(direction);
      await waitFor(() => expect(line.isConnected).toBe(false));
      await frames();
    } finally { document.removeEventListener('focusin', note); }
    const region = within(container).getByRole('region', { name: '진단' });
    expect(went).toHaveLength(1);
    expect(went[0] === region).toBe(false);
    expect(region.contains(document.activeElement)).toBe(true);
  });
  it.each([['forward', '진단'], ['back', '규칙 상세']] as const)('leaves the focus of a list row to where the address goes when history moves %s across the rule detail (#4819)', async (direction, owner) => {
    mount(`&round=${ID}&stage=validate&view=verify&request=${ID}&attempt=${ID}&rule=${row.ruleResultId}`, 1, 'project', diagnosticRead);
    const frames = () => act(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));
    await waitFor(() => expect(button('이 규칙의 진단 보기')).toBeVisible());
    click(button('이 규칙의 진단 보기'));
    await waitFor(() => expect(within(container).getByRole('region', { name: '진단' })).toHaveFocus());
    if (direction === 'forward') {
      await traverse('back');
      await waitFor(() => expect(button('이 규칙의 진단 보기')).toBeVisible());
    }
    await waitFor(() => expect(button('합성 진단')).toBeTruthy());
    await frames();
    const line = button('합성 진단');
    line.focus();
    expect(document.activeElement === line).toBe(true);
    const went: EventTarget[] = [];
    const note = (event: FocusEvent) => { if (event.target) went.push(event.target); };
    document.addEventListener('focusin', note);
    try {
      await traverse(direction);
      await waitFor(() => expect(line.isConnected).toBe(false));
      await frames();
    } finally { document.removeEventListener('focusin', note); }
    expect(went).toHaveLength(1);
    const region = within(container).getByRole('region', { name: '진단' });
    if (owner === '진단') expect(went[0] === region).toBe(true);
    else expect(within(container).getByRole('dialog').contains(went[0] as Node)).toBe(true);
  });
  it('leaves the focus of a list row to the Gate detail when history jumps to it past the cleared rule filter (#4819)', async () => {
    mount(`&round=${ID}&stage=review&view=diagnostics&request=${ID}&attempt=${ID}&diagnosticRule=${row.ruleResultId}`, 1, 'project', diagnosticRead);
    const frames = () => act(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));
    await waitFor(() => expect(button('규칙 필터 해제')).toBeTruthy());
    click(button('규칙 필터 해제'));
    await waitFor(() => expect(query().get('diagnosticRule')).toBeNull());
    click(button('Gate 결정'));
    await waitFor(() => expect(within(container).getByRole('dialog')).toBeVisible());
    expect(query().get('view')).toBe('gate');
    await traverse(-2);
    await waitFor(() => expect(button('규칙 필터 해제')).toBeTruthy());
    await waitFor(() => expect(button('합성 진단')).toBeTruthy());
    await frames();
    const line = button('합성 진단');
    line.focus();
    expect(document.activeElement === line).toBe(true);
    const went: EventTarget[] = [];
    const note = (event: FocusEvent) => { if (event.target) went.push(event.target); };
    document.addEventListener('focusin', note);
    try {
      await traverse(2);
      await waitFor(() => expect(line.isConnected).toBe(false));
      await frames();
    } finally { document.removeEventListener('focusin', note); }
    expect(went).toHaveLength(1);
    expect(within(container).getByRole('dialog').contains(went[0] as Node)).toBe(true);
  });
  it('leaves the focus of a list row to the opinion history that opens again when history jumps back to the results (#4819)', async () => {
    const opinion = { grade: { key: 'g1', label: '합성 등급' }, mark: null, hasNote: false, at: AT, count: 1 };
    mount(`&round=${ID}&stage=review&view=verify&request=${ID}&attempt=${ID}`, 1, 'project', q => {
      if (q.endpoint === 'logLifecycle.requestDetail') return ok({ ...request(ID), attempts: [{ ...attempt(ID), opinionCount: 1 }] });
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: [{ ...rules[1]!, opinion }], total: 1 });
      if (q.endpoint === 'logLifecycle.opinions') return ok({ rows: [], total: 0 });
      return diagnosticRead(q);
    });
    const frames = () => act(() => new Promise<void>(resolve => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));
    await waitFor(() => expect(button(/R-002/)).toBeVisible());
    click(button(/R-002/));
    // The first press adds an entry, which drops whatever an earlier test left ahead; from here the length gives the position.
    const start = window.history.length - 1;
    await waitFor(() => expect(button('이 규칙의 진단 보기')).toBeVisible());
    click(button('이 규칙의 진단 보기'));
    await waitFor(() => expect(button('규칙 필터 해제')).toBeTruthy());
    click(button(/합성 등급/));
    await waitFor(() => expect(within(container).getByRole('dialog')).toHaveTextContent('의견 이력'));
    click(button('Gate 결정'));
    await waitFor(() => expect(within(container).getByRole('dialog')).toHaveTextContent('Gate 결정'));
    await waitFor(() => expect(button('합성 진단')).toBeTruthy());
    await frames();
    const line = button('합성 진단');
    line.focus();
    expect(document.activeElement === line).toBe(true);
    const went: EventTarget[] = [];
    const note = (event: FocusEvent) => { if (event.target) went.push(event.target); };
    document.addEventListener('focusin', note);
    try {
      await traverse(start - window.history.length);
      await waitFor(() => expect(line.isConnected).toBe(false));
      await frames();
    } finally { document.removeEventListener('focusin', note); }
    expect(query().get('diagnosticRule')).toBeNull();
    expect(went).toHaveLength(1);
    const history = within(container).getByRole('dialog');
    expect(history).toHaveTextContent('의견 이력');
    expect(history.contains(went[0] as Node)).toBe(true);
  });
  it('drops an arrival at the diagnostics that is still waiting when the rule filter is cleared (#4819)', async () => {
    mount(`&round=${ID}&stage=validate&view=verify&request=${ID}&attempt=${ID}&rule=${row.ruleResultId}`, 1, 'project', diagnosticRead);
    await waitFor(() => expect(button('이 규칙의 진단 보기')).toBeVisible());
    const waiting = new Map<number, FrameRequestCallback>();
    let last = 0;
    const request = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { waiting.set(++last, callback); return last; });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { waiting.delete(id); });
    try {
      click(button('이 규칙의 진단 보기'));
      await waitFor(() => expect(button('규칙 필터 해제')).toBeTruthy());
      expect(waiting.size).toBeGreaterThan(0);
      const clear = button('규칙 필터 해제');
      clear.focus();
      click(clear);
      const jump = button('진단으로 이동');
      jump.focus();
      act(() => { for (const callback of [...waiting.values()]) callback(performance.now()); });
      expect(document.activeElement === jump).toBe(true);
    } finally { request.mockRestore(); cancel.mockRestore(); }
  });
  it('restores the selected diagnostic for the linked attempt', async () => {
    const selected = { ...row, itemKey: 'timing:second', title: 'Second synthetic diagnostic' };
    const selection = `${selected.producer}:${selected.itemKey}`;
    const t = mount(`&round=${ID}&stage=validate&view=diagnostics&request=${ID}&attempt=${ID}&diagnosticRule=${row.ruleResultId}&diagnostic=${selection}`, 1, 'project', q => {
      if (q.endpoint === 'logLifecycle.diagnostics') return ok({ ...diagnostics, rows: [row, selected], total: 2 });
      if (q.endpoint === 'logLifecycle.diagnosticItem') return ok({ item: q.params.itemKey === selected.itemKey
        ? { ...selected, explanation: 'Exact diagnostic body', evidenceRefs: [], tables: [] }
        : { ...row, explanation: 'Default diagnostic body', evidenceRefs: [], tables: [] } });
      return undefined;
    });
    await waitFor(() => expect(text('Exact diagnostic body')).toBe(true));
    expect(text('Default diagnostic body')).toBe(false);
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem').map(q => q.params))
      .toEqual([expect.objectContaining({ attemptId: ID, producer: selected.producer, itemKey: selected.itemKey })]);
    expect(t.queries.find(q => q.endpoint === 'logLifecycle.diagnostics')?.params).toMatchObject({ attemptId: ID, ruleResultId: row.ruleResultId });
    expect(query().get('diagnostic')).toBe(selection);
    expect(query().get('diagnosticRule')).toBe(row.ruleResultId);
  });
  it('drills a rule to its diagnosis and exact Source line without stacking drawers', async () => {
    const file = { order: 2, fileRef: 'synthetic.log', sha256: 'a'.repeat(64) };
    setRoundSourceView(function SourceProbe({ roundId }) {
      const { pageParam, setPage } = usePlatform();
      return <div role="dialog" aria-label="Synthetic Source">
        {roundId} · {pageParam('sourceFocus')}
        <button type="button" onClick={() => setPage({ sourceFocus: null, sourceDrawer: null })}>Close synthetic record</button>
      </div>;
    });
    try {
      const t = mount(`&round=${ID}&stage=validate&view=verify&request=${ID}&attempt=${ID}&rule=${row.ruleResultId}`, 1, 'project', q => {
        if (q.endpoint === 'logLifecycle.roundDetail') return ok({ ...round, sampleSet: { ...round.sampleSet, files: [file] } });
        if (q.endpoint === 'logLifecycle.diagnosticItem') return ok({
          item: { ...row, explanation: 'Synthetic source witness', evidenceRefs: [{ fileRef: file.fileRef, line: 7, fileSha256: file.sha256 }], tables: [] },
        });
        return diagnosticRead(q);
      });
      await waitFor(() => expect(button('이 규칙의 진단 보기')).toBeVisible());
      expect(within(container).getAllByRole('dialog')).toHaveLength(1);
      click(button('이 규칙의 진단 보기'));
      await waitFor(() => expect(button('원본에서 보기')).toBeEnabled());
      await waitFor(() => expect(within(container).getByRole('region', { name: '진단' })).toHaveFocus());
      expect(query().has('rule')).toBe(false);
      expect(t.history).toHaveBeenCalledTimes(1);
      expect(within(container).queryByRole('dialog')).toBeNull();
      click(button('원본에서 보기'));
      await waitFor(() => expect(within(container).getByRole('dialog', { name: 'Synthetic Source' })).toHaveTextContent(`${ID} · 2:7`));
      expect(within(container).getAllByRole('dialog')).toHaveLength(1);
      expect(t.history).toHaveBeenCalledTimes(2);
      expect(Object.fromEntries(query())).toMatchObject({ round: ID, attempt: ID, view: 'source', sourceFocus: '2:7', sourceDrawer: 'record' });
      click(button('Close synthetic record'));
      expect(t.history).toHaveBeenCalledTimes(3);
      expect(query().has('sourceFocus') || query().has('sourceDrawer')).toBe(false);
      await traverse('back');
      await waitFor(() => expect(query().get('sourceFocus')).toBe('2:7'));
      await traverse('back');
      await waitFor(() => expect(text('Synthetic source witness')).toBe(true));
      expect(query().get('diagnosticRule')).toBe(row.ruleResultId);
      await traverse('back');
      await waitFor(() => expect(button('이 규칙의 진단 보기')).toBeVisible());
    } finally {
      setRoundSourceView(null);
    }
  });
  it('reads only on the diagnostic tab, selects with one history push and round-trips from a rule in one patch', async () => {
    const t = mount('', 1, 'round', diagnosticRead); await ready();
    expect(t.queries.filter(q => q.endpoint.includes('diagnostic'))).toHaveLength(0);
    click(element('button[aria-label="R-002 · 기대 상세 열기"]'));
    await waitFor(() => expect(text('이 규칙의 진단 보기')).toBe(true));
    const before = t.history.mock.calls.length;
    click(button('이 규칙의 진단 보기'));
    await waitFor(() => expect(text('합성 진단')).toBe(true));
    expect(t.history.mock.calls.length).toBe(before + 1);
    expect(query().get('view')).toBe('diagnostics');
    expect(query().get('diagnosticRule')).toBe(rules[1]!.id);
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnostics')).toHaveLength(1);
    expect(t.queries.find(q => q.endpoint === 'logLifecycle.diagnostics')?.params.ruleResultId).toBe(rules[1]!.id);
    await waitFor(() => expect(text('합성 보호 진단 본문')).toBe(true));
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem')).toHaveLength(1);
    expect(query().get('diagnostic')).toBeNull();
    expect(t.history.mock.calls.length).toBe(before + 1);
    const beforeSelection = t.history.mock.calls.length;
    click(button('합성 진단'));
    await waitFor(() => expect(text('합성 보호 진단 본문')).toBe(true));
    expect(t.history.mock.calls.length).toBe(beforeSelection + 1);
    expect(query().get('diagnostic')).toBe('synthetic-validator:timing:segment:1');
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem')).toHaveLength(1);
    expect(t.queries.find(q => q.endpoint === 'logLifecycle.diagnosticItem')?.params.itemKey).toBe('timing:segment:1');
    click(button('R-002'));
    await waitFor(() => expect(query().get('view')).toBe('verify'));
    expect(query().get('rule')).toBe(rules[1]!.id);
  });
  it('opens the tab with one first-item read and no selection URL write', async () => {
    const t = mount('', 1, 'round', diagnosticRead); await ready();
    const before = t.history.mock.calls.length;
    activateRoundTab('진단');
    await waitFor(() => expect(text('합성 보호 진단 본문')).toBe(true));
    expect(query().get('diagnostic')).toBeNull();
    expect(t.history.mock.calls.length).toBe(before + 1);
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem')).toHaveLength(1);
    expect(element('[data-platform-page]').getAttribute('data-page-layout')).toBe('fill');
    const list = element('[data-testid="diagnostic-list-frame"]');
    const detail = element('[data-testid="diagnostic-detail-frame"]');
    for (const frame of [list, detail]) for (const token of ['rounded-lg', 'border', 'border-border-subtle', 'bg-surface-card', 'self-stretch']) expect(frame.classList.contains(token)).toBe(true);
    expect(list.querySelector('section[aria-label="진단 목록"]')?.classList.contains('border-0')).toBe(true);
  });
  async function proveUnknownDiagnostic(surface: 'round' | 'project') {
    const owner = surface === 'project' ? `&round=${ID}&stage=validate&request=${ID}&attempt=${ID}` : '';
    const t = mount(`${owner}&view=diagnostics&diagnostic=synthetic-validator:unknown`, 1, surface, diagnosticRead);
    await waitFor(() => expect(text('찾을 수 없음 · 진단 항목을 찾을 수 없습니다.')).toBe(true));
    expect(text('합성 보호 진단 본문')).toBe(false);
    expect(query().get('diagnostic')).toBe('synthetic-validator:unknown');
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem').map(q => q.params.itemKey)).toEqual(['unknown']);
  }
  it('keeps an explicit unknown diagnostic missing without substituting the first row', () => proveUnknownDiagnostic('round'));
  it('keeps an explicit unknown diagnostic missing on the project address', () => proveUnknownDiagnostic('project'));
  it('reads no detail or selection state for a denied diagnostic list', async () => {
    const t = mount('&view=diagnostics', 1, 'round', q => q.endpoint === 'logLifecycle.diagnostics' ? ok({ ...diagnostics, access: 'no_permission', rows: [{ ...row, title: null }] }) : diagnosticRead(q));
    await waitFor(() => expect(text('본문 열람 권한 없음')).toBe(true));
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem')).toHaveLength(0);
    expect(query().get('diagnostic')).toBeNull();
  });
  it.each(['bad producer:item', 'producer:', ':item', `${'a'.repeat(65)}:item`, `producer:${'a'.repeat(201)}`, 'producer:item/unsafe'])('rejects invalid diagnostic identity %s before reads', async diagnostic => {
    const t = mount(`&view=diagnostics&diagnostic=${encodeURIComponent(diagnostic)}`, 1, 'round', diagnosticRead);
    await waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
    expect(t.queries).toHaveLength(0);
  });
  it('rejects a malformed diagnosticRule before reads', async () => {
    const t = mount('&view=diagnostics&diagnosticRule=invalid', 1, 'round', diagnosticRead);
    await waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
    expect(t.queries).toHaveLength(0);
  });
  async function proveDiagnosticReset(key: string, surface: 'round' | 'project') {
    const owner = surface === 'project' ? `&round=${ID}&stage=validate&view=verify` : '';
    mount(`${owner}&request=${ID}&attempt=${ID}&diagnostic=synthetic-validator:timing:segment:1&diagnosticRule=${rules[1]!.id}`, 26, surface, diagnosticRead);
    if (surface === 'round') await ready();
    else await waitFor(() => expect(workspaceRoundTab('설정·이력')).toBeVisible());
    activateRoundTab('설정·이력');
    await waitFor(() => expect(document.querySelector('section[aria-label="차수 검증 실행 요청"]')).not.toBeNull());
    if (key === 'request') click(button(B.slice(0, 8), requestsRegion()));
    else if (key === 'requestsPage') click(button('다음', requestsRegion()));
    else {
      await waitFor(() => expect(document.querySelector('section[aria-label="시도 이력"]')).not.toBeNull());
      click(button('시도 1', element('section[aria-label="시도 이력"]')));
    }
    await waitFor(() => expect(query().get('diagnostic')).toBeNull());
    expect(query().get('diagnosticRule')).toBeNull();
  }
  it.each(['request', 'attempt', 'requestsPage'])('clears diagnostic selection and filter when %s changes', key => proveDiagnosticReset(key, 'round'));
  it.each(['request', 'attempt', 'requestsPage'])('clears project diagnostic selection and filter when %s changes', key => proveDiagnosticReset(key, 'project'));
  it('clears project diagnostic selection and filter when the Round changes', async () => {
    mount(`&round=${ID}&stage=validate&view=diagnostics&request=${ID}&attempt=${ID}&diagnostic=synthetic-validator:timing:segment:1&diagnosticRule=${rules[1]!.id}`, 1, 'project',
      q => closedRoundsRead({ ...historyRound, status: 'closed' }, historicalRound)(q) ?? diagnosticRead(q));
    await waitFor(() => expect(text('합성 보호 진단 본문')).toBe(true));
    selectWorkspaceRound('2차 종료');
    await waitFor(() => expect(query().get('round')).toBe(B));
    expect(query().has('diagnostic') || query().has('diagnosticRule')).toBe(false);
    expect(text('합성 보호 진단 본문')).toBe(false);
  });
  it('never re-shows protected titles or bodies after a same-session offline tab reopen', async () => {
    let revoked = false;
    const network = (online: boolean) => act(() => window.dispatchEvent(new Event(online ? 'online' : 'offline')));
    try {
      const t = mount('&view=diagnostics&diagnostic=synthetic-validator:timing:segment:1', 1, 'round', q => {
        if (revoked && q.endpoint.startsWith('logLifecycle.diagnostic')) return ok(q.endpoint === 'logLifecycle.diagnostics' ? { ...diagnostics, access: 'no_permission', rows: [{ ...row, title: null }] } : null);
        return diagnosticRead(q);
      });
      await waitFor(() => expect(text('합성 보호 진단 본문')).toBe(true));
      activateRoundTab('결과·결함');
      revoked = true; network(false);
      const before = t.queries.filter(q => q.endpoint.startsWith('logLifecycle.diagnostic')).length;
      activateRoundTab('진단');
      await act(async () => { await settleQueries(); });
      expect(document.body.textContent).not.toContain('합성 보호 진단 본문');
      expect(document.body.textContent).not.toContain('합성 진단');
      expect(t.queries.filter(q => q.endpoint.startsWith('logLifecycle.diagnostic'))).toHaveLength(before);
      network(true);
      await waitFor(() => expect(text('본문 열람 권한 없음')).toBe(true));
      expect(document.body.textContent).not.toContain('합성 보호 진단 본문');
    } finally { network(true); }
  });
  it('never replays cached diagnostic list pages offline and fetches fresh data on reconnect', async () => {
    let revoked = false;
    const network = (online: boolean) => act(() => window.dispatchEvent(new Event(online ? 'online' : 'offline')));
    const listPageRow = (page: number, title: string | null) => ({ ...row, itemKey: `timing:segment:${page}`, title });
    try {
      const t = mount('&view=diagnostics', 1, 'round', q => {
        if (q.endpoint !== 'logLifecycle.diagnostics') return undefined;
        const page = Number((q.params as { page?: number }).page ?? 0);
        if (revoked) return ok({ ...diagnostics, access: 'no_permission', total: 30, rows: [listPageRow(page, null)] });
        return ok({ ...diagnostics, total: 30, rows: [listPageRow(page, `합성 목록 ${page}페이지`)] });
      });
      await waitFor(() => expect(text('합성 목록 0페이지')).toBe(true));
      const listSection = () => element('section[aria-label="진단 목록"]');
      click(button('다음', listSection()));
      await waitFor(() => expect(text('합성 목록 1페이지')).toBe(true));
      revoked = true; network(false);
      const before = t.queries.filter(q => q.endpoint === 'logLifecycle.diagnostics').length;
      click(button('이전', listSection()));
      await act(async () => { await settleQueries(); });
      expect(document.body.textContent).not.toContain('합성 목록 0페이지');
      expect(document.body.textContent).not.toContain('합성 목록 1페이지');
      expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnostics')).toHaveLength(before);
      network(true);
      await waitFor(() => expect(text('본문 열람 권한 없음')).toBe(true));
      expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnostics')).toHaveLength(before + 1);
      expect(document.body.textContent).not.toContain('합성 목록 0페이지');
      expect(document.body.textContent).not.toContain('합성 목록 1페이지');
    } finally { network(true); }
  });
  it('never replays cached table pages offline when returning to all tables and fetches fresh data on reconnect', async () => {
    let revoked = false;
    const network = (online: boolean) => act(() => window.dispatchEvent(new Event(online ? 'online' : 'offline')));
    const denied = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' } as ApiResponse<never>;
    const tableBase = { tableKey: 'timing', title: '합성 이벤트 간격', columns: [{ key: 'event', label: '보호 열 라벨', type: 'string' as const }], totalRows: 101 };
    try {
      const t = mount('&view=diagnostics&diagnostic=synthetic-validator:timing:segment:1', 1, 'round', q => {
        if (q.endpoint === 'logLifecycle.diagnostics') return ok(diagnostics);
        if (q.endpoint !== 'logLifecycle.diagnosticItem') return undefined;
        if (revoked) return denied;
        const p = q.params as { tableKey?: string; rowOffset?: number };
        const rowOffset = p.tableKey === 'timing' ? Number(p.rowOffset ?? 0) : 0;
        const cell = rowOffset === 100 ? '합성 표 2페이지 셀' : '합성 표 1페이지 셀';
        return ok({ item: { ...row, title: '합성 보호 항목 제목', explanation: '합성 보호 항목 설명', evidenceRefs: [], tables: [{ ...tableBase, rowOffset, rows: [{ event: cell }] }] } });
      });
      await waitFor(() => expect(text('합성 표 1페이지 셀')).toBe(true));
      click(button('다음', element('section[aria-label="합성 이벤트 간격"]')));
      await waitFor(() => expect(text('합성 표 2페이지 셀')).toBe(true));
      revoked = true; network(false);
      const before = t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem').length;
      click(button('전체 표 보기'));
      await act(async () => { await settleQueries(); });
      for (const leaked of ['합성 보호 항목 제목', '합성 보호 항목 설명', '보호 열 라벨', '합성 표 1페이지 셀', '합성 표 2페이지 셀']) {
        expect(document.body.textContent).not.toContain(leaked);
      }
      expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem')).toHaveLength(before);
      network(true);
      await waitFor(() => expect(text('본문 열람 권한 없음')).toBe(true));
      expect(t.queries.filter(q => q.endpoint === 'logLifecycle.diagnosticItem')).toHaveLength(before + 1);
      for (const leaked of ['합성 보호 항목 제목', '합성 보호 항목 설명', '보호 열 라벨', '합성 표 1페이지 셀', '합성 표 2페이지 셀']) {
        expect(document.body.textContent).not.toContain(leaked);
      }
    } finally { network(true); }
  });

});

describe('F-1 lifecycle page head', () => {
  it.each(['project', 'round', 'requests'])('renders one native page for %s', async route => {
    mount('', 1, route);
    await waitFor(() => expect(document.querySelectorAll('[data-platform-page]')).toHaveLength(1));
    const detailTitle = route === 'round' ? 'ETCH-300 · 3차' : 'ETCH-300 · 개발 건';
    await waitFor(() => expect(document.querySelector('h1')?.textContent).toContain(route === 'requests' ? '검증 요청' : detailTitle));
  });
  it('moves project editing into the management drawer and returns focus to its visible opener', async () => {
    mount('', 1, 'project');
    await waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('ETCH-300 · 개발 건'));
    const opener = button('개발 건 관리');
    act(() => { opener.focus(); opener.click(); });
    await waitFor(() => expect(button('개발 건 수정')).toBeTruthy());
    click(button('개발 건 수정'));
    await waitFor(() => expect(document.querySelector('[role="dialog"][aria-modal="false"]')).toBeTruthy());
    click(button('닫기', element('[role="dialog"][aria-modal="false"]')));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
  it('keeps cancellation in the management drawer when the open Round owns the forward move', async () => {
    mount('', 1, 'project', q => q.endpoint === 'logLifecycle.projectDetail'
      ? ok({ ...project, nextStages: ['beta', 'cancelled'] }) : undefined);
    await waitFor(() => expect(button('개발 건 관리')).toBeTruthy());
    click(button('개발 건 관리'));
    await waitFor(() => expect(button('개발 건 수정')).toBeTruthy());
    expect(button('개발 건 취소').disabled).toBe(false);
    expect(within(element('[role="dialog"]')).queryByRole('button', { name: '베타로 이동' })).toBeNull();
  });
  it('places counted filters in the table toolbar and restores focus on Escape', async () => {
    mount('&priority=2', 1, 'requests', q => q.endpoint === 'logLifecycle.queueStatus' ? ok({ runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: true }, serverAt: AT, immediateLimit: 2, withinWindow: false }) : undefined);
    await waitFor(() => expect(button('추가 필터 (1)')).toBeTruthy());
    const filters = button('추가 필터 (1)');
    expect(filters.closest('[data-table-page-controls]')).toBeTruthy();
    expect(document.body.textContent).toContain('시간대 밖');
    act(() => { filters.focus(); filters.click(); });
    await waitFor(() => expect(document.getElementById('requests-model')).toBeTruthy());
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await waitFor(() => expect(document.activeElement).toBe(filters));
  });
  it('preserves a single page and arrival focus after the actor revision remount', async () => {
    const host = mount('', 1, 'project');
    await waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('ETCH-300 · 개발 건'));
    // The initial load leaves focus alone: no heading ring or tooltip appears on entering the screen.
    expect(document.activeElement).toBe(document.body);
    host.switchSession();
    await waitFor(() => {
      expect(document.querySelectorAll('[data-platform-page]')).toHaveLength(1);
      expect(document.activeElement).toBe(document.querySelector('h1'));
    });
    // The programmatic focus move alone never opens the heading tooltip.
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });
});


describe('Round compact table toolbar (#2308)', () => {
  it('keeps scope in the native table controls, one live line, and Gate in the page header', async () => {
    mount();
    await waitFor(() => expect(document.querySelector('[role="table"][aria-label="규칙 결과"]')).toBeTruthy());
    const scope = element('[role="radiogroup"][aria-label="결과 범위"]');
    expect(scope.closest('[data-table-page-controls]')).toBeTruthy();
    expect(button('Gate 결정').closest('header')).toBeTruthy();
    expect(document.querySelector('h1')?.textContent).toBe('ETCH-300 · 3차');
    expect([...document.querySelectorAll('h2')].some(h => h.textContent === '규칙 결과' && !h.classList.contains('sr-only'))).toBe(false);
    expect(element('[data-testid="result-first-workbench"]').querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect([...document.querySelectorAll('[aria-live="polite"]')].filter(node => node.textContent?.trim())).toHaveLength(1);
  });
  it('returns from zero problem rows without losing native pageControls', async () => {
    const host = mount('', 1, 'round', q => q.endpoint === 'logLifecycle.ruleResults' && q.params.results ? ok({ rows: [], total: 0 }) : undefined);
    await waitFor(() => expect(button('전체 보기')).toBeTruthy());
    const controls = element('[data-table-page-controls]');
    click(button('전체 보기'));
    await waitFor(() => expect(host.queries.some(q => q.endpoint === 'logLifecycle.ruleResults' && !q.params.results)).toBe(true));
    await waitFor(() => expect(document.body.textContent).toContain('R-001'));
    expect(element('[data-table-page-controls]')).toBe(controls);
  });
});

it('warns on a malformed VF item URL before reading VF data', async () => {
  const host = mount('&request=' + ID + '&attempt=' + ID + '&vfItem=%2Fbad');
  await waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('로그 검증 항목'));
  expect(host.queries.some(q => q.endpoint === 'logLifecycle.vfReviewItems')).toBe(false);
  expect(document.querySelector('[data-testid="result-first-workbench"]')).toBeNull();
});

it('re-reads VF detail on reopen and removes decision reasons when access is denied', async () => {
  const reason = '합성 VF 결정 사유';
  const actor = { id: ID, displayName: '합성 검토자' };
  const decision = { decisionId: ID, choice: 'confirm', actor, version: 1, recordedAt: AT };
  const row = { itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', currentDecision: decision };
  const body = { verdictRevision: 'synthetic', counts: { all: 1, pending: 0, stale: 0, hold: 0, missing: 0 }, rows: [row], nextCursor: null, followups: { updateNeeded: false } };
  let revoked = false;
  const host = mount('&view=vf-review', 1, 'round', q => {
    if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
    if (!q.params.itemId) return ok({ ...body, selected: null });
    if (revoked) return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'synthetic' } as ApiResponse<never>;
    return ok({ ...body, selected: { ...row, ...vfReadOwner(q.params), reason, evidenceRefs: [], ruleResultIds: [], decisions: [{ ...decision, reason }] } });
  });
  await waitFor(() => expect(button('VF-001')).toBeTruthy());
  click(button('VF-001'));
  await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain(reason));
  click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
  await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  const detailReads = () => host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.itemId === 'VF-001').length;
  const network = (online: boolean) => act(() => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });
  revoked = true;
  network(false);
  try {
    click(button('VF-001'));
    await act(async () => { await settleQueries(); });
    expect(document.body.textContent).not.toContain(reason);
    expect(detailReads()).toBe(1);
    network(true);
    await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(document.body.textContent).not.toContain(reason);
    expect(detailReads()).toBe(2);
  } finally { network(true); }
});

it('re-reads the first VF page once when the next cursor expires', async () => {
  const body = { verdictRevision: 'synthetic', counts: { all: 26, pending: 0, stale: 0, hold: 0, missing: 0 }, rows: [], selected: null, nextCursor: 'second-page', followups: { updateNeeded: false } };
  const host = mount('&view=vf-review', 1, 'round', q => {
    if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
    return q.params.cursor ? { outcome: 'error', data: null, message: 'cursor_invalid', assessments: [], trust: null, correlationId: 'synthetic' } as ApiResponse<never> : ok(body);
  });
  const panel = () => element('[data-testid="vf-review-items"]');
  await waitFor(() => expect(button('다음', panel()).disabled).toBe(false));
  click(button('다음', panel()));
  await waitFor(() => expect(host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.limit === 25).map(q => q.params.cursor)).toEqual([undefined, 'second-page', undefined]));
  await waitFor(() => expect(panel().textContent).toContain('1페이지'));
});

it('names a refused VF summary in the summary button\'s place, in the language the reader switches to', async () => {
  const refused = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'refused' } as unknown as ApiResponse<never>;
  mount('', 1, 'round', q => q.endpoint === 'logLifecycle.vfReviewItems' ? refused : undefined);
  const summary = () => [...document.querySelectorAll('button')].find(node => /^(로그 검증|Log validation) · /.test(node.textContent ?? ''));
  await waitFor(() => expect(summary()?.textContent).toBe('로그 검증 · 권한 없음'));
  act(() => switchLanguage('en'));
  await waitFor(() => expect(summary()?.textContent).toBe('Log validation · no access'));
  // Pressed from the keyboard, it opens the VF tab and hands focus to that tab's trigger (the button itself leaves).
  act(() => { summary()!.focus(); summary()!.click(); });
  const vfTab = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(node => node.textContent?.startsWith('Log validation items'));
  await waitFor(() => expect(vfTab()?.getAttribute('aria-selected')).toBe('true'));
  expect(document.activeElement).toBe(vfTab());
  await waitFor(() => expect(document.body.textContent).toContain('You do not have access to this scope'));
});

it('keeps the VF page and offers a retry when the next page times out', async () => {
  const body = { verdictRevision: 'synthetic', counts: { all: 26, pending: 2, stale: 0, hold: 0, missing: 0 }, rows: [], selected: null, nextCursor: 'second-page', followups: { updateNeeded: false } };
  const host = mount('&view=vf-review', 1, 'round', q => {
    if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
    // The http adapter marks every client timeout retryable.
    return q.params.cursor ? { outcome: 'timeout', data: null, message: 'client_timeout', assessments: [], trust: null, correlationId: 'synthetic', recovery: { retryable: true } } as ApiResponse<never> : ok(body);
  });
  const panel = () => element('[data-testid="vf-review-items"]');
  await waitFor(() => expect(button('다음', panel()).disabled).toBe(false));
  click(button('다음', panel()));
  await waitFor(() => expect(document.querySelector('[role="tabpanel"][data-state="active"]')?.textContent).toContain('조회 시간이 초과되었습니다'));
  expect(button('다시 시도')).toBeTruthy();
  await act(async () => { await settleQueries(); });
  expect(host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.limit === 25).map(q => q.params.cursor)).toEqual([undefined, 'second-page']);
  expect(document.body.textContent).not.toContain('로그 검증 결정 필요 2');
});

// Review 2 (R1, R2): every VF read is a protected per-instance read. Each VF tab entry reads afresh and shows only its own
// answer; a refusal hides every VF surface until a read started after it answers.
describe('VF protected reads per instance (#3426 part a review 2)', () => {
  const network = (online: boolean) => act(() => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });
  const forbidden = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'synthetic' } as unknown as ApiResponse<never>;
  const decider = (n: number) => `합성 검토자 ${n}`;
  const vfRow = (n: number) => ({ itemId: `VF-${String(n).padStart(3, '0')}`, itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', stale: false, pending: false, previousDecision: null, currentDecision: { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: decider(n) }, version: 1, recordedAt: AT } });
  const counts = { all: 26, pending: 3, stale: 1, hold: 0, missing: 0 };
  const snapshot = (rows: unknown[], nextCursor: string | null = null) => ({ verdictRevision: 'synthetic-1', counts, rows, selected: null, nextCursor, followups: { updateNeeded: false } });
  const unpublished = { ...snapshot([]), verdictRevision: null, counts: { all: 0, pending: 0, stale: 0, hold: 0, missing: 0 } };
  const listReads = (host: ReturnType<typeof mount>) => host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && !q.params.itemId);
  const vfTab = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(n => n.textContent?.startsWith('로그 검증 항목'));
  const anyDecider = () => /합성 검토자/.test(document.body.textContent ?? '');
  const anyCount = () => /결정 필요 \d|Gate 결정과 별개/.test(document.body.textContent ?? '');

  it('reads the snapshot published after the default tab\'s summary read when the VF tab opens', async () => {
    let published = false;
    const host = mount('', 1, 'round', q => q.endpoint === 'logLifecycle.vfReviewItems' ? ok(published ? snapshot([vfRow(1)]) : unpublished) : undefined);
    await ready();
    await waitFor(() => expect(listReads(host).length).toBeGreaterThan(0));
    expect(vfTab()?.textContent).toBe('로그 검증 항목');
    const before = listReads(host).length;
    published = true;
    activateRoundTab('로그 검증 항목');
    await waitFor(() => expect(text(decider(1))).toBe(true));
    expect(listReads(host).length).toBeGreaterThan(before);
    expect(vfTab()?.textContent).toBe('로그 검증 항목3');
    expect(button('로그 검증 결정 필요 3 · 근거 변경 1')).toBeTruthy();
  });

  it('shows no decider name on VF tab entry once access is revoked after the summary read', async () => {
    let revoked = false;
    const host = mount('', 1, 'round', q => {
      if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
      return revoked ? forbidden : ok(snapshot([vfRow(1)]));
    });
    await ready();
    await waitFor(() => expect(button('로그 검증 결정 필요 3 · 근거 변경 1')).toBeTruthy());
    revoked = true;
    activateRoundTab('로그 검증 항목');
    expect(anyDecider()).toBe(false);
    await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(anyDecider()).toBe(false);
    expect(anyCount()).toBe(false);
    expect(vfTab()?.textContent).toBe('로그 검증 항목');
    // Withdrawn: leaving the tab sends no summary read and draws no count until the next VF tab entry.
    const withdrawnReads = listReads(host).length;
    activateRoundTab('결과·결함');
    await act(async () => { await settleQueries(); });
    expect(listReads(host)).toHaveLength(withdrawnReads);
    expect(anyCount()).toBe(false);
  });

  it('keeps a page-two detail refusal over every VF surface across Gate and an offline return, until a fresh read answers', async () => {
    let revoked = false;
    const host = mount('&view=vf-review', 1, 'round', q => {
      if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
      if (q.params.itemId) return revoked ? forbidden : ok({ ...snapshot([vfRow(26)]), selected: { ...vfRow(26), reason: '합성 사유', evidenceRefs: [], ruleResultIds: [], decisions: [] } });
      return ok(q.params.cursor ? snapshot([vfRow(26)]) : snapshot([vfRow(1)], 'second-page'));
    });
    const panel = () => element('[data-testid="vf-review-items"]');
    await waitFor(() => expect(text(decider(1))).toBe(true));
    click(button('다음', panel()));
    await waitFor(() => expect(text(decider(26))).toBe(true));
    revoked = true;
    click(button('VF-026'));
    await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(anyDecider()).toBe(false);
    expect(anyCount()).toBe(false);
    network(false);
    try {
      click(button('Gate 결정'));
      await act(async () => { await settleQueries(); });
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Gate 결정');
      expect(anyDecider()).toBe(false);
      expect(anyCount()).toBe(false);
      expect(vfTab()?.textContent).toBe('로그 검증 항목');
      const before = listReads(host).length;
      activateRoundTab('로그 검증 항목');
      await act(async () => { await settleQueries(); });
      expect(anyDecider()).toBe(false);
      expect(anyCount()).toBe(false);
      expect(vfTab()?.textContent).toBe('로그 검증 항목');
      network(true);
      await waitFor(() => expect(text(decider(1))).toBe(true));
      expect(listReads(host).length).toBeGreaterThan(before);
      expect(vfTab()?.textContent).toBe('로그 검증 항목3');
    } finally { network(true); }
  });

  it('never replays a cached VF page offline when paging back, and reads it afresh on reconnect', async () => {
    let revoked = false;
    const host = mount('&view=vf-review', 1, 'round', q => {
      if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
      if (revoked) return forbidden;
      return ok(q.params.cursor ? snapshot([vfRow(26)]) : snapshot([vfRow(1)], 'second-page'));
    });
    const panel = () => element('[data-testid="vf-review-items"]');
    await waitFor(() => expect(text(decider(1))).toBe(true));
    click(button('다음', panel()));
    await waitFor(() => expect(text(decider(26))).toBe(true));
    revoked = true;
    network(false);
    try {
      const before = listReads(host).length;
      click(button('이전', panel()));
      await act(async () => { await settleQueries(); });
      expect(anyDecider()).toBe(false);
      expect(anyCount()).toBe(false);
      expect(listReads(host)).toHaveLength(before);
      network(true);
      await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
      expect(listReads(host)).toHaveLength(before + 1);
      expect(anyDecider()).toBe(false);
      expect(anyCount()).toBe(false);
    } finally { network(true); }
  });
});

// #3728: the request list's 0-row state said «Round를 열고 요청을 등록해 주세요» above and «조건을 바꿔 다시 조회하세요» in the table, with or without a filter.
describe('validation requests: 0 rows (#3728)', () => {
  const buttonsNamed = (name: string) => [...document.querySelectorAll('button')].filter(node => node.textContent?.trim() === name);
  const screenRoot = () => element('[data-testid="log-validation-requests"]');
  /** Every element that states the 0-row guidance: the result area must say it once. */
  const guidance = (message: string) => [...screenRoot().querySelectorAll('[role="status"]')].filter(node => node.textContent === message);
  const filterButton = () => buttonsNamed('추가 필터 (0)');

  it('shows loading while querying, then one unfiltered message with no condition to change and no clear action; the filter control is never remounted', async () => {
    let release = () => {};
    const pending = new Promise<ApiResponse<never>>(resolve => { release = () => resolve(ok({ rows: [], total: 0 })); });
    mount('', 0, 'requests', q => (q.endpoint === 'logLifecycle.requests' ? pending : undefined) as unknown as ApiResponse<never> | undefined);
    expect(document.body.textContent).toContain('불러오는 중');
    expect(document.body.textContent).not.toContain('0건입니다');
    expect(filterButton()).toHaveLength(1);
    const filters = filterButton()[0]!;
    await act(async () => { release(); await settleQueries(); });
    await waitFor(() => expect(text('검증 실행 요청이 없습니다. 차수를 열고 요청을 등록해 주세요.')).toBe(true));
    expect(document.body.textContent).not.toContain('조건을 바꿔');
    expect(buttonsNamed('필터 해제')).toHaveLength(0);
    expect(guidance('검증 실행 요청이 없습니다. 차수를 열고 요청을 등록해 주세요.')).toHaveLength(1);
    // The guidance takes the whole action row, so the table's trace-number line wraps below it instead of floating beside it.
    expect(guidance('검증 실행 요청이 없습니다. 차수를 열고 요청을 등록해 주세요.')[0]!.parentElement!.className).toContain('w-full');
    // The same button node survives loading → 0 rows: an open filter popover would otherwise close and drop keyboard focus.
    expect(filterButton()[0]).toBe(filters);
    expect(filters.closest('[data-table-page-controls]')).toBeTruthy();
  });

  it('shows one filtered message with one clear action', async () => {
    mount('&state=failed', 0, 'requests');
    await waitFor(() => expect(text('조건에 맞는 검증 실행 요청이 없습니다. 필터를 변경하거나 해제해 주세요.')).toBe(true));
    expect(document.body.textContent).not.toContain('차수를 열고 요청을 등록해 주세요.');
    expect(document.body.textContent).not.toContain('조건을 바꿔');
    expect(buttonsNamed('필터 해제')).toHaveLength(1);
    expect(guidance('조건에 맞는 검증 실행 요청이 없습니다. 필터를 변경하거나 해제해 주세요.')).toHaveLength(1);
    expect(filterButton()).toHaveLength(1);
  });

  it('shows a failed read with the failure callout and none of the 0-row guidance, the filters staying', async () => {
    const failed = { outcome: 'error', data: null, message: 'read_failed', assessments: [], trust: null, correlationId: 'synthetic' } as ApiResponse<never>;
    mount('&state=failed', 0, 'requests', q => (q.endpoint === 'logLifecycle.requests' ? failed : undefined));
    await waitFor(() => expect(document.body.textContent).toContain('데이터를 불러오지 못했습니다'));
    expect(document.body.textContent).not.toContain('검증 실행 요청이 없습니다');
    expect(guidance('조건에 맞는 검증 실행 요청이 없습니다. 필터를 변경하거나 해제해 주세요.')).toHaveLength(0);
    expect(guidance('검증 실행 요청이 없습니다. 차수를 열고 요청을 등록해 주세요.')).toHaveLength(0);
    expect(buttonsNamed('필터 해제')).toHaveLength(0);
    expect(filterButton()).toHaveLength(1);
  });
});

// #3728: the menu label and the screen header read one bilingual name; the English header was Korean.
describe('screen names follow the menu label (#3728)', () => {
  const heading = () => document.querySelector('h1')?.textContent?.trim();
  const label = (id: string) => manifests.find(menu => menu.id === id)!.label;

  it.each([['models', 'log-models'], ['requests', 'log-validation-requests']] as const)('%s: the header is the menu label in Korean and in English', async (route, id) => {
    mount('', 0, route);
    await waitFor(() => expect(heading()).toBe(label(id).ko));
    act(() => root.unmount());
    root = createRoot(container);
    const english = memoryStorage();
    english.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', english);
    mount('', 0, route);
    await waitFor(() => expect(heading()).toBe(label(id).en));
  });

  it('names the invalid-key warning after the menu label in English', async () => {
    const english = memoryStorage();
    english.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', english);
    mount('&priority=9', 0, 'requests');
    await waitFor(() => expect(heading()).toBe(label('log-validation-requests').en));
  });

  it("names the Round crumb to its development project in the reader's language", async () => {
    mount();
    await ready();
    expect([...document.querySelectorAll('a')].some(node => node.textContent?.trim() === '개발 건')).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    const english = memoryStorage();
    english.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', english);
    mount();
    await ready();
    expect([...document.querySelectorAll('a')].some(node => node.textContent?.trim() === 'Development project')).toBe(true);
    expect([...document.querySelectorAll('a')].some(node => node.textContent?.trim() === '개발 건')).toBe(false);
  });
});

describe('workspace project lifetime and evidence', () => {
  const previewRef = `${B}#synthetic.log`;
  const projectedRound: RoundWorkspace['rounds'][number] = {
    id: ID, seq: 3, stage: 'alpha', status: 'closed', sampleCount: 1, validation: null, gateDecision: null,
    latestRequestCreatedAt: null, latestAttempt: null, latestOpinions: [], vfSnapshot: null, failureCount: 1, ruleChanges: null,
    roundLogFiles: { roundId: ID, seq: 3, rows: [{
      seq: 1, fileRef: previewRef, entryName: 'synthetic.log', attachmentId: B, contentSha256: 'a'.repeat(64),
      lineCount: 3, byteCount: 5, result: 'fail', deleted: false, change: null, firstFailure: { line: 2, ruleId: ID },
    }] },
  };
  const data: RoundWorkspace = {
    project: { ...project, softwareLabel: null, openRound: null }, materials: { rows: [] },
    rounds: [projectedRound, { ...projectedRound, id: B, seq: 2, roundLogFiles: { roundId: B, seq: 2, rows: [] } }],
  };
  const reply = (file: UploadFileInput): ActionResponse<UploadedFile> => ({
    outcome: 'ok', data: { id: B, name: file.name, size: 1, mimeType: 'application/zip' },
    fieldErrors: [], version: null, replayed: false, correlationId: 'upload',
  });
  const saved = { outcome: 'ok', data: {}, fieldErrors: [], version: null, replayed: false, correlationId: 'write' } as const;
  const respondOk = (write: ReturnType<typeof mount>['sent'][number]) => write.resolve({ ...saved, fieldErrors: [] });
  function pickFile(group: string, ...names: string[]) {
    const input = element(`[role="group"]:has(p[id$="-drop-title"])${group} input[type="file"]`);
    Object.defineProperty(input, 'files', { configurable: true, value: names.map(name => new File(['synthetic'], name)) });
    act(() => input.dispatchEvent(new Event('change', { bubbles: true })));
  }
  const logs = ':has(input[accept=".gz,.zip"])';
  const materials = ':has(input[accept*=".doc"])';
  const projected = (q: MenuQuery<Record<string, unknown>>) => q.endpoint === 'logLifecycle.roundWorkspace' ? ok(data) : undefined;

  it('selects the Round opened by this upload while an earlier Round is pinned', async () => {
    let opened = false;
    const t = mount('', 0, 'project', q => {
      if (q.endpoint === 'logLifecycle.roundLogInspect') return ok({ rows: [{ attachmentId: B, ok: true }] });
      if (q.endpoint === 'logLifecycle.roundWorkspace' && opened) return ok({
        ...data, project: { ...data.project, openRound: { id: ID, seq: 3 } },
        rounds: [{ ...projectedRound, status: 'open' }, data.rounds[1]],
      });
      return projected(q);
    }, { uploadFile: async file => reply(file) });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'synthetic.zip');
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundOpen'));
    selectWorkspaceRound('2차 종료');
    opened = true;
    await act(async () => t.sent[0]!.resolve({ ...saved, data: { roundId: ID, seq: 3 }, fieldErrors: [] }));
    await waitFor(() => expect(roundSelector()).toHaveTextContent('3차 열림'));
    expect(button('자동 검증 시작')).toBeEnabled();
    expect(query().get('round')).toBe(ID);
  });

  it('selects the closed Round from a same-key upload receipt while a later Round is open', async () => {
    const laterId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const laterRound = { ...projectedRound, id: laterId, seq: 4, status: 'open', roundLogFiles: { roundId: laterId, seq: 4, rows: [] } };
    let unknown = false;
    const t = mount('', 0, 'project', q => {
      if (q.endpoint === 'logLifecycle.roundLogInspect') return ok({ rows: [{ attachmentId: B, ok: true }] });
      if (q.endpoint === 'logLifecycle.roundWorkspace' && unknown) return ok({
        ...data, project: { ...data.project, openRound: { id: laterId, seq: 4 } }, rounds: [laterRound, ...data.rounds],
      });
      if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({ ...data, project: { ...data.project, nextRoundSeq: 3 } });
    }, { uploadFile: async file => reply(file) });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'synthetic.zip');
    await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.roundOpen', input: { expectedRoundSeq: 3 } }));
    unknown = true;
    await act(async () => t.sent[0]!.resolve({ ...saved, outcome: 'unknown', data: null, fieldErrors: [] }));
    await waitFor(() => expect(roundSelector()).toHaveTextContent('다음 로그 올리기'));
    click(button('계속'));
    await waitFor(() => expect(t.sent[1]?.request).toEqual(t.sent[0]?.request));
    await act(async () => t.sent[1]!.resolve({ ...saved, replayed: true, data: { roundId: ID, seq: 3 }, fieldErrors: [] }));
    await waitFor(() => expect(roundSelector()).toHaveTextContent('3차 종료'));
    expect(query().get('round')).toBe(ID);
  });

  it('accepts an uppercase UUID on the workspace and management paths', async () => {
    const t = mount('', 0, 'project', projected, { projectId: ID.toUpperCase() });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    click(button('개발 건 관리'));
    await waitFor(() => expect(button('베타로 이동')).toBeTruthy());
    click(button('베타로 이동'));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('베타로 이동'));
    expect(t.queries.filter(q => q.params.projectId).every(q => q.params.projectId === ID)).toBe(true);
  });

  it('keeps an in-flight archive while viewing an older Round and refreshing after a material link', async () => {
    let archive: { signal: AbortSignal; finish(): void } | undefined;
    const t = mount('', 0, 'project', q => projected(q) ?? (q.endpoint === 'logLifecycle.roundLogInspect'
      ? ok({ rows: [{ attachmentId: B, ok: true }, { attachmentId: ID, ok: true }] }) : undefined), {
      uploadFile: (file, signal) => {
        if (file.name === 'first.zip' && signal) {
          return new Promise(resolve => { archive = { signal, finish: () => resolve(reply(file)) }; });
        }
        const stored = reply(file);
        return Promise.resolve(file.name === 'second.zip' && stored.data
          ? { ...stored, data: { ...stored.data, id: ID } }
          : stored);
      },
    });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    expect(roundSelector()).toHaveTextContent('다음 로그 올리기');
    const logPicker = element('input[accept=".gz,.zip"]');
    pickFile(logs, 'first.zip', 'second.zip');
    await waitFor(() => expect(archive).toBeDefined());
    selectWorkspaceRound('2차 종료');
    expect(roundSelector()).toHaveTextContent('2차 종료');
    expect(element('input[accept=".gz,.zip"]')).toBe(logPicker);
    expect(archive?.signal.aborted).toBe(false);
    pickFile(materials, 'synthetic.pdf');
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.projectMaterialAttach'));
    await act(async () => respondOk(t.sent[0]!));
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace').length).toBeGreaterThan(1));
    expect(archive?.signal.aborted).toBe(false);
    expect(roundSelector()).toHaveTextContent('2차 종료');
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.roundLogInspect')).toBe(false);
    await act(async () => archive?.finish());
    await waitFor(() => expect(t.sent[1]?.request).toMatchObject({ action: 'logLifecycle.roundOpen', input: { projectId: ID, logUploads: { attachmentIds: [B, ID] } } }));
    expect(t.queries.find(q => q.endpoint === 'logLifecycle.roundLogInspect')?.params).toEqual({ attachmentIds: [B, ID] });
    await act(async () => respondOk(t.sent[1]!));
  });

  it.each([
    ['filtered earlier rounds', { ...data, project: { ...data.project, nextRoundSeq: 5 }, rounds: [{ ...projectedRound, seq: 4 }] }, 'ko', '파일 검사를 통과하면 5차를 열 수 있습니다.'],
    ['all earlier rounds hidden', { ...data, project: { ...data.project, nextRoundSeq: 3 }, rounds: [] }, 'ko', '파일 검사를 통과하면 3차를 열 수 있습니다.'],
    ['unavailable nextRoundSeq (null)', { ...data, project: { ...data.project, nextRoundSeq: null } }, 'ko', '파일 검사를 통과하면 다음 차수를 열 수 있습니다.'],
    ['omitted nextRoundSeq in English', { ...data, project: { ...project, softwareLabel: null, openRound: null } }, 'en', 'The next Round can open if the files pass inspection.'],
  ] as const)('shows the authoritative or unnumbered round hint for %s', async (_label, workspaceData, lang, expected) => {
    if (lang === 'en') {
      const english = memoryStorage();
      english.setItem('platform:lang', 'en');
      vi.stubGlobal('localStorage', english);
    }
    mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? ok(workspaceData) : undefined, {
      uploadFile: () => new Promise(() => {}),
    });
    await waitFor(() => expect(document.querySelector('input[accept=".gz,.zip"]')).toBeTruthy());
    pickFile(logs, 'first.zip');
    await waitFor(() => expect(document.body.textContent).toContain(expected));
  });

  it('conceals a pending workspace and cancels its active upload on loss of project visibility', async () => {
    let denyRefresh: ((value: ApiResponse<never>) => void) | undefined;
    let refresh = false;
    let signal: AbortSignal | undefined;
    const t = mount('', 0, 'project', q => {
      if (q.endpoint !== 'logLifecycle.roundWorkspace') return undefined;
      return refresh ? new Promise(resolve => { denyRefresh = resolve; }) : ok(data);
    }, { uploadFile: (file, activeSignal) => {
      if (file.name.endsWith('.zip')) {
        signal = activeSignal;
        return new Promise(() => {});
      }
      return Promise.resolve(reply(file));
    } });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    selectWorkspaceRound('3차 종료');
    await waitFor(() => expect(button('synthetic.log')).toBeTruthy());
    selectWorkspaceRound('다음 로그 올리기');
    pickFile(logs, 'synthetic.zip');
    pickFile(materials, 'synthetic.pdf');
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.projectMaterialAttach'));
    refresh = true;
    await act(async () => respondOk(t.sent[0]!));
    await waitFor(() => expect(denyRefresh).toBeDefined());
    expect(document.body.textContent).not.toContain('synthetic.log');
    expect(signal?.aborted).toBe(false);
    await act(async () => denyRefresh?.(ok(null)));
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });

  it('never opens a Round for a rejected selection or inspection and accepts a replacement after cancellation', async () => {
    let inspectionAccepted = false;
    const t = mount('', 0, 'project', q => projected(q) ?? (q.endpoint === 'logLifecycle.roundLogInspect'
      ? ok({ rows: [{ attachmentId: B, ...(inspectionAccepted ? { ok: true } : { ok: false, error: { code: 'invalid_archive' } }) }] }) : undefined), {
      uploadFile: (file) => file.name === 'cancel.zip' ? new Promise(() => {}) : Promise.resolve(reply(file)),
    });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'synthetic.zip', 'refused.txt');
    const count = '2개 중 1개 올림 · 대기 0 · 실패 1';
    const notice = await within(document.body).findByText(count, { exact: false, selector: 'p:not([role])' });
    expect(notice).toBeVisible();
    expect(notice.closest('.sr-only')).toBeNull();
    expect(notice.compareDocumentPosition(element('li:has([title="refused.txt"])'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(document.body).getAllByRole('status').filter(status => status.textContent?.includes(count))).toHaveLength(1);
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.roundLogInspect')).toBe(false);
    expect(t.sent).toHaveLength(0);

    click(element('li:has([title="refused.txt"]) button[aria-label="목록에서 지우기"]'));
    const rejected = 'li:has([title="synthetic.zip"])';
    await waitFor(() => expect(element(rejected).textContent).toContain('압축 파일 거절'));
    expect(t.sent).toHaveLength(0);
    click(element(`${rejected} button[aria-label="목록에서 지우기"]`));
    pickFile(logs, 'cancel.zip');
    await waitFor(() => expect(button('올리기 취소')).toBeTruthy());
    click(button('올리기 취소'));
    inspectionAccepted = true;
    pickFile(logs, 'replacement.zip');
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundOpen'));
    await act(async () => respondOk(t.sent[0]!));
  });

  it.each(['remove', 'replace', 'cancel'] as const)('retains 23 stored workspace files and handles %s', async recovery => {
    const names = Array.from({ length: 24 }, (_, index) => `log-${index + 1}.zip`);
    const ids = names.map((_, index) => `abcd0000-1111-4000-8000-${String(index + 1).padStart(12, '0')}`);
    const refused = 'bad.zip';
    const uploadFile = vi.fn(async (file: UploadFileInput): Promise<ActionResponse<UploadedFile>> => file.name === refused
      ? { ...reply(file), outcome: 'invalid', data: null, fieldErrors: [{ path: ['file'], code: 'invalid_archive' }] }
      : { ...reply(file), data: { ...reply(file).data!, id: ids[names.indexOf(file.name)]! } });
    const t = mount('', 0, 'project', q => projected(q) ?? (q.endpoint === 'logLifecycle.roundLogInspect'
      ? ok({ rows: (q.params.attachmentIds as string[]).map(attachmentId => ({ attachmentId, ok: true })) }) : undefined), { uploadFile });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, ...names.slice(0, 23), refused);
    await waitFor(() => expect(document.body.textContent).toContain('24개 중 23개 올림 · 대기 0 · 실패 1'));
    expect(uploadFile).toHaveBeenCalledTimes(24);
    expect(t.sent).toHaveLength(0);
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.roundLogInspect')).toBe(false);
    const selector = 'li:has([title="bad.zip"])';
    if (recovery === 'cancel') {
      click(button('올리기 취소'));
      expect(document.body.textContent).toContain('이미 올라간 파일 23개');
      expect(t.sent).toHaveLength(0);
      expect(document.querySelector(selector)).toBeNull();
      return;
    }
    if (recovery === 'remove') click(element(`${selector} button[aria-label="목록에서 지우기"]`));
    else {
      click(button('다른 파일 선택', element(selector)));
      pickFile(logs, refused);
      await waitFor(() => expect(document.body.textContent).toContain('24개 중 23개 올림 · 대기 0 · 실패 1'));
      expect(t.sent).toHaveLength(0);
      click(button('다른 파일 선택', element(selector)));
      pickFile(logs, names[23]!);
    }
    await waitFor(() => expect(t.sent[0]?.request).toMatchObject({
      action: 'logLifecycle.roundOpen',
      input: { logUploads: { attachmentIds: ids.slice(0, recovery === 'remove' ? 23 : 24) } },
    }));
    expect(uploadFile).toHaveBeenCalledTimes(recovery === 'remove' ? 24 : 26);
    await act(async () => respondOk(t.sent[0]!));
  });

  it('keeps both rejected rows after relogin is requested and clears the batch on session change', async () => {
    const t = mount('', 0, 'project', projected, {
      uploadFile: async file => ({ ...reply(file), outcome: 'unknown', data: null, message: 'upload_relogin_required' }),
    });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'first.zip', 'second.zip');
    await waitFor(() => expect(document.body.textContent).toContain('2개 중 0개 올림 · 대기 0 · 실패 2'));
    const remove = (name: string) => click(element(`li:has([title="${name}"]) button[aria-label="목록에서 지우기"]`));
    remove('first.zip');
    expect(document.body.textContent).toContain('1개 중 0개 올림 · 대기 0 · 실패 1');
    remove('second.zip');
    expect(t.sent).toHaveLength(0);
    pickFile(logs, 'next.zip');
    await waitFor(() => expect(document.body.textContent).toContain('다시 로그인한 뒤'));
    t.switchSession();
    await waitFor(() => expect(roundSelector()).toBeVisible());
    expect(document.querySelector('[title="next.zip"]')).toBeNull();
    expect(t.sent).toHaveLength(0);
  });

  it('keeps the forecast conditional when the server refuses to open the Round', async () => {
    const t = mount('', 0, 'project', q => projected(q) ?? (q.endpoint === 'logLifecycle.roundLogInspect'
      ? ok({ rows: [{ attachmentId: B, ok: true }] }) : undefined), { uploadFile: async file => reply(file) });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'synthetic.zip');
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundOpen'));
    await act(async () => t.sent[0]!.resolve({ ...saved, outcome: 'conflict', data: null, fieldErrors: [{ path: ['projectId'], code: 'open_round_exists' }] }));
    await waitFor(() => expect(button('선택한 파일 모두 지우기')).toBeTruthy());
    expect(document.body.textContent).toContain('이미 열린 차수가 있어 새 차수를 열 수 없습니다.');
    expect(document.body.textContent).not.toContain('차수를 열었습니다.');
    click(button('계속'));
    await waitFor(() => expect(t.sent[1]?.request.input).toEqual(t.sent[0]?.request.input));
    await act(async () => respondOk(t.sent[1]!));
  });

  it('keeps the received log table in natural file order with stable ties', async () => {
    const names = ['capture-10.log', 'capture-02.log', 'capture-2.log', 'capture-1.log'];
    const roundLogFiles = { ...projectedRound.roundLogFiles, rows: names.map((entryName, index) => ({
      ...projectedRound.roundLogFiles.rows[0]!, seq: index + 1, entryName, fileRef: `${B}#${entryName}`,
    })) };
    mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace'
      ? ok({ ...data, rounds: [{ ...projectedRound, roundLogFiles }] }) : undefined);
    await waitFor(() => expect(roundSelector()).toBeVisible());
    selectWorkspaceRound('3차 종료');
    await waitFor(() => expect(button(names[0]!)).toBeTruthy());
    const ordered = [names[3]!, names[1]!, names[2]!, names[0]!].map(name => button(name));
    for (const [index, cell] of ordered.slice(1).entries()) {
      expect(ordered[index]!.compareDocumentPosition(cell)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it.each(['remove', 'replace'] as const)('recovers a stored archive beyond the Round budget by %s', async repair => {
    const names = Array.from({ length: 11 }, (_, index) => `budget-${index}.zip`);
    const ids = names.map((_, index) => `abcd0000-1111-4000-8000-${String(index + 1).padStart(12, '0')}`);
    const replacement = 'smaller.zip';
    const uploadFile = vi.fn(async (file: UploadFileInput) => ({
      ...reply(file), data: { ...reply(file).data!, id: ids[names.indexOf(file.name)] ?? B },
    }));
    const t = mount('', 0, 'project', q => {
      if (q.endpoint !== 'logLifecycle.roundLogInspect') return projected(q);
      const selected = q.params.attachmentIds as string[];
      const rows = selected.map(id => {
        const index = ids.indexOf(id);
        const count = id === B ? 1 : index === 9 ? 99 : 100;
        return { ...roundLogUpload(id, names[index] ?? replacement, 'a'.repeat(64), { files: count, bytes: count, inflatedBytes: count },
          Array.from({ length: count }, (_, index) => ({ name: `entry-${index + 1}.log`, sha256: 'b'.repeat(64), lineCount: 1, inflatedBytes: 1, order: index + 1 }))), ok: true, error: null } as const;
      });
      const cutoff = roundLogBudgetCutoff(rows.map(row => row.totals));
      return ok({ rows: rows.map((row, index) => index >= cutoff ? roundLogRefusal(row.attachmentId, index, 'log_total_too_large') : row) });
    }, { uploadFile });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, ...names);
    const row = `li:has([title="${names[10]}"])`;
    await waitFor(() => expect(document.querySelector(row)?.textContent).toContain('차수 로그 한도 초과'));
    expect(t.sent).toHaveLength(0);
    if (repair === 'remove') click(element(`${row} button[aria-label="목록에서 지우기"]`));
    else {
      click(button('다른 파일 선택', element(row)));
      pickFile(logs, replacement);
      expect(uploadFile.mock.calls.at(-1)?.[0].idempotencyKey).not.toBe(uploadFile.mock.calls[10]?.[0].idempotencyKey);
    }
    const clean = repair === 'remove' ? ids.slice(0, 10) : [...ids.slice(0, 10), B];
    await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.roundOpen', input: { logUploads: { attachmentIds: clean } } }));
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundLogInspect').map(q => q.params.attachmentIds)).toEqual([ids, clean]);
    expect(uploadFile).toHaveBeenCalledTimes(repair === 'remove' ? 11 : 12);
    expect(t.sent).toHaveLength(1);
    await act(async () => respondOk(t.sent[0]!));
  });

  it.each(['before', 'during'] as const)('holds stored receipts when an open Round appears %s recovered inspection', async timing => {
    let visibleOpen = false;
    let finishInspection: ((result: ApiResponse<never>) => void) | undefined;
    const clean = ok({ rows: [{ attachmentId: B, ok: true }] });
    const uploadFile = vi.fn(async (file: UploadFileInput) => reply(file));
    const t = mount('', 0, 'project', q => {
      if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
        ...data, project: { ...data.project, openRound: visibleOpen ? { id: ID, seq: 3 } : null },
      });
      if (q.endpoint === 'logLifecycle.roundLogInspect') {
        if (timing === 'during' && !finishInspection) return new Promise(resolve => { finishInspection = resolve; });
        return clean;
      }
    }, { uploadFile });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'kept.zip', 'bad.txt');
    const remove = 'li:has([title="bad.txt"]) button[aria-label="목록에서 지우기"]';
    await waitFor(() => expect(element(remove)).toBeTruthy());

    async function refresh(expectedOpen: boolean, index: number) {
      visibleOpen = expectedOpen;
      pickFile(materials, `refresh-${index}.pdf`);
      await waitFor(() => expect(t.sent[index]?.request.action).toBe('logLifecycle.projectMaterialAttach'));
      await act(async () => respondOk(t.sent[index]!));
      await waitFor(() => expect(button('파일 선택', element(`[role="group"]${logs}`)).disabled).toBe(expectedOpen));
    }
    if (timing === 'before') {
      await refresh(true, 0);
      click(element(remove));
      expect(t.queries.some(q => q.endpoint === 'logLifecycle.roundLogInspect')).toBe(false);
    } else {
      click(element(remove));
      await waitFor(() => expect(finishInspection).toBeDefined());
      await refresh(true, 0);
      await act(async () => finishInspection?.(clean));
    }
    await waitFor(() => expect(button('계속').disabled).toBe(true));
    expect(t.sent).toHaveLength(1);
    await refresh(false, 1);
    click(button('계속'));
    await waitFor(() => expect(t.sent[2]?.request).toMatchObject({ action: 'logLifecycle.roundOpen', input: { logUploads: { attachmentIds: [B] } } }));
    expect(uploadFile.mock.calls.filter(([file]) => file.name === 'kept.zip')).toHaveLength(1);
    await act(async () => respondOk(t.sent[2]!));
  });

  it('holds numbered logs when another user opens and closes their destination during inspection', async () => {
    const competingRoundId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    let inspected: (() => void) | undefined;
    let competitorClosed = false;
    const uploadFile = vi.fn(async (file: UploadFileInput) => reply(file));
    const t = mount('&stage=logs', 0, 'project', q => {
      if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
        ...data, project: { ...data.project, nextRoundSeq: competitorClosed ? 5 : 4 },
        rounds: competitorClosed ? [{ ...projectedRound, id: competingRoundId, seq: 4,
          roundLogFiles: { roundId: competingRoundId, seq: 4, rows: [] } }, ...data.rounds] : data.rounds,
      });
      if (q.endpoint === 'logLifecycle.roundLogInspect') {
        const result = ok({ rows: [{ attachmentId: B, ok: true }] });
        return inspected ? result : new Promise(resolve => { inspected = () => resolve(result); });
      }
    }, { uploadFile });
    await waitFor(() => expect(roundSelector()).toHaveTextContent('4차 로그 올리기'));
    pickFile(logs, 'kept.zip');
    await waitFor(() => expect(inspected).toBeDefined());
    competitorClosed = true;
    await act(async () => inspected?.());
    await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.roundOpen',
      input: { projectId: ID, expectedRoundSeq: 4, logUploads: { attachmentIds: [B] } } }));
    await act(async () => t.sent[0]!.resolve({ ...saved, outcome: 'invalid', data: null,
      fieldErrors: [{ path: ['expectedRoundSeq'], code: 'round_seq_changed' }] }));

    await waitFor(() => expect(roundSelector()).toHaveTextContent('5차 로그 올리기'));
    expect(button('계속')).toBeDisabled();
    expect(container).toHaveTextContent('그사이 차수가 바뀌었습니다.');
    expect(container).toHaveTextContent('로그를 올릴 차수를 다시 선택하세요.');
    act(() => switchLanguage('en'));
    expect(container).toHaveTextContent('The Round changed in the meantime.');
    expect(container).toHaveTextContent('Choose the destination Round again.');
    act(() => switchLanguage('ko'));
    expect(t.sent).toHaveLength(1);
    click(button('5차 선택'));
    expect(t.sent).toHaveLength(1);
    click(button('계속'));
    await waitFor(() => expect(t.sent[1]?.request).toMatchObject({ action: 'logLifecycle.roundOpen',
      input: { projectId: ID, expectedRoundSeq: 5, logUploads: { attachmentIds: [B] } } }));
    expect(t.sent[1]?.request.idempotencyKey).not.toBe(t.sent[0]?.request.idempotencyKey);
    expect(uploadFile).toHaveBeenCalledOnce();
  });

  it('keeps the batch on its chosen number when a workspace reread finishes during upload', async () => {
    let finishArchive: (() => void) | undefined;
    let fresh = false;
    const t = mount('&stage=logs', 0, 'project', q => {
      if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({ ...data, project: { ...data.project, nextRoundSeq: fresh ? 5 : 4 } });
      if (q.endpoint === 'logLifecycle.roundLogInspect') return ok({ rows: [{ attachmentId: B, ok: true }] });
    }, { uploadFile: file => file.name.endsWith('.zip')
      ? new Promise(resolve => { finishArchive = () => resolve(reply(file)); })
      : Promise.resolve(reply(file)) });
    await waitFor(() => expect(roundSelector()).toHaveTextContent('4차 로그 올리기'));
    pickFile(logs, 'kept.zip');
    await waitFor(() => expect(finishArchive).toBeDefined());
    pickFile(materials, 'refresh.pdf');
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.projectMaterialAttach'));
    fresh = true;
    await act(async () => respondOk(t.sent[0]!));
    await waitFor(() => expect(roundSelector()).toHaveTextContent('5차 로그 올리기'));
    await act(async () => finishArchive?.());
    await waitFor(() => expect(t.sent[1]?.request).toMatchObject({ action: 'logLifecycle.roundOpen', input: { expectedRoundSeq: 4 } }));
  });

  it('explains why a hidden open Round blocks upload without naming it', async () => {
    const t = mount('&stage=logs', 0, 'project', q => {
      if (q.endpoint === 'logLifecycle.roundLogInspect') return ok({ rows: [{ attachmentId: B, ok: true }] });
      return projected(q);
    }, { uploadFile: async file => reply(file) });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'kept.zip');
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundOpen'));
    await act(async () => t.sent[0]!.resolve({ ...saved, outcome: 'invalid', data: null,
      fieldErrors: [{ path: ['projectId'], code: 'open_round_exists' }] }));
    await waitFor(() => expect(container).toHaveTextContent('이미 열린 차수가 있어 새 차수를 열 수 없습니다.'));
    act(() => switchLanguage('en'));
    expect(container).toHaveTextContent('A Round is already open, so a new Round cannot open.');
  });

  it.each(['Round details', 'inline history', 'kickoff shortcut'] as const)(
    'refreshes a concurrent-open refusal and keeps uploaded logs while closing through %s', async entry => {
      let roundState: 'absent' | 'open' | 'closed' = 'absent';
      const uploadFile = vi.fn(async (file: UploadFileInput) => reply(file));
      const t = mount('', 0, 'project', q => {
        if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
          ...data,
          project: { ...data.project, stage: entry === 'kickoff shortcut' && roundState === 'open' ? 'registered' : 'alpha',
            openRound: roundState === 'open' ? { id: ID, seq: round.seq } : null },
          materials: { rows: [{ id: B, name: 'spec.pdf', sizeBytes: 1, mimeType: 'application/pdf', uploadedByActorId: ID, linkedAt: AT }] },
          rounds: [{ ...projectedRound, id: ID, seq: round.seq, status: roundState === 'open' ? 'open' : 'closed',
            roundLogFiles: { roundId: ID, seq: round.seq, rows: [] } }],
        });
        if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
        if (q.endpoint === 'logLifecycle.roundLogInspect') return ok({ rows: [{ attachmentId: B, ok: true }] });
      }, { uploadFile });
      const upload = () => button('파일 선택', element(`[role="group"]${logs}`));
      await waitFor(() => expect(upload().disabled).toBe(false));
      pickFile(logs, 'kept.zip');
      await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundOpen'));
      roundState = 'open';
      await act(async () => t.sent[0]!.resolve({ ...saved, outcome: 'invalid', data: null,
        fieldErrors: [{ path: ['projectId'], code: 'open_round_exists' }] }));
      await waitFor(() => {
        expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(2);
        expect(button('계속').disabled).toBe(true);
      });

      switch (entry) {
        case 'Round details': click(button('차수 상세')); break;
        case 'inline history': click(button('자동 검증')); break;
        case 'kickoff shortcut':
          click(button('3차 Gate 열기'));
          await waitFor(() => expect(query().get('view')).toBe('gate'));
          click(button('자동 검증'));
          break;
      }
      expect(location.pathname).toBe(`/logDev/log-model-project/${ID}`);
      await waitFor(() => expect(workspaceRoundTab('설정·이력').closest('[hidden]')).toBeNull());
      fireEvent.mouseDown(workspaceRoundTab('설정·이력'), { button: 0 });
      await waitFor(() => expect(button('차수 종료').closest('[hidden]')).toBeNull());
      click(button('차수 종료'));
      // The confirmation requires fresh proof of the open Round.
      const confirm = button('차수 종료', element('[role="dialog"]'));
      await waitFor(() => expect(confirm).toBeEnabled());
      click(confirm);
      await waitFor(() => expect(t.sent[1]?.request).toMatchObject({ action: 'logLifecycle.roundClose', input: { id: ID } }));
      roundState = 'closed';
      await act(async () => respondOk(t.sent[1]!));

      await waitFor(() => expect(button('계속').disabled).toBe(false));
      selectWorkspaceRound('다음 로그 올리기');
      click(button('계속'));
      await waitFor(() => expect(t.sent[2]?.request).toMatchObject({ action: 'logLifecycle.roundOpen', input: t.sent[0]?.request.input }));
      expect(t.sent[2]?.request.idempotencyKey).not.toBe(t.sent[0]?.request.idempotencyKey);
      expect(uploadFile).toHaveBeenCalledOnce();
      expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundLogInspect').map(q => q.params.attachmentIds)).toEqual([[B], [B]]);
      await act(async () => respondOk(t.sent[2]!));
    },
  );

  it.each(['inspection', 'write', 'cancelled write'] as const)('continues a held %s with the same stored receipt', async failure => {
    let inspections = 0;
    let visibleOpen = false;
    let refreshedOpen = false;
    const uploadFile = vi.fn(async (file: UploadFileInput) => reply(file));
    const t = mount('', 0, 'project', q => {
      if (q.endpoint === 'logLifecycle.roundWorkspace' && visibleOpen) {
        refreshedOpen = true;
        return ok({ ...data, project: { ...data.project, stage: failure === 'cancelled write' ? 'cancelled' : data.project.stage, openRound: { id: ID, seq: 3 } } });
      }
      if (q.endpoint !== 'logLifecycle.roundLogInspect') return projected(q);
      inspections += 1;
      if (failure === 'inspection' && inspections === 1) return ok(null);
      return ok({ rows: [{ attachmentId: B, ok: true }] });
    }, { uploadFile });
    await waitFor(() => expect(roundSelector()).toBeVisible());
    pickFile(logs, 'kept.zip');
    if (failure !== 'inspection') {
      await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundOpen'));
      visibleOpen = true;
      await act(async () => t.sent[0]!.resolve({ ...saved, outcome: 'unknown', data: null }));
      await waitFor(() => expect(refreshedOpen).toBe(true));
    }
    await waitFor(() => expect(button('계속').disabled).toBe(false));
    const firstWrite = t.sent[0]?.request;
    click(button('계속'));
    await waitFor(() => expect(t.sent.at(-1)?.request).toMatchObject({ action: 'logLifecycle.roundOpen', input: { logUploads: { attachmentIds: [B] } } }));
    expect(t.sent).toHaveLength(failure === 'inspection' ? 1 : 2);
    if (firstWrite) expect(t.sent[1]?.request).toMatchObject({ idempotencyKey: firstWrite.idempotencyKey, input: firstWrite.input });
    expect(inspections).toBe(failure === 'inspection' ? 2 : 1);
    expect(uploadFile).toHaveBeenCalledTimes(1);
    await act(async () => respondOk(t.sent.at(-1)!));
    if (failure === 'cancelled write') await waitFor(() => expect(button('파일 선택', element(`[role="group"]${logs}`)).disabled).toBe(true));
  });

  it('shows the active run, its last completed verdict and pending review while running owns the action', async () => {
    const active = { ...projectedRound, status: 'open', validation: 'claimed', latestRequestCreatedAt: AT,
      latestAttempt: { id: ID, outcome: 'running', verdict: null, workerKind: null, workerName: null,
        executorVersion: null, startedAt: AT, endedAt: null },
      latestCompletedVerdict: 'fail',
      vfSnapshot: { requestId: ID, attemptId: B, verdictRevision: '1', itemCount: 7, pendingCount: 7, recordedAt: AT } };
    mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace'
      ? ok({ ...data, project: { ...data.project, openRound: { id: ID, seq: 3 } }, rounds: [active] }) : undefined);
    await waitFor(() => expect(text('검증이 끝나면 결과가 여기 나옵니다.')).toBe(true));
    const progress = element('[aria-label="작업 진행"]');
    expect(progress.textContent).toContain('실행 중');
    expect(progress.textContent).toContain('완료 시도 판정: 실패');
    expect(progress.textContent).toContain('남은 7건');
  });

  it('explains the server’s blocked Gate in the workspace before a VF snapshot exists', async () => {
    const active = { ...projectedRound, status: 'open', validation: 'pass',
      latestAttempt: { id: ID, outcome: 'succeeded', verdict: 'pass', workerKind: null, workerName: null,
        executorVersion: null, startedAt: AT, endedAt: AT } };
    mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? ok({
      project: { ...data.project, openRound: { id: ID, seq: 3 },
        gateAvailability: { allowed: false, reasons: ['round_stage_mismatch'] } },
      materials: { rows: [{ id: B, name: 'synthetic.pdf', sizeBytes: 1, mimeType: 'application/pdf', uploadedByActorId: ID, linkedAt: AT }] },
      rounds: [active],
    }) : undefined);
    await waitFor(() => expect(button('Gate').getAttribute('aria-pressed')).toBe('true'));
    expect(document.body.textContent).toContain('현재 단계가 다릅니다.');
    expect(element('[aria-label="작업 진행"]').textContent).toContain('Gate 결정 불가');
  });

  it('shows the recorded Gate as complete even without a VF snapshot', async () => {
    const active = { ...projectedRound, status: 'open', validation: 'pass', gateDecision: 'approved',
      latestAttempt: { id: ID, outcome: 'succeeded', verdict: 'pass', workerKind: null, workerName: null,
        executorVersion: null, startedAt: AT, endedAt: AT } };
    mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? ok({
      project: { ...data.project, openRound: { id: ID, seq: 3 },
        gateAvailability: { allowed: false, reasons: ['round_stage_mismatch'] } },
      materials: { rows: [{ id: B, name: 'synthetic.pdf', sizeBytes: 1, mimeType: 'application/pdf', uploadedByActorId: ID, linkedAt: AT }] },
      rounds: [active],
    }) : undefined);
    await waitFor(() => expect(element('[aria-label="작업 진행"]').textContent).toContain('Gate승인'));
    expect(button('결과 정리').getAttribute('aria-pressed')).toBe('true');
  });

  it('marks and scrolls to the exact failure line while keeping the surrounding excerpt', async () => {
    mount('', 0, 'project', q => projected(q) ?? (q.endpoint === 'logLifecycle.roundLogEntryPreview'
      ? ok({ fileRef: previewRef, sha256: 'a'.repeat(64), lineCount: 3, nextFrom: null,
        rows: [{ row: 1, cells: ['before'] }, { row: 2, cells: ['failed'] }, { row: 3, cells: ['after'] }],
        truncated: { columns: false, cells: false }, encodingReplaced: false }) : undefined));
    await waitFor(() => expect(roundSelector()).toBeVisible());
    selectWorkspaceRound('3차 종료');
    await waitFor(() => expect(button('synthetic.log')).toBeTruthy());
    click(button('synthetic.log'));
    await waitFor(() => expect(document.querySelector('mark[aria-current="location"]')?.textContent).toContain('failed'));
    expect(element('pre').textContent).toContain('before');
    expect(element('pre').textContent).toContain('after');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('presents a short material hint and keeps the complete filter on the picker', async () => {
    mount('', 0, 'project', projected, { uploadFile: file => Promise.resolve(reply(file)) });
    await waitFor(() => expect(text('문서·표·그림·PDF · 파일당 32 MB')).toBe(true));
    expect(element('input[accept*=".doc"]').getAttribute('accept')?.split(',')).toHaveLength(14);
  });

  function mountWithMaterial() {
    return mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? ok({
      ...data,
      materials: { rows: [{ id: B, name: 'synthetic.pdf', sizeBytes: 1, mimeType: 'application/pdf', uploadedByActorId: ID, linkedAt: AT }] },
    }) : undefined, { administerMaterials: true });
  }

  it('asks before discarding a material deletion reason on Escape', async () => {
    const t = mountWithMaterial();
    await waitFor(() => expect(button('synthetic.pdf 삭제')).toBeTruthy());
    click(button('synthetic.pdf 삭제'));
    const selector = '[role="dialog"] textarea';
    change(selector, '중복 파일');
    act(() => element(selector).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));

    const prompt = element('[role="alertdialog"]');
    expect(prompt.textContent).toContain('작성 중인 내용을 버릴까요?');
    click(button('계속 작성', prompt));
    expect((element(selector) as HTMLTextAreaElement).value).toBe('중복 파일');
    expect(t.sent).toHaveLength(0);
  });

  it('locks the material deletion reason while the write is pending', async () => {
    const t = mountWithMaterial();
    await waitFor(() => expect(button('synthetic.pdf 삭제')).toBeTruthy());
    click(button('synthetic.pdf 삭제'));
    const selector = '[role="dialog"] textarea';
    change(selector, '중복 파일');
    click(element('[role="dialog"] button[type="submit"]'));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.projectMaterialDelete'));

    const field = element(selector) as HTMLTextAreaElement;
    expect(field.readOnly || field.disabled).toBe(true);
    await act(async () => respondOk(t.sent[0]!));
    expect(document.querySelector(selector)).toBeNull();
  });

  it('opens material deletion without the previous reason validation error', async () => {
    mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? ok({
      ...data,
      materials: { rows: [
        { id: B, name: 'synthetic.pdf', sizeBytes: 1, mimeType: 'application/pdf', uploadedByActorId: ID, linkedAt: AT },
        { id: ID, name: 'second.pdf', sizeBytes: 1, mimeType: 'application/pdf', uploadedByActorId: ID, linkedAt: AT },
      ] },
    }) : undefined, { administerMaterials: true });
    await waitFor(() => expect(button('synthetic.pdf 삭제')).toBeTruthy());
    click(button('synthetic.pdf 삭제'));
    const selector = '[role="dialog"] textarea';
    const error = '삭제 사유를 입력하세요.';
    click(element('[role="dialog"] button[type="submit"]'));
    expect(text(error, element('[role="dialog"] form'))).toBe(true);
    expect(element(selector).getAttribute('aria-invalid')).toBe('true');
    act(() => element(selector).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector(selector)).toBeNull();

    click(button('second.pdf 삭제'));
    expect(text(error, element('[role="dialog"] form'))).toBe(false);
    expect(element(selector).hasAttribute('aria-invalid')).toBe(false);
  });
});

it.each([false, true])('preserves newer focus through a delayed hosted kickoff (History blurred: %s)', async blurHistory => {
  const registered: RoundWorkspace = {
    project: { ...project, stage: 'registered', openRound: null, softwareLabel: null },
    materials: { rows: [] }, rounds: [],
  };
  const kickoff: RoundWorkspace = { ...registered, project: { ...registered.project, stage: 'kickoff', version: '8' } };
  let resolveRefresh!: (answer: ApiResponse<never>) => void;
  const refreshed = new Promise<ApiResponse<never>>(resolve => { resolveRefresh = resolve; });
  const workspaceReads = vi.fn()
    .mockReturnValueOnce(ok(registered))
    .mockReturnValue(refreshed);
  const t = mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? workspaceReads()
    : q.endpoint === 'logLifecycle.projectEvents' ? ok({ rows: [{
      id: B, kind: 'updated', at: AT, actor: { id: ID, displayName: '합성 담당자' },
      before: null, after: { stage: 'registered' }, reason: '합성 이력 메모',
    }], total: 1 }) : undefined);
  const user = userEvent.setup();
  await waitFor(() => expect(button('착수 시작')).toBeTruthy());
  act(() => button('착수 시작').focus());
  await user.keyboard('{Enter}');
  await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.projectSetStage', input: { toStage: 'kickoff' } }));
  const history = within(container).getByRole('tab', { name: '이력' });
  act(() => history.focus());
  await user.keyboard('{Enter}');
  expect(query().get('tab')).toBe('history');
  expect(document.activeElement === history).toBe(true);
  await waitFor(() => expect(within(container).queryByText('합성 이력 메모')).toBeVisible());

  await act(async () => t.sent[0]!.resolve({ outcome: 'ok', data: { projectId: ID }, version: '8', fieldErrors: [], replayed: false, correlationId: 'kickoff' }));
  await waitFor(() => expect(workspaceReads).toHaveBeenCalledTimes(2));
  const panel = within(container).getByRole('tabpanel', { name: '이력' });
  expect(panel.id).toBe(history.getAttribute('aria-controls'));
  expect(within(panel).getByRole('status')).toHaveTextContent('불러오는 중');
  expect(within(container).queryByText('합성 이력 메모')).toBeNull();
  expect(within(container).queryByRole('button', { name: '개발 건 관리' })).toBeNull();
  expect(document.activeElement === history).toBe(true);
  if (blurHistory) act(() => history.blur());

  await act(async () => resolveRefresh(ok(kickoff)));
  await waitFor(() => expect(button('개발 건 관리')).toBeTruthy());
  expect(history.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement === (blurHistory ? document.body : history)).toBe(true);
});

const sendLabel = '3차 보냄 기록';
const sendDialog = () => within(document.body).getByRole('dialog', { name: sendLabel });
const sendSubmit = () => within(sendDialog()).getByRole('button', { name: sendLabel });
const retrySend = () => within(sendDialog()).getByRole('button', { name: '같은 요청 다시 확인' });

async function openWorkspaceSend() {
  const trigger = () => within(container).getByRole('button', { name: sendLabel });
  await waitFor(() => expect(trigger()).toBeEnabled());
  click(trigger());
  expect(sendDialog()).toBeVisible();
}

function expectWorkspaceSendReceipt() {
  const workspace = within(container).getByRole('tabpanel', { name: '작업 공간' });
  const receipt = within(workspace).getByText('3차 보낸 기록', { selector: 'dt' });
  expect(receipt.nextElementSibling).toBeVisible();
  expect(receipt.nextElementSibling).toHaveTextContent(/^.+ · 합성 검증팀$/);
  expect(within(workspace).getByRole('button', { name: '3차 보냄 다시 기록' })).toBeEnabled();
  expect(within(document.body).queryByRole('dialog', { name: /3차 보냄/ })).not.toBeInTheDocument();
}

async function workspaceSend({ delayRefresh = false }: { delayRefresh?: boolean } = {}) {
  let openRoundId = ID;
  let resultSent: NonNullable<RoundWorkspace['rounds'][number]['resultSent']> | null = null;
  let admitReceipt!: () => void;
  const refresh = new Promise<void>(resolve => { admitReceipt = resolve; });
  const answer = () => ok({
    project: { ...project, openRound: { id: openRoundId, seq: 3 }, softwareLabel: null }, materials: { rows: [] },
    rounds: [{ id: openRoundId, seq: 3, stage: 'alpha', status: 'open', sampleCount: 0, validation: null, gateDecision: null,
      latestRequestCreatedAt: null, latestAttempt: null, roundLogFiles: { roundId: openRoundId, seq: 3, rows: [] },
      latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null, resultSent: openRoundId === ID ? resultSent : null }],
  } satisfies RoundWorkspace);
  const t = mount('', 0, 'project', q => {
    if (q.endpoint === 'logLifecycle.roundWorkspace') return delayRefresh && resultSent ? refresh.then(answer) : answer();
    if (q.endpoint === 'logLifecycle.roundDetail' && q.params.roundId === B) return ok({ ...round, id: B });
  });
  await waitFor(() => expect(button('결과 정리')).toBeTruthy());
  click(button('결과 정리'));
  await openWorkspaceSend();
  change('[role="dialog"] form input', '합성 검증팀');
  click(sendSubmit());
  await waitFor(() => expect(t.sent[0]?.request).toMatchObject({
    action: 'logLifecycle.roundResultSend', input: { roundId: ID, recipient: '합성 검증팀' },
  }));
  return { ...t, admitReceipt, replaceRound: () => { openRoundId = B; }, record: () => { resultSent = { at: AT, recipient: '합성 검증팀', actorId: ID }; } };
}

it.each(['absent', 'forbidden'] as const)('retires Workspace Send on independent exact Round %s and starts clean after recovery', async loss => {
  let detail: ApiResponse<never> | Promise<ApiResponse<never>> = ok(round);
  const host = mount('&stage=send', 0, 'project', q => {
    if (q.endpoint === 'logLifecycle.roundDetail') {
      expect(q.params.roundId).toBe(ID);
      return detail;
    }
  }, { probes: true });
  const recipient = () => within(sendDialog()).getByRole('textbox');
  const sendOpen = () => within(document.body).queryByRole('dialog', { name: sendLabel });
  const settle = (index: number, outcome: 'ok' | 'error') => act(async () => host.sent[index]!.resolve({
    outcome, data: null, version: null, replayed: false, correlationId: 'synthetic-send', fieldErrors: [],
  }));
  await openWorkspaceSend();
  change('[role="dialog"] form input', 'Original synthetic recipient');

  let reveal!: (reply: ApiResponse<never>) => void;
  detail = new Promise(resolve => { reveal = resolve; });
  const outerReads = host.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace').length;
  const exactReads = host.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail').length;
  await host.refresh('roundDetail');
  await waitFor(() => expect(host.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail').length).toBeGreaterThan(exactReads));
  expect(host.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(outerReads);
  detail = ok(round);
  await act(async () => reveal(ok(round)));
  if (!sendOpen()) await openWorkspaceSend();
  expect(recipient()).toHaveValue('Original synthetic recipient');
  click(sendSubmit());
  await waitFor(() => expect(host.sent).toHaveLength(1));
  if (loss === 'forbidden') {
    await settle(0, 'error');
    await waitFor(() => expect(retrySend()).toBeEnabled());
    click(retrySend());
    await waitFor(() => expect(host.sent[1]?.request).toBe(host.sent[0]?.request));
  }

  detail = loss === 'absent' ? ok(null) : { ...ok(null), outcome: 'forbidden' };
  await host.refresh('roundDetail');
  await waitFor(() => expect(sendOpen()).toBeNull());
  expect(host.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(outerReads);
  detail = ok(round);
  await host.refresh('roundDetail');
  await openWorkspaceSend();
  expect(recipient()).toHaveValue('');
  expect(within(sendDialog()).queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull();
  expect(within(sendDialog()).queryByRole('alert')).toBeNull();
  change('[role="dialog"] form input', 'Fresh synthetic recipient');
  const currentDialog = sendDialog();
  const focus = recipient();
  act(() => focus.focus());
  const retired = loss === 'absent' ? 0 : 1;
  // A successful retired send still invalidates Workspace and suspends its current popover.
  if (loss === 'forbidden') act(() => focus.blur());
  await settle(retired, loss === 'absent' ? 'error' : 'ok');
  if (loss === 'forbidden') {
    expect(document.body).toHaveFocus();
    await waitFor(() => expect(sendDialog()).toBe(currentDialog));
  } else {
    expect(focus).toHaveFocus();
  }
  await waitFor(() => expect(recipient()).toHaveValue('Fresh synthetic recipient'));
  expect(within(sendDialog()).queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull();
  expect(host.sent).toHaveLength(retired + 1);
  click(sendSubmit());
  await waitFor(() => expect(host.sent[retired + 1]?.request).toMatchObject({
    action: 'logLifecycle.roundResultSend', input: { roundId: ID, recipient: 'Fresh synthetic recipient' },
  }));
  expect(host.sent[retired + 1]!.request.idempotencyKey).not.toBe(host.sent[0]!.request.idempotencyKey);
  await settle(retired + 1, 'ok');
  await waitFor(() => expect(sendOpen()).toBeNull());
});

it.each(['recipient', 'reopened from outside', 'outside', 'outside then blur', 'stage', 'owner'] as const)(
  'settles a reopened pending send after a deferred receipt with focus on %s',
  async destination => {
    const t = await workspaceSend({ delayRefresh: true });
    const user = userEvent.setup();
    await user.keyboard('{Escape}');
    expect(within(document.body).queryByRole('dialog', { name: sendLabel })).not.toBeInTheDocument();
    const outside = within(container).getByRole('tab', { name: '작업 공간' });
    if (destination === 'reopened from outside') act(() => outside.focus());
    await openWorkspaceSend();
    const recipient = within(sendDialog()).getByRole('textbox');
    expect(recipient).toHaveFocus();
    expect(recipient).toHaveAttribute('readonly');
    if (destination === 'outside' || destination === 'outside then blur') {
      act(() => outside.focus());
      expect(outside).toHaveFocus();
      if (destination === 'outside then blur') act(() => outside.blur());
    }
    if (destination === 'stage') click(button('자동 검증'));
    if (destination === 'owner') t.replaceRound();
    t.record();
    await act(async () => { t.sent[0]?.resolve({ outcome: 'ok', data: { roundId: ID }, fieldErrors: [], replayed: false, version: null, correlationId: 'sent' }); });
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(2));
    expect(within(container).queryByRole('heading', { name: '3차 결과 정리' })).not.toBeInTheDocument();
    expect(within(container).queryByRole('button', { name: /3차 보냄/ })).not.toBeInTheDocument();
    expect(within(document.body).queryByRole('dialog', { name: sendLabel })).not.toBeInTheDocument();
    if (destination === 'stage') expect(document.body).toHaveFocus();
    await act(async () => t.admitReceipt());
    if (destination === 'stage') {
      await waitFor(() => expect(button('결과 정리')).toBeVisible());
      click(button('결과 정리'));
    }
    if (destination === 'owner') {
      await waitFor(() => expect(within(container).getByRole('button', { name: sendLabel })).toBeEnabled());
      expect(within(container).queryByText('3차 보낸 기록')).not.toBeInTheDocument();
      expect(document.body).toHaveFocus();
      return;
    }
    await waitFor(expectWorkspaceSendReceipt);
    const again = within(container).getByRole('button', { name: '3차 보냄 다시 기록' });
    const restoreToTrigger = destination === 'recipient' || destination === 'reopened from outside';
    const outsideOrBody = destination === 'outside' ? outside : document.body;
    const restored = restoreToTrigger ? again : outsideOrBody;
    expect(restored).toHaveFocus();
  },
);

it('refreshes the stage Round receipt after sending from the workspace', async () => {
  const t = await workspaceSend();
  activateRoundTab('이력');
  expect(query().get('tab')).toBe('history');
  t.record();
  await act(async () => { t.sent[0]?.resolve({ outcome: 'ok', data: { roundId: ID }, fieldErrors: [], replayed: false, version: null, correlationId: 'sent' }); });
  activateRoundTab('작업 공간');
  await waitFor(expectWorkspaceSendReceipt);
  expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace').length).toBeGreaterThan(1);
});


it('rechecks an uncertain send with the original action key after refresh', async () => {
  const t = await workspaceSend();
  click(within(sendDialog()).getByRole('button', { name: '취소' }));
  await act(async () => { t.sent[0]?.resolve({ outcome: 'unknown', data: null, fieldErrors: [], replayed: false, version: null, correlationId: 'uncertain' }); });
  await openWorkspaceSend();
  expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace').length).toBeGreaterThan(1);
  expect(retrySend()).toBeEnabled();
  expect(sendSubmit()).toBeDisabled();
  click(retrySend());
  await waitFor(() => expect(t.sent[1]?.request).toEqual(t.sent[0]?.request));
  t.record();
  await act(async () => { t.sent[1]?.resolve({ outcome: 'ok', data: { roundId: ID }, fieldErrors: [], replayed: true, version: null, correlationId: 'sent' }); });
  await waitFor(expectWorkspaceSendReceipt);
});

it('keeps a pending send and its same-key retry across stage and History switches', async () => {
  const t = await workspaceSend();
  click(button('자동 검증'));
  activateRoundTab('이력');
  expect(query().get('tab')).toBe('history');
  activateRoundTab('작업 공간');
  click(button('결과 정리'));
  await openWorkspaceSend();
  expect(sendSubmit()).toBeDisabled();
  expect(sendSubmit()).toHaveAttribute('aria-busy', 'true');
  expect(within(sendDialog()).getByRole('textbox')).toHaveValue('합성 검증팀');
  click(sendSubmit());
  expect(t.sent).toHaveLength(1);
  const pendingDialog = sendDialog();
  await act(async () => { t.sent[0]?.resolve({ outcome: 'unknown', data: null, fieldErrors: [], replayed: false, version: null, correlationId: 'uncertain' }); });
  await waitFor(() => expect(sendDialog()).toBe(pendingDialog));
  expect(retrySend()).toBeEnabled();
  click(button('검수'));
  activateRoundTab('이력');
  expect(query().get('tab')).toBe('history');
  activateRoundTab('작업 공간');
  click(button('결과 정리'));
  await openWorkspaceSend();
  expect(retrySend()).toBeEnabled();
  expect(sendSubmit()).toBeDisabled();
  click(retrySend());
  await waitFor(() => expect(t.sent[1]?.request).toEqual(t.sent[0]?.request));
  t.replaceRound();
  await act(async () => { t.sent[1]?.resolve({ outcome: 'unknown', data: null, fieldErrors: [], replayed: true, version: null, correlationId: 'uncertain' }); });
  await openWorkspaceSend();
  expect(within(sendDialog()).queryByRole('button', { name: '같은 요청 다시 확인' })).not.toBeInTheDocument();
  expect(within(sendDialog()).getByRole('textbox')).toHaveValue('');
  change('[role="dialog"] form input', '새 차수 검증팀');
  click(sendSubmit());
  await waitFor(() => expect(t.sent[2]?.request.input).toEqual({ roundId: B, recipient: '새 차수 검증팀' }));
  expect(t.sent[2]?.request.idempotencyKey).not.toBe(t.sent[0]?.request.idempotencyKey);
});

const historyRound: RoundWorkspace['rounds'][number] = {
  id: ID, seq: 3, stage: 'alpha', status: 'open', sampleCount: 0, validation: null, gateDecision: null,
  latestRequestCreatedAt: null, latestAttempt: null, roundLogFiles: { roundId: ID, seq: 3, rows: [] },
  latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null,
};
const historicalRound = { ...historyRound, id: B, seq: 2, status: 'closed', roundLogFiles: { roundId: B, seq: 2, rows: [] } };
const twoRoundWorkspace: RoundWorkspace = {
  project: { ...project, softwareLabel: null }, materials: { rows: [] }, rounds: [historyRound, historicalRound],
};
const twoRoundRead = (q: MenuQuery<Record<string, unknown>>) => {
  if (q.endpoint === 'logLifecycle.roundWorkspace') return ok(twoRoundWorkspace);
  if (q.endpoint === 'logLifecycle.roundDetail' && q.params.roundId === B) return ok({ ...round, ...historicalRound });
  return undefined;
};

const requiredCountLabel = '필수 오류·미검증·건너뜀 3건';
const completedCountSubject = { requestId: ID, attemptId: B };
function countAttemptRead(q: MenuQuery<Record<string, unknown>>, admission: 'admitted' | 'denied' | 'missing') {
  if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
    ...twoRoundWorkspace, rounds: [{ ...historyRound, latestCompletedVerdict: 'fail',
      latestCompletedRequiredUnchecked: 3, latestCompletedRequiredUncheckedSubject: completedCountSubject }],
  });
  if (q.endpoint === 'logLifecycle.roundDetail') return ok({
    ...round, gateAvailability: { ...round.gateAvailability, basis: {
      decisiveAttemptId: ID, attempts: [{ requestId: B, attemptId: ID, verdict: 'fail' }],
    } },
  });
  if (q.endpoint === 'logLifecycle.requestDetail') {
    if (q.params.requestId === B) return ok({ ...request(B), attempts: [attempt(ID)] });
    if (admission === 'denied') return { ...ok(null), outcome: 'forbidden' as const };
    return ok({ ...request(ID), attempts: admission === 'missing' ? [] : [attempt(B)] });
  }
  return undefined;
}

it('opens the attempt that produced the workspace count', async () => {
  const read = (q: MenuQuery<Record<string, unknown>>) => countAttemptRead(q, 'admitted');
  const first = mount(`&round=${ID}&stage=logs`, 1, 'project', read);
  await waitFor(() => expect(button(requiredCountLabel)).toBeVisible());
  click(button(requiredCountLabel));
  const exactAddress = { round: ID, stage: 'validate', view: 'verify', request: ID, attempt: B, required: 'true' };
  const table = () => within(container).getByRole('table', { name: '규칙 결과' });
  const requiredAttempts = (t: ReturnType<typeof mount>) => t.queries
    .filter(q => q.endpoint === 'logLifecycle.ruleResults' && q.params.required === true).map(q => q.params.attemptId);
  await waitFor(() => expect(table()).toBeVisible());
  expect(Object.fromEntries(query())).toMatchObject(exactAddress);
  expect(requiredAttempts(first)).toEqual([B]);
  await waitFor(() => expect(document.activeElement?.contains(table())).toBe(true));

  const copied = query();
  copied.delete('v');
  act(() => root.unmount());
  root = createRoot(container);
  const reopened = mount('&' + copied.toString(), 1, 'project', read);
  await waitFor(() => expect(table()).toBeVisible());
  expect(Object.fromEntries(query())).toMatchObject(exactAddress);
  expect(requiredAttempts(reopened)).toEqual([B]);
});

it.each(['denied', 'missing'] as const)('refuses the pinned count attempt after admission loss (%s)', async admission => {
  const first = mount(`&round=${ID}&stage=logs`, 1, 'project', q => countAttemptRead(q, 'admitted'));
  await waitFor(() => expect(button(requiredCountLabel)).toBeVisible());
  click(button(requiredCountLabel));
  await waitFor(() => expect(first.queries.some(q => q.endpoint === 'logLifecycle.ruleResults' && q.params.required === true)).toBe(true));
  const copied = query();
  copied.delete('v');
  act(() => root.unmount());
  root = createRoot(container);
  const reopened = mount('&' + copied.toString(), 1, 'project', q => countAttemptRead(q, admission));
  const message = admission === 'denied' ? '이 Scope에 접근 권한이 없습니다' : '선택한 시도는 완료된 결과가 없습니다.';
  await waitFor(() => expect(container).toHaveTextContent(message));
  expect(Object.fromEntries(query())).toMatchObject({ request: ID, attempt: B, required: 'true' });
  expect(reopened.queries.filter(q => q.endpoint === 'logLifecycle.requestDetail').map(q => q.params.requestId)).toEqual([ID]);
  expect(reopened.queries.some(q => q.endpoint === 'logLifecycle.ruleResults')).toBe(false);
});

it.each([3, 0, null, undefined])('shows the deciding attempt required count on every stage (%s)', async count => {
  const label = `필수 오류·미검증·건너뜀 ${count == null ? '· 확인 불가' : `${count}건`}`;
  const decidingRound: RoundDetail = { ...round, gateAvailability: { ...round.gateAvailability, basis: {
    decisiveAttemptId: B, attempts: [{ requestId: B, attemptId: B, verdict: 'fail' }],
  } } };
  const wire: RoundWorkspace = { ...twoRoundWorkspace, rounds: [{ ...historyRound, validation: 'claimed',
    latestCompletedVerdict: 'fail', ...(count !== undefined ? { latestCompletedRequiredUnchecked: count } : {}),
    latestCompletedRequiredUncheckedSubject: count == null ? null : { requestId: B, attemptId: B },
    latestAttempt: { ...attempt(ID), outcome: 'running', verdict: null, endedAt: null, workerKind: null, workerName: null, executorVersion: null },
  }] };
  const t = mount(`&round=${ID}&stage=validate&view=verify&request=${ID}&attempt=${ID}`, 1, 'project', q => {
    if (q.endpoint === 'logLifecycle.roundWorkspace') return ok(wire);
    if (q.endpoint === 'logLifecycle.roundDetail') return ok(decidingRound);
    if (q.endpoint === 'logLifecycle.requestDetail' && q.params.requestId === ID) {
      return ok({ ...request(ID), attempts: [{ ...attempt(ID), requiredUnchecked: 17 }] });
    }
    return undefined;
  });
  const step = () => within(button('자동 검증').closest('li')!);
  await waitFor(() => expect(step().getByText(label)).toBeVisible());
  const verdict = step().getByText('완료 시도 판정: 실패');
  expect(verdict).toBeVisible();
  expect(verdict.nextElementSibling).toBe(step().getByText(label));
  expect(query().get('attempt')).toBe(ID);
  if (count === 3) {
    click(step().getByRole('button', { name: label }));
    await waitFor(() => expect(within(container).getByRole('table', { name: '규칙 결과' })).toBeVisible());
    await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.ruleResults' && q.params.attemptId === B && q.params.required === true)).toBe(true));
    await waitFor(() => expect(document.activeElement?.contains(within(container).getByRole('table', { name: '규칙 결과' }))).toBe(true));
    expect(query().get('request')).toBe(B);
    expect(query().get('attempt')).toBe(B);
    expect(query().get('required')).toBe('true');
  } else expect(step().queryByRole('button', { name: label })).toBeNull();
  for (const stage of ['로그', '검수', 'Gate', '결과 정리', '자동 검증']) {
    click(button(stage));
    await waitFor(() => expect(button(stage)).toHaveAttribute('aria-pressed', 'true'));
    expect(step().getByText(label)).toBeVisible();
  }
});

it('withholds the held deciding attempt count during workspace recheck and refusal', async () => {
  const label = '필수 오류·미검증·건너뜀 3건';
  let finishRead!: (response: ApiResponse<never>) => void;
  const held = new Promise<ApiResponse<never>>(resolve => { finishRead = resolve; });
  let rechecking = false;
  const t = mount(`&round=${ID}&stage=validate`, 1, 'project', q => {
    if (q.endpoint !== 'logLifecycle.roundWorkspace') return undefined;
    return rechecking ? held : ok({ ...twoRoundWorkspace, rounds: [{ ...historyRound,
      latestCompletedVerdict: 'fail', latestCompletedRequiredUnchecked: 3,
      latestCompletedRequiredUncheckedSubject: completedCountSubject,
    }] });
  }, { probes: true });
  await waitFor(() => expect(within(container).getByRole('button', { name: label })).toBeVisible());
  rechecking = true;
  await t.refresh('projectDetail');
  await waitFor(() => expect(within(container).queryByRole('button', { name: label })).toBeNull());
  await act(async () => { finishRead({ ...ok(null), outcome: 'forbidden' }); await settleQueries(); });
  expect(within(container).queryByText(label)).toBeNull();
});

it('restores the selected stage and source record through history and a freshly mounted copied URL', async () => {
  setRoundSourceView(function SourceProbe({ roundId }) {
    const { pageParam, setPage } = usePlatform();
    return pageParam('sourceDrawer') === 'record'
      ? <div role="dialog">{roundId} · {pageParam('sourceFocus')}</div>
      : <button type="button" onClick={() => setPage({ sourceFocus: '2:7', sourceDrawer: 'record' })}>Open synthetic source record</button>;
  });
  function expectRecord() {
    expect(button('자동 검증').getAttribute('aria-pressed')).toBe('true');
    expect(workspaceRoundTab('원본').getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[role="dialog"]')?.textContent).toBe(`${B} · 2:7`);
    const slot = element('[data-testid="round-source-slot"]');
    expect(slot.closest('[data-platform-page]')).toHaveAttribute('data-page-layout', 'fill');
    expect(slot.closest('[role="tabpanel"]')).toHaveClass('min-h-0', 'flex-1', 'data-[state=active]:flex');
  }
  try {
    mount('', 1, 'project', twoRoundRead);
    await waitFor(() => expect(button('자동 검증')).toBeTruthy());
    selectWorkspaceRound('2차 종료');
    click(button('자동 검증'));
    await waitFor(() => expect(workspaceRoundTab('원본')).toBeTruthy());
    act(() => fireEvent.mouseDown(workspaceRoundTab('원본'), { button: 0 }));
    click(button('Open synthetic source record'));
    await waitFor(expectRecord);
    expect(query().get('stage')).toBe('validate');
    const copied = query();
    copied.delete('v');
    selectWorkspaceRound('3차 열림');
    expect(roundSelector()).toHaveTextContent('3차 열림');
    expect(query().has('sourceFocus')).toBe(false);
    await traverse('back');
    await waitFor(expectRecord);
    await traverse('forward');
    await waitFor(() => expect(roundSelector()).toHaveTextContent('3차 열림'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(copied.get('round')).toBe(B);
    act(() => root.unmount());
    root = createRoot(container);
    mount('&' + copied.toString(), 1, 'project', twoRoundRead);
    await waitFor(expectRecord);
    const workspace = element('[data-testid="log-model-project"]');
    expect(workspace).toHaveClass('min-h-0', 'flex-1');
    act(() => fireEvent.mouseDown(workspaceRoundTab('결과·결함'), { button: 0 }));
    await waitFor(() => expect(workspaceRoundTab('결과·결함')).toHaveAttribute('aria-selected', 'true'));
    expect(element('[data-testid="log-model-project"]')).toBe(workspace);
    expect(workspace).toHaveClass('grid');
    expect(workspace).not.toHaveClass('min-h-0');
  } finally {
    setRoundSourceView(null);
  }
});

it('holds Project History through the Close Round workspace and exact Request rereads', async () => {
  const reads = {
    'logLifecycle.roundWorkspace': deferred<ApiResponse<never>>(),
    'logLifecycle.roundDetail': deferred<ApiResponse<never>>(),
    'logLifecycle.requests': deferred<ApiResponse<never>>(),
    'logLifecycle.requestDetail': deferred<ApiResponse<never>>(),
  };
  let refreshing = false;
  const t = mount(`&round=${ID}&stage=validate&view=history&request=${ID}&attempt=${ID}`, 1, 'project', q => {
    const read = reads[q.endpoint as keyof typeof reads];
    return refreshing && read ? read.promise : twoRoundRead(q);
  }, { probes: true });
  await waitFor(() => expect(button('차수 종료')).toBeEnabled());
  const answer = element('[data-testid="result-first-workbench"]');
  click(button('차수 종료'));
  const confirm = within(document.body).getByRole('dialog');
  const confirmClose = within(confirm).getByRole('button', { name: '차수 종료' });
  await waitFor(() => expect(confirmClose).toBeEnabled());
  click(confirmClose);
  await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.roundClose', input: { id: ID }, expectedVersion: '1' }));
  const firstRead = t.queries.length;
  refreshing = true;
  await act(async () => {
    t.sent[0]!.resolve({ outcome: 'ok', data: { version: '2' }, fieldErrors: [], version: '2', replayed: false, correlationId: 'close-history' });
    await t.refresh('closeRequests');
  });
  await waitFor(() => expect(t.queries.slice(firstRead).map(query => query.endpoint)).toEqual(expect.arrayContaining(Object.keys(reads))));
  const expectHeld = () => {
    expect(container.querySelector('[data-testid="result-first-workbench"]')).toBe(answer);
    expect(answer.closest('[hidden][inert]')).not.toBeNull();
    expect(within(container).queryByRole('tab', { name: '설정·이력' })).toBeNull();
  };
  expectHeld();
  await act(async () => reads['logLifecycle.roundWorkspace'].resolve(ok({
    ...twoRoundWorkspace, project: { ...twoRoundWorkspace.project, openRound: null },
    rounds: [{ ...historyRound, status: 'closed' }],
  })));
  expectHeld();
  await act(async () => reads['logLifecycle.roundDetail'].resolve(ok({ ...round, status: 'closed', version: '2' })));
  expectHeld();
  await act(async () => reads['logLifecycle.requests'].resolve(ok({ rows: [request(ID)], total: 1 })));
  expectHeld();
  await act(async () => reads['logLifecycle.requestDetail'].resolve(ok(request(ID))));
  await waitFor(() => expect(workspaceRoundTab('설정·이력')).toBeVisible());
  expect(answer.closest('[hidden][inert]')).toBeNull();
  expect(container.querySelector('[data-testid="result-first-workbench"]')).toBe(answer);
  expect(roundSelector()).toHaveTextContent('3차 종료');
  expect(within(container).queryByRole('button', { name: '차수 종료' })).toBeNull();
});

describe('C7 embedded History proof recovery', () => {
  const detailEndpoint = 'logLifecycle.roundDetail';
  const failure: ApiResponse<never> = { ...ok(null), outcome: 'error', recovery: { retryable: true } };
  const close = '차수 종료';
  const register = '요청 등록';
  const retryLabel = '다시 시도';
  const body = within(document.body);
  const drawer = (name: string) => body.getByRole('dialog', { name });
  const workbench = () => within(element('[data-testid="result-first-workbench"]'));
  const closeDetails = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '상세 닫기' });

  function historyHost(readRound: (index: number) => ReturnType<NonNullable<typeof extraRead>>) {
    let roundReads = 0;
    return mount(`&round=${ID}&stage=validate&view=history`, 1, 'project', q => {
      if (q.endpoint === detailEndpoint) {
        expect(q.params.roundId).toBe(ID);
        return readRound(++roundReads);
      }
      if (q.endpoint === 'logLifecycle.queueStatus') return ok({
        runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: true },
        serverAt: AT, immediateLimit: 2, withinWindow: true,
      });
      return twoRoundRead(q);
    }, { probes: true });
  }

  function expectLocked(t: ReturnType<typeof historyHost>, submit: HTMLElement) {
    click(submit);
    act(() => fireEvent.submit(submit.closest('form')!));
    expect(t.sent).toHaveLength(0);
    expect(submit).toBeDisabled();
  }

  async function openDraft(name: string) {
    const opener = () => workbench().getByRole('button', { name });
    await waitFor(() => expect(opener()).toBeEnabled());
    act(() => opener().focus());
    click(opener());
    return drawer(name);
  }

  function retryButton(dialog: HTMLElement) {
    expect(within(dialog).getByText('데이터를 불러오지 못했습니다')).toBeVisible();
    return within(dialog).getByRole('button', { name: retryLabel });
  }

  function expectPrivateRetry(t: ReturnType<typeof historyHost>, since: number) {
    expect(t.queries.slice(since).map(q => ({ endpoint: q.endpoint, roundId: q.params.roundId })))
      .toEqual([{ endpoint: detailEndpoint, roundId: ID }]);
  }

  it('retries only the failed Close proof and sends the fresh Round version', async () => {
    const recovery = deferred<ApiResponse<never>>();
    const t = historyHost(index => {
      if (index === 2) return failure;
      if (index === 3) return recovery.promise;
      return ok(round);
    });
    const dialog = await openDraft(close);
    const submit = within(dialog).getByRole('button', { name: close });
    const dismiss = closeDetails(dialog);
    act(() => dismiss.focus());

    await waitFor(() => expect(t.queries.filter(q => q.endpoint === detailEndpoint)).toHaveLength(2));
    expect(workbench().getByRole('button', { name: close, hidden: true })).toBeEnabled();
    expectLocked(t, submit);
    expect(dismiss).toHaveFocus();
    const retry = retryButton(dialog);
    expect(retry).toHaveAttribute('type', 'button');
    const since = t.queries.length;
    click(retry);
    await waitFor(() => expectPrivateRetry(t, since));
    expectLocked(t, submit);
    expect(dismiss).toHaveFocus();

    await act(async () => recovery.resolve(ok({ ...round, version: '2' })));
    expect(drawer(close)).toBe(dialog);
    expect(within(dialog).queryByRole('button', { name: retryLabel })).toBeNull();
    expect(dismiss).toHaveFocus();
    await waitFor(() => expect(submit).toBeEnabled());
    click(submit);
    await waitFor(() => expect(t.sent).toHaveLength(1));
    expect(t.sent[0]?.request).toMatchObject({
      action: 'logLifecycle.roundClose', input: { id: ID }, expectedVersion: '2',
    });
  });

  it('retains Register inputs when only its rechecked proof fails and recovers that Round', async () => {
    const recovery = deferred<ApiResponse<never>>();
    const t = historyHost(index => {
      if (index === 4) return failure;
      if (index === 5) return recovery.promise;
      return ok(round);
    });
    const dialog = await openDraft(register);
    const form = within(dialog);
    const submit = form.getByRole('button', { name: register });
    const priority = form.getByRole('combobox', { name: '우선순위' });
    const immediate = form.getByRole('checkbox', { name: '즉시 실행' });
    const dismiss = closeDetails(dialog);
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(priority);
    click(await body.findByRole('option', { name: '2 · 높음' }));
    click(immediate);
    act(() => dismiss.focus());

    await t.refresh('roundDetail');
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === detailEndpoint)).toHaveLength(4));
    expect(workbench().getByRole('button', { name: register, hidden: true })).toBeEnabled();
    expect(drawer(register)).toBe(dialog);
    expect(priority).toHaveTextContent('2 · 높음');
    expect(immediate).toBeChecked();
    expectLocked(t, submit);
    expect(dismiss).toHaveFocus();
    const since = t.queries.length;
    click(retryButton(dialog));
    await waitFor(() => expectPrivateRetry(t, since));
    expectLocked(t, submit);

    await act(async () => recovery.resolve(ok({ ...round, version: '2' })));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(drawer(register)).toBe(dialog);
    expect(priority).toHaveTextContent('2 · 높음');
    expect(immediate).toBeChecked();
    expect(dismiss).toHaveFocus();
    click(submit);
    await waitFor(() => expect(t.sent).toHaveLength(1));
    expect(t.sent[0]?.request).toMatchObject({
      action: 'logLifecycle.requestCreate', input: { roundId: ID, priority: 2, immediate: true },
    });
  });

  it.each(['loss before Retry', 'private refusal during Retry', 'late answer after reopen'] as const)(
    'retires stale Close proof on %s',
    async boundary => {
      const recovery = deferred<ApiResponse<never>>();
      const reopenedProof = deferred<ApiResponse<never>>();
      const t = historyHost(index => {
        if (index === 2) return failure;
        if (index === 3 && boundary !== 'loss before Retry') return recovery.promise;
        if (index === 4 && boundary === 'late answer after reopen') return reopenedProof.promise;
        return ok(round);
      });
      const dialog = await openDraft(close);
      await waitFor(() => expect(retryButton(dialog)).toBeEnabled());
      const retry = retryButton(dialog);
      const submit = within(dialog).getByRole('button', { name: close });
      if (boundary === 'loss before Retry') {
        t.switchSession();
        await waitFor(() => expect(body.queryByRole('dialog', { name: close })).toBeNull());
        const since = t.queries.length;
        click(retry);
        act(() => fireEvent.submit(submit.closest('form')!));
        await act(async () => settleQueries());
        expect(t.queries).toHaveLength(since);
      } else {
        const since = t.queries.length;
        click(retry);
        await waitFor(() => expectPrivateRetry(t, since));
        if (boundary === 'private refusal during Retry') {
          await act(async () => recovery.resolve({ ...ok(null), outcome: 'forbidden' }));
          await waitFor(() => expect(body.queryByRole('dialog', { name: close })).toBeNull());
        } else {
          click(closeDetails(dialog));
          await waitFor(() => expect(body.queryByRole('dialog', { name: close })).toBeNull());
          const reopened = await openDraft(close);
          expect(reopened).not.toBe(dialog);
          const nextSubmit = within(reopened).getByRole('button', { name: close });
          await act(async () => recovery.resolve(ok({ ...round, version: '2' })));
          click(retry);
          expectLocked(t, nextSubmit);
          await act(async () => reopenedProof.resolve(ok({ ...round, version: '3' })));
          await waitFor(() => expect(nextSubmit).toBeEnabled());
        }
      }
      expect(t.sent).toHaveLength(0);
    },
  );
});

it.each([
  ['source', '자동 검증', '원본'], ['diagnostics', '자동 검증', '결과·결함'], ['results', '자동 검증', '결과·결함'],
  ['vf-review', '검수', '로그 검증 항목'], ['verify', '검수', '결과·결함'],
  ['verify&stage=validate', '자동 검증', '결과·결함'],
])('restores the owning stage from a copied %s address', async (view, stage, tab) => {
  mount('&view=' + view, 1, 'project');
  await waitFor(() => {
    expect(button(stage).getAttribute('aria-pressed')).toBe('true');
    expect(workspaceRoundTab(tab).getAttribute('aria-selected')).toBe('true');
  });
});

it('restores the rule opened from VF under the review stage', async () => {
  const ruleId = rules[1]!.id;
  const item = { itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'hold' };
  const read: NonNullable<typeof extraRead> = q => {
    if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
    const selected = q.params.itemId ? { ...item, ...vfReadOwner(q.params), evidenceRefs: [], ruleResultIds: [ruleId], decisions: [] } : null;
    return ok({ verdictRevision: 'synthetic', counts: { all: 1, pending: 0, stale: 0, hold: 1, missing: 0 },
      rows: [item], nextCursor: null, selected, followups: { updateNeeded: false } });
  };
  function expectRule() {
    expect(button('검수').getAttribute('aria-pressed')).toBe('true');
    expect(workspaceRoundTab('결과·결함').getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('규칙 상세');
    expect(query().get('rule')).toBe(ruleId);
  }
  mount('&view=vf-review', 1, 'project', read);
  await waitFor(() => expect(button('VF-001')).toBeTruthy());
  click(button('VF-001'));
  await waitFor(() => expect(button('규칙 결과 열기')).toBeTruthy());
  click(button('규칙 결과 열기'));
  await waitFor(expectRule);
  expect(query().get('stage')).toBe('review');
  const copied = query();
  copied.delete('v');
  act(() => root.unmount());
  root = createRoot(container);
  mount('&' + copied.toString(), 1, 'project', read);
  await waitFor(expectRule);
});

const workspaceGateReason = () => document.querySelector('input[id^="gate-reason"]');
const workspaceIssues = () => element('[role="region"][aria-label="사람 등록 항목"]');
async function openWorkspaceGate() {
  await ready();
  click(button('Gate'));
  await waitFor(() => expect(workspaceGateReason()).not.toBeNull());
  expect(query().get('view')).toBe('gate');
  expect(query().has('stage')).toBe(false);
}

it('restores a Gate to its Round through Back and Forward and writes to that Round', async () => {
  const t = mount('&view=verify', 1, 'project', twoRoundRead);
  await openWorkspaceGate();
  typeWorkspaceGateDraft();
  selectWorkspaceRound('2차 종료');
  expect(roundSelector()).toHaveTextContent('3차 열림');
  click(button('변경 버리고 이동'));
  await waitFor(() => expect(roundSelector()).toHaveTextContent('2차 종료'));
  expect(workspaceGateReason()).toBeNull();
  expect(query().has('view')).toBe(false);
  await traverse('back');
  await waitFor(() => expect(workspaceGateReason()).toHaveValue(''));
  expect(roundSelector()).toHaveTextContent('3차 열림');
  expect(query().get('round')).toBe(ID);
  await traverse('forward');
  expect(roundSelector()).toHaveTextContent('2차 종료');
  expect(workspaceGateReason()).toBeNull();
  await traverse('back');
  await waitFor(() => expect(workspaceGateReason()).not.toBeNull());
  click(element('[role="radio"][value="approved"]'));
  change('input[id^="gate-reason"]', '합성 검토 완료');
  click(button('Gate 결정 기록'));
  click(button('기록', element('[role="alertdialog"]')));
  await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.gateDecide', input: { roundId: ID } }));
});

const gateDraftReason = '합성 Gate 사유';
function typeWorkspaceGateDraft() {
  change('input[id^="gate-reason"]', gateDraftReason);
  expect(workspaceGateReason()).toHaveValue(gateDraftReason);
}

it('closes a typed workspace Gate on permission loss and restores an empty Gate', async () => {
  const t = mount('&view=verify', 1, 'project', twoRoundRead);
  await openWorkspaceGate();
  typeWorkspaceGateDraft();

  t.setGatePermission({ enabled: false });
  await waitFor(() => {
    expect(button('Gate').getAttribute('aria-pressed')).toBe('true');
    expect(workspaceGateReason()).toBeNull();
  });
  expect(query().get('view')).toBe('gate');

  t.setGatePermission({ enabled: true });
  await waitFor(() => expect(workspaceGateReason()).toHaveValue(''));
  expect(query().get('round')).toBe(ID);
  expect(t.sent).toHaveLength(0);
});

async function attachGateRefreshMaterial(t: ReturnType<typeof mount>, fileName: string) {
  const actionIndex = t.sent.length;
  const picker = element('input[accept*=".pdf"]');
  fireEvent.change(picker, { target: { files: [new File(['synthetic'], fileName, { type: 'application/pdf' })] } });
  await waitFor(() => expect(t.sent[actionIndex]?.request.action).toBe('logLifecycle.projectMaterialAttach'));
  await act(async () => t.sent[actionIndex]!.resolve({
    outcome: 'ok', data: {}, fieldErrors: [], version: null, replayed: false, correlationId: 'synthetic-attach',
  }));
}

async function refreshWithGateDraft(nextRounds: RoundWorkspace['rounds'], gateAvailability = () => round.gateAvailability) {
  let refreshed = false;
  const t = mount('&view=verify', 1, 'project', q => {
    if (refreshed && q.endpoint === 'logLifecycle.roundWorkspace') {
      const openRound = nextRounds.find(item => item.status === 'open') ?? null;
      const { reasons, decisions } = gateAvailability();
      const gateSummary = { reasons, allowed: Object.values(decisions).some(decision => decision.allowed) };
      return ok({
        project: { ...project, softwareLabel: null, openRound, gateAvailability: openRound ? gateSummary : null },
        materials: { rows: [] },
        rounds: nextRounds,
      } satisfies RoundWorkspace);
    }
    if (refreshed && q.endpoint === 'logLifecycle.roundDetail') {
      const updated = nextRounds.find(item => item.id === q.params.roundId);
      if (updated) return ok({ ...round, ...updated, gateAvailability: gateAvailability() });
    }
    return twoRoundRead(q);
  }, {
    uploadFile: async file => ({
      outcome: 'ok', data: { id: B, name: file.name, size: file.file.size, mimeType: 'application/pdf' },
      fieldErrors: [], version: null, replayed: false, correlationId: 'synthetic-upload',
    }),
  });
  await openWorkspaceGate();
  typeWorkspaceGateDraft();
  expect(query().get('round')).toBe(ID);

  // A material attach invalidates the workspace read within the mounted session.
  refreshed = true;
  await attachGateRefreshMaterial(t, 'synthetic.pdf');
  return t;
}

it('discards a Gate draft when a fresh server read withdraws write permission', async () => {
  let denied = true;
  const t = await refreshWithGateDraft([historyRound, historicalRound], () => denied ? {
    ...round.gateAvailability, reasons: ['permission_denied'],
    decisions: { approved: { allowed: false, reasons: ['permission_denied'] }, rejected: { allowed: false, reasons: ['permission_denied'] },
      exception: { allowed: false, reasons: ['permission_denied'] } },
  } : round.gateAvailability);
  await waitFor(() => {
    expect(within(container).getByRole('heading', { name: '3차 Gate' })).toBeVisible();
    expect(workspaceGateReason()).toBeNull();
  });
  denied = false;
  await attachGateRefreshMaterial(t, 'restore.pdf');
  await waitFor(() => expect(workspaceGateReason()).toHaveValue(''));
});

it('closes a typed workspace Gate when its pinned Round closes', async () => {
  const t = await refreshWithGateDraft([{ ...historyRound, status: 'closed' }, historicalRound]);

  await waitFor(() => {
    expect(roundSelector()).toHaveTextContent('3차 종료');
    expect(button('Gate').getAttribute('aria-pressed')).toBe('true');
    expect(workspaceGateReason()).toBeNull();
  });
  expect(query().get('round')).toBe(ID);
  expect(within(container).queryByRole('button', { name: /^Gate 결정$/ })).toBeNull();
  expect(t.sent.map(({ request }) => request.action)).toEqual(['logLifecycle.projectMaterialAttach']);
});

it('discards a typed workspace Gate when its pinned Round disappears', async () => {
  const replacementId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const replacement = { ...historyRound, id: replacementId, seq: 4, roundLogFiles: { roundId: replacementId, seq: 4, rows: [] } };
  const t = await refreshWithGateDraft([replacement, historicalRound]);

  await waitFor(() => {
    expect(within(container).getByRole('alert')).toHaveTextContent('주소의 차수를 찾을 수 없습니다.');
    expect(workspaceGateReason()).toBeNull();
    expect(query().get('round')).toBe(ID);
    expect(query().get('view')).toBe('gate');
  });
  selectWorkspaceRound('4차 열림');
  click(button('Gate'));
  await waitFor(() => expect(workspaceGateReason()).toHaveValue(''));
  expect(query().get('round')).toBe(replacementId);
  expect(t.sent.map(({ request }) => request.action)).toEqual(['logLifecycle.projectMaterialAttach']);
});

it('replaces a legacy Round address with the visible default Round', async () => {
  const t = mount('&view=source&sourceFocus=2:7', 0, 'project', twoRoundRead);
  await waitFor(() => expect(query().get('round')).toBe(ID));
  expect(query().get('sourceFocus')).toBe('2:7');
  expect(t.history).not.toHaveBeenCalled();
});

it('keeps the address of a well-formed unavailable Round', async () => {
  const t = mount(`&round=${B}&stage=review&view=gate&issue=${B}&requestsPage=2`, 0, 'project');
  await waitFor(() => expect(within(container).getByRole('alert')).toHaveTextContent('주소의 차수를 찾을 수 없습니다.'));
  expect(Object.fromEntries(query())).toMatchObject({ round: B, view: 'gate', issue: B, requestsPage: '2' });
  expect(workspaceGateReason()).toBeNull();
  expect(t.history).not.toHaveBeenCalled();
  selectWorkspaceRound('3차 열림');
  expect(query().get('round')).toBe(ID);
  for (const key of ['view', 'issue', 'requestsPage']) expect(query().has(key)).toBe(false);
});

it.each(['absent', 'forbidden', 'foreign detail', 'foreign project', 'malformed'] as const)(
  'keeps the requested subject unavailable through project/round loss (%s)', async loss => {
    const target = loss === 'malformed' ? 'invalid' : B;
    const t = mount(`&round=${target}&stage=validate&view=verify&request=${ID}&attempt=${ID}&rule=${rules[0]!.id}`,
      1, 'project', q => {
        if (q.endpoint === 'logLifecycle.roundWorkspace') {
          if (loss === 'absent') return ok({ ...twoRoundWorkspace, rounds: [historyRound] });
          if (loss === 'foreign project') return ok({ ...twoRoundWorkspace, project: { ...twoRoundWorkspace.project, id: B } });
          return ok(twoRoundWorkspace);
        }
        if (q.endpoint === 'logLifecycle.roundDetail' && loss === 'forbidden') return {
          ...ok(null), outcome: 'forbidden', recovery: { retryable: false },
        };
        if (q.endpoint === 'logLifecycle.roundDetail' && loss === 'foreign detail') return ok({ ...round, id: B, projectId: B });
        return undefined;
      });
    await waitFor(() => {
      if (loss === 'foreign project') expect(within(container).getByText('항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();
      else if (loss === 'forbidden') expect(within(container).getByText('이 Scope에 접근 권한이 없습니다')).toBeVisible();
      else expect(within(container).getByRole('alert')).toBeVisible();
    });
    expect(query().get('round')).toBe(target);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail').map(q => q.params.roundId))
      .toEqual(loss === 'foreign detail' || loss === 'forbidden' ? [B] : []);
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.requestDetail')).toBe(false);
  },
);

it('keeps the requested subject unavailable through project/round loss when the old reply is late', async () => {
  let deny = false;
  let deliver!: (result: ApiResponse<never>) => void;
  const delayed = new Promise<ApiResponse<never>>(resolve => { deliver = resolve; });
  const t = mount(`&round=${B}&stage=validate&view=verify&request=${ID}&attempt=${ID}&rule=${rules[0]!.id}`, 1, 'project', q => {
    if (q.endpoint === 'logLifecycle.roundWorkspace') return ok(twoRoundWorkspace);
    if (q.endpoint === 'logLifecycle.roundDetail' && q.params.roundId === B) return deny
      ? { ...ok(null), outcome: 'forbidden', recovery: { retryable: false } }
      : delayed;
    return undefined;
  });
  await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.roundDetail' && q.params.roundId === B)).toBe(true));
  deny = true;
  t.switchSession();
  await waitFor(() => expect(within(container).getByText('이 Scope에 접근 권한이 없습니다')).toBeVisible());
  await act(async () => { deliver(ok({ ...round, id: B })); await settleQueries(); });
  expect(within(container).getByText('이 Scope에 접근 권한이 없습니다')).toBeVisible();
  expect(query().get('round')).toBe(B);
  expect(within(container).queryByRole('dialog')).toBeNull();
  expect(t.queries.some(q => q.endpoint === 'logLifecycle.requestDetail')).toBe(false);
});

it.each(['Rule', 'issue', 'VF', 'Gate'] as const)('restores only the linked %s drawer', async linked => {
  const item = { itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'hold' };
  const title = { Rule: '규칙 상세', issue: 'Synthetic linked issue', VF: 'VF-001', Gate: 'Gate 결정' }[linked];
  const address = {
    Rule: `&rule=${rules.at(-1)!.id}&rulesPage=1`,
    issue: `&issue=${B}`,
    VF: '&vfItem=VF-001',
    Gate: '&stage=review&view=gate',
  }[linked];
  mount(`&round=${ID}&request=${ID}&attempt=${ID}${address}`, 1, 'project', q => {
    if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok(issueDetail(B, title, 'Synthetic issue body'));
    if (q.endpoint === 'logLifecycle.vfReviewItems') return ok({
      verdictRevision: 'synthetic', counts: { all: 1, pending: 0, stale: 0, hold: 1, missing: 0 }, rows: [item],
      nextCursor: null, selected: q.params.itemId ? { ...item, ...vfReadOwner(q.params), evidenceRefs: [], ruleResultIds: [], decisions: [] } : null,
      followups: { updateNeeded: false },
    });
    return undefined;
  });
  const assertDrawer = () => {
    const dialogs = within(container).getAllByRole('dialog');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toHaveAccessibleName(new RegExp(title));
  };
  await waitFor(assertDrawer);
  click(within(within(container).getByRole('dialog')).getByRole('button', { name: '상세 닫기' }));
  await waitFor(() => expect(within(container).queryByRole('dialog')).toBeNull());
  await traverse('back');
  await waitFor(assertDrawer);
});

it.each(['foreign round', 'foreign project', 'other attempt'] as const)(
  'withholds linked VF reads until the request proves the attempt owner (%s)', async mismatch => {
    const selected = mismatch === 'other attempt' ? B : ID;
    const t = mount(`&round=${ID}&stage=review&view=vf-review&request=${ID}&attempt=${selected}&vfItem=VF-001`, 1, 'project', q => {
      if (q.endpoint === 'logLifecycle.requestDetail') return ok({
        ...request(ID), roundId: mismatch === 'foreign round' ? B : ID, projectId: mismatch === 'foreign project' ? B : ID,
      });
      return undefined;
    });
    await waitFor(() => expect(text('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBe(true));
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.vfReviewItems')).toBe(false);
    expect(within(container).queryByRole('dialog')).toBeNull();
  },
);

it.each(['round', 'project'] as const)(
  'restores the earlier successful VF owner from a request-only Review address on %s', async route => {
    const address = `&request=${ID}&view=vf-review${route === 'project' ? `&round=${ID}&stage=review` : ''}`;
    const t = mount(address, 2, route, q => {
      if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
        ...twoRoundWorkspace, rounds: [{ ...historyRound, vfSnapshot: {
          requestId: B, attemptId: B, verdictRevision: 'later', itemCount: 1, pendingCount: 1, recordedAt: AT,
        } }],
      });
      if (q.endpoint === 'logLifecycle.roundDetail') return ok({
        ...round, gateAvailability: { ...round.gateAvailability, basis: {
          decisiveAttemptId: B, attempts: [{ requestId: B, attemptId: B, verdict: 'fail' }],
        } },
      });
      if (q.endpoint === 'logLifecycle.requestDetail' && q.params.requestId === B) {
        return ok({ ...request(B), createdAt: '2026-11-08T00:00:00Z' });
      }
      if (q.endpoint === 'logLifecycle.vfReviewItems') return ok({
        verdictRevision: 'earlier', counts: { all: 1, pending: 0, stale: 0, hold: 1, missing: 0 },
        rows: [{ itemId: 'VF-EARLIER', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'hold' }],
        nextCursor: null, followups: { updateNeeded: false },
      });
      return undefined;
    });
    await waitFor(() => expect(button('VF-EARLIER')).toBeVisible());
    expect(window.location.search).toBe(`?v=1${address}`);
    expect(t.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems').map(q => vfReadOwner(q.params)))
      .toEqual([expect.objectContaining({ roundId: ID, requestId: ID, attemptId: ID })]);
  },
);

it.each(['foreign round', 'foreign project', 'other attempt'] as const)(
  'withholds the linked Issue read until the request proves the attempt owner (%s)', async mismatch => {
    const t = mount(`&round=${ID}&stage=review&view=verify&request=${ID}&attempt=${mismatch === 'other attempt' ? B : ID}&issue=${B}`, 1, 'project', q => {
      if (q.endpoint === 'logLifecycle.requestDetail') return ok({
        ...request(ID), roundId: mismatch === 'foreign round' ? B : ID, projectId: mismatch === 'foreign project' ? B : ID,
      });
      return undefined;
    });
    await waitFor(() => expect(text(mismatch === 'other attempt' ? '규칙 결과 없음 · 선택한 시도는 완료된 결과가 없습니다.' : '이 차수에 속한 요청이 아닙니다.')).toBe(true));
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.validationIssueDetail')).toBe(false);
    expect(within(container).queryByRole('dialog')).toBeNull();
  },
);

it('warns for malformed Round syntax and clears dependent keys in the same recovery', async () => {
  const t = mount(`&round=malformed&stage=review&view=gate&issue=${B}&requestsPage=2`, 0, 'project');
  await waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent ?? '').toContain('malformed'));
  expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(0);
  expect(query().get('round')).toBe('malformed');
  expect(t.history).not.toHaveBeenCalled();

  click(button('초기화'));
  await waitFor(() => expect(button('검수').getAttribute('aria-pressed')).toBe('true'));
  expect(t.history).toHaveBeenCalledTimes(1);
  const recovered = new URL(String(t.history.mock.calls[0]?.[2]), location.origin).searchParams;
  for (const key of ['round', 'view', 'issue', 'requestsPage']) {
    expect(recovered.has(key)).toBe(false);
    expect(query().has(key)).toBe(false);
  }
  expect(query().get('stage')).toBe('review');
  expect(workspaceGateReason()).toBeNull();
});

function closedRoundsRead(...rounds: RoundWorkspace['rounds']) {
  return (q: MenuQuery<Record<string, unknown>>) => q.endpoint === 'logLifecycle.roundWorkspace' ? ok({
    project: { ...project, softwareLabel: null, openRound: null, nextRoundSeq: 7 },
    materials: { rows: [] }, rounds,
  } satisfies RoundWorkspace) : undefined;
}

it.each(['direct load', 'Back', 'malformed reset'])('recovers a concrete Logs address to readable files on %s', async arrival => {
  let roundVisible = arrival === 'Back';
  const address = arrival === 'malformed reset' ? 'malformed' : ID;
  const t = mount(`&round=${address}&stage=logs`, 0, 'project', q => {
    if (q.endpoint === 'logLifecycle.roundLogInspect') return ok({ rows: [{ attachmentId: ID, ok: true }] });
    return closedRoundsRead(...(roundVisible ? [{ ...historyRound, status: 'closed' }] : []), historicalRound)(q);
  }, { uploadFile: async file => ({
    outcome: 'ok', data: { id: ID, name: file.name, size: file.file.size, mimeType: 'application/zip' },
    fieldErrors: [], version: null, replayed: false, correlationId: 'log-upload',
  }) });
  if (arrival === 'Back') {
    await waitFor(() => expect(roundSelector()).toHaveTextContent('3차 종료'));
    selectWorkspaceRound('7차 로그 올리기');
    const picker = element('input[accept=".gz,.zip"]');
    fireEvent.change(picker, { target: { files: [new File(['synthetic'], 'held.zip', { type: 'application/zip' })] } });
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundOpen'));
    roundVisible = false;
    await act(async () => t.sent[0]!.resolve({
      outcome: 'unknown', data: null, fieldErrors: [], version: null, replayed: false, correlationId: 'held-upload',
    }));
    await waitFor(() => expect(button('계속')).toBeEnabled());
    await traverse('back');
  } else if (arrival === 'malformed reset') {
    await waitFor(() => expect(button('초기화')).toBeEnabled());
    click(button('초기화'));
  }
  await waitFor(() => expect(within(container).getByRole('heading', { name: '2차 로그' })).toBeVisible());
  expect(button('로그')).toHaveAttribute('aria-pressed', 'true');
  expect(roundSelector()).toHaveTextContent('2차 종료');
  expect(query().get('round')).toBe(B);
  expect(within(container).queryByRole('heading', { name: '7차 로그 올리기' })).toBeNull();
  expect(within(container).queryByRole('button', { name: '계속' })).toBeNull();
});

it('keeps a missing round Logs address read-only until the user chooses upload', async () => {
  mount(`&round=${ID}&stage=logs`, 0, 'project', closedRoundsRead());
  await waitFor(() => expect(within(container).getByRole('alert')).toHaveTextContent('주소의 차수를 찾을 수 없습니다.'));
  expect(within(container).queryByRole('heading', { name: '7차 로그 올리기' })).toBeNull();
  selectWorkspaceRound('7차 로그 올리기');
  expect(within(container).getByRole('heading', { name: '7차 로그 올리기' })).toBeVisible();
});

it.each(['rule', 'defect'])('replaces the workspace Gate with the selected %s and restores it on Back', async kind => {
  function expectDetail() {
    expect(workspaceGateReason()).toBeNull();
    expect(query().get('view')).toBe('verify');
    expect(query().get('stage')).toBe('review');
    if (kind === 'rule') {
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('규칙 상세');
      expect(query().get('rule')).toBe(rules[1]!.id);
    } else {
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('합성 결함 설명');
      expect(query().get('issue')).toBe(B);
    }
  }
  try {
    const gateRead = (q: MenuQuery<Record<string, unknown>>) => q.endpoint === 'logLifecycle.roundDetail' ? ok({
      ...round,
      gateAvailability: { ...round.gateAvailability,
        basis: { decisiveAttemptId: ID, attempts: [{ requestId: ID, attemptId: ID, verdict: 'fail' }] } },
    }) : q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [issueRow(B, '합성 결함')] })
      : q.endpoint === 'logLifecycle.validationIssueDetail' ? ok(issueDetail(B, '합성 결함', '합성 결함 설명'))
      : q.endpoint.startsWith('logLifecycle.validationIssue') ? ok({ rows: [] }) : undefined;
    mount('&view=verify', 1, 'project', gateRead);
    await openWorkspaceGate();
    typeWorkspaceGateDraft();
    if (kind === 'rule') {
      const ruleLink = () => button(/^R-002/, element('[aria-label="3차 서버 결정 근거"]'));
      await waitFor(() => expect(ruleLink()).toBeTruthy());
      click(ruleLink());
    } else {
      await waitFor(() => expect(button('합성 결함', element('[aria-label="3차 서버 결정 근거"]'))).toBeTruthy());
      click(button('합성 결함', element('[aria-label="3차 서버 결정 근거"]')));
    }
    await waitFor(expectDetail);

    await traverse('back');
    await waitFor(() => expect(workspaceGateReason()).toHaveValue(gateDraftReason));
    expect(query().get('view')).toBe('gate');
    expect(query().has('rule')).toBe(false);
    expect(query().has('issue')).toBe(false);
    await traverse('forward');
    await waitFor(expectDetail);

    const copied = query();
    copied.delete('v');
    act(() => root.unmount());
    root = createRoot(container);
    mount('&' + copied.toString(), 1, 'project', gateRead);
    await waitFor(expectDetail);
  } finally {
    extraRead = null;
  }
});

it('closes the workspace Gate for the issue composer and does not bring it back', async () => {
  try {
    extraRead = q => q.endpoint === 'logLifecycle.validationIssues' ? ok({ rows: [] }) : undefined;
    mount('&view=verify', 1, 'project', [ISSUE_CONTRIBUTE]);
    await openWorkspaceGate();
    click(button('결과·결함'));
    await waitFor(() => expect(button('항목 등록', workspaceIssues())).toBeTruthy());
    click(button('항목 등록', workspaceIssues()));
    const composer = () => element('[role="dialog"] form');
    await waitFor(() => expect(button('항목 등록', composer()).type).toBe('submit'));
    expect(query().get('view')).toBe('verify');
    act(() => composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(workspaceGateReason()).toBeNull();
    });
  } finally {
    extraRead = null;
  }
});

it('keeps the results view when the workspace Gate closes', async () => {
  mount('&view=verify', 1, 'project');
  await openWorkspaceGate();
  click(button('결과·결함'));
  await waitFor(() => expect(workspaceGateReason()).toBeNull());
  expect(query().get('view')).toBe('verify');
  expect(workspaceRoundTab('결과·결함').getAttribute('aria-selected')).toBe('true');
  await traverse('back');
  await waitFor(() => expect(workspaceGateReason()).not.toBeNull());
});

it('keeps the pending Gate decision across results and retries the original request after a reread', async () => {
  const t = mount('&view=verify', 1, 'project', twoRoundRead);
  await openWorkspaceGate();
  click(element('[role="radio"][value="rejected"]'));
  typeWorkspaceGateDraft();
  click(button('Gate 결정 기록'));
  click(button('기록', element('[role="alertdialog"]')));
  await waitFor(() => expect(t.sent[0]?.request).toMatchObject({
    action: 'logLifecycle.gateDecide', input: { roundId: ID, decision: 'rejected', reason: gateDraftReason },
  }));
  click(button('결과·결함'));
  await waitFor(() => expect(workspaceGateReason()).toBeNull());
  await act(async () => t.sent[0]!.resolve({
    outcome: 'unknown', data: null, fieldErrors: [], version: null, replayed: false, correlationId: 'gate-unknown',
  }));
  await traverse('back');
  const retry = () => within(container).getByRole('button', { name: '같은 요청 다시 확인' });
  await waitFor(() => expect(retry()).not.toHaveAttribute('aria-disabled'));
  expect(workspaceGateReason()).toHaveValue(gateDraftReason);
  click(retry());
  await waitFor(() => expect(t.sent).toHaveLength(2));
  expect(t.sent[1]?.request).toMatchObject({ input: t.sent[0]!.request.input, idempotencyKey: t.sent[0]!.request.idempotencyKey });
});

it('shows the selected rule at a workspace Gate address without Gate permission', async () => {
  const ruleId = rules[1]!.id;
  mount(`&view=gate&request=${ID}&attempt=${ID}&rule=${ruleId}`, 1, 'project', [], { omitGatePermission: true });
  await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent ?? '').toContain('규칙 상세'));
  expect(workspaceGateReason()).toBeNull();
});

it('lets the single failure row grow with the validation panel', async () => {
  mount('&stage=validate', 1, 'project', q => {
    if (q.endpoint === 'logLifecycle.roundDetail') return ok({
      ...round,
      gateAvailability: { ...round.gateAvailability,
        basis: { decisiveAttemptId: ID, attempts: [{ requestId: ID, attemptId: ID, verdict: 'fail' }] } },
    });
    if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: [rules[1]], total: 1 });
    return undefined;
  });
  await waitFor(() => {
    const table = element('section[aria-label="실패 규칙"] [role="table"]');
    expect(table.parentElement?.hasAttribute('data-table-auto-fit')).toBe(false);
    expect(table.parentElement?.style.maxHeight).toBe('');
    expect(table.closest('[class~="[&_.scrollbar-panel]:overflow-y-hidden"]')).not.toBeNull();
  });
});

it('opens legacy materials in the summary and falls back from an unknown step', async () => {
  const t = mount('&stage=materials', 0, 'project', twoRoundRead);
  const materials = () => button('설비 자료 0개');
  await waitFor(() => expect(materials()).toHaveAttribute('aria-expanded', 'true'));
  expect(button('자동 검증').getAttribute('aria-pressed')).toBe('true');
  expect(within(container).getByRole('heading', { name: '3차 자동 검증' })).toBeVisible();
  expect(t.sent).toHaveLength(0);
  act(() => root.unmount());
  root = createRoot(container);
  mount('&stage=unknown-step', 0, 'project', twoRoundRead);
  await waitFor(() => expect(button('자동 검증').getAttribute('aria-pressed')).toBe('true'));
  expect(materials()).toHaveAttribute('aria-expanded', 'false');
});

it('keeps the empty Gate step selected before a Round exists', async () => {
  mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? ok({
    project: { ...project, softwareLabel: null, openRound: null }, materials: { rows: [] }, rounds: [],
  } satisfies RoundWorkspace) : undefined);
  await waitFor(() => expect(button('로그')).toHaveAttribute('aria-pressed', 'true'));
  click(button('Gate'));
  expect(button('Gate')).toHaveAttribute('aria-pressed', 'true');
  expect(within(container).getByRole('heading', { name: 'Gate' })).toBeVisible();
  expect(query().has('round')).toBe(false);
});

it('confirms the open Round independently of selecting the next upload', async () => {
  let closing = false;
  const t = mount('&stage=send', 0, 'project', q => {
    if (closing && q.endpoint === 'logLifecycle.roundWorkspace') return ok({
      project: { ...project, softwareLabel: null, openRound: null, nextRoundSeq: 7 },
      materials: { rows: [] }, rounds: [{ ...historyRound, status: 'closed' }, historicalRound],
    } satisfies RoundWorkspace);
    return twoRoundRead(q);
  });
  await waitFor(() => expect(button('차수 종료')).toBeEnabled());
  click(button('차수 종료'));
  await waitFor(() => expect(button('차수 종료', element('[role="dialog"]'))).toBeEnabled());
  expect(t.sent).toHaveLength(0);
  click(button('차수 종료', element('[role="dialog"]')));
  await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.roundClose', input: { id: ID }, expectedVersion: '1' }));
  closing = true;
  await act(async () => t.sent[0]!.resolve({
    outcome: 'ok', data: { version: '2' }, fieldErrors: [], version: '2', replayed: false, correlationId: 'close',
  }));
  await waitFor(() => expect(roundSelector()).toHaveTextContent('3차 종료'));
  expect(within(container).getByRole('heading', { name: '3차 결과 정리' })).toBeVisible();
  expect(within(container).queryByRole('button', { name: '차수 종료' })).toBeNull();
  selectWorkspaceRound('7차 로그 올리기');
  expect(within(container).getByRole('heading', { name: '7차 로그 올리기' })).toBeVisible();
  expect(query().has('round')).toBe(false);
  expect(t.sent).toHaveLength(1);
});

it.each(['unknown', 'conflict'] as const)('suspends close during a reread and keeps the %s response', async outcome => {
  let resolveWorkspace!: (response: ApiResponse<never>) => void;
  let resolveDetail!: (response: ApiResponse<never>) => void;
  const workspaceRead = new Promise<ApiResponse<never>>(resolve => { resolveWorkspace = resolve; });
  const detailRead = new Promise<ApiResponse<never>>(resolve => { resolveDetail = resolve; });
  let rereading = false;
  const t = mount('&stage=send', 0, 'project', q => {
    if (rereading && q.endpoint === 'logLifecycle.roundWorkspace') return workspaceRead;
    if (rereading && q.endpoint === 'logLifecycle.roundDetail') return detailRead;
    return twoRoundRead(q);
  });
  const dialog = () => within(document.body).getByRole('dialog');
  const confirm = () => within(dialog()).getByRole('button', { name: '차수 종료' });
  await waitFor(() => expect(button('차수 종료')).toBeEnabled());
  click(button('차수 종료'));
  await waitFor(() => expect(confirm()).toBeEnabled());
  click(confirm());
  await waitFor(() => expect(t.sent[0]?.request).toMatchObject({ action: 'logLifecycle.roundClose', input: { id: ID }, expectedVersion: '1' }));
  rereading = true;
  await act(async () => t.sent[0]!.resolve({
    outcome, data: null, fieldErrors: [], version: null, replayed: false, correlationId: 'close-reread',
  }));
  const feedback = () => within(dialog()).getByRole('alert');
  const retry = () => within(dialog()).getByRole('button', { name: '같은 요청 다시 확인' });
  await waitFor(() => expect(feedback()).toBeVisible());
  expect(confirm()).toBeDisabled();
  expect(within(dialog()).getByRole('button', { name: '닫기' })).toBeEnabled();
  if (outcome === 'unknown') expect(retry()).toHaveAttribute('aria-disabled', 'true');
  expect(t.sent).toHaveLength(1);
  await act(async () => resolveWorkspace(ok(twoRoundWorkspace)));
  await waitFor(() => expect(roundSelector()).toHaveTextContent('3차 열림'));
  expect(confirm()).toBeDisabled();
  if (outcome === 'unknown') expect(retry()).toHaveAttribute('aria-disabled', 'true');
  await act(async () => resolveDetail(ok({ ...round, version: outcome === 'conflict' ? '2' : '1' })));
  if (outcome === 'unknown') {
    await waitFor(() => expect(retry()).not.toHaveAttribute('aria-disabled'));
    click(retry());
    await waitFor(() => expect(t.sent[1]?.request).toMatchObject({
      input: t.sent[0]!.request.input, idempotencyKey: t.sent[0]!.request.idempotencyKey, expectedVersion: '1',
    }));
  } else {
    await waitFor(() => expect(confirm()).toBeEnabled());
    expect(feedback()).toHaveTextContent('다른 변경이 먼저 저장되었습니다.');
    click(confirm());
    await waitFor(() => expect(t.sent[1]?.request).toMatchObject({ input: { id: ID }, expectedVersion: '2' }));
  }
});

describe('standalone Round Gate VF summary', () => {
  const earlier = { requestId: ID, attemptId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
  const decisive = { requestId: B, attemptId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
  const gateSummary = /Gate 결정과 별개/;
  const earlierHeader = /로그 검증 결정 필요 9 · 근거 변경 0/;
  const gateDrawer = () => element('[role="dialog"]');
  const reviewItem = {
    itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', pending: true,
    decisionVersion: 0, binding: { verdictRevision: 'synthetic', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
      membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64) },
    evidenceRefs: [], ruleResultIds: [], checkIds: [], decisions: [],
  };

  function standalone({ gate = 'ok', view = 'ok' }: {
    gate?: 'ok' | 'forbidden' | 'error' | 'no-basis'; view?: 'ok' | 'forbidden' | 'error';
  } = {}) {
    const basis = gate === 'no-basis' ? null : {
      decisiveAttemptId: decisive.attemptId, attempts: [{ ...decisive, verdict: 'fail' }, { ...earlier, verdict: 'fail' }],
    };
    return mount('', 2, 'round', q => {
      if (q.endpoint === 'logLifecycle.roundDetail') return ok({ ...round, gateAvailability: { ...round.gateAvailability, basis } });
      if (q.endpoint === 'logLifecycle.requestDetail') {
        const target = [earlier, decisive].find(pair => pair.requestId === q.params.requestId);
        return ok(target ? { ...request(target.requestId), attempts: [attempt(target.attemptId)] } : null);
      }
      if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
      const target = [earlier, decisive].find(pair => pair.requestId === q.params.requestId && pair.attemptId === q.params.attemptId);
      if (!target) return ok(null);
      const outcome = target === decisive ? gate : view;
      if (outcome === 'forbidden' || outcome === 'error') {
        return { ...ok(null), outcome, recovery: { retryable: true } };
      }
      const pending = target === earlier ? 9 : 1;
      return ok({ verdictRevision: 'synthetic', counts: { all: pending, pending, stale: 0, hold: 0, missing: 0 },
        rows: [reviewItem], selected: q.params.itemId ? { ...reviewItem, ...vfReadOwner(q.params) } : null, nextCursor: null, canDecide: true, followups: { updateNeeded: false } });
    });
  }

  const vfReads = (host: ReturnType<typeof standalone>, since: number, limit: number) => host.queries.slice(since)
    .filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.limit === limit)
    .map(({ params: { requestId, attemptId } }) => ({ requestId, attemptId }));

  async function selectEarlier() {
    await ready();
    activateRoundTab('설정·이력');
    click(button(earlier.requestId.slice(0, 8), requestsRegion()));
    await waitFor(() => expect(button('시도 1')).toBeEnabled());
    click(button('시도 1'));
    expect(query().get('request')).toBe(earlier.requestId);
    expect(query().get('attempt')).toBe(earlier.attemptId);
  }

  it('reads and opens the decisive pair from Gate and keeps the earlier counts in the header', async () => {
    const host = standalone();
    await selectEarlier();
    await waitFor(() => expect(button(earlierHeader)).toBeVisible());
    const beforeGate = host.queries.length;
    click(button('Gate 결정'));
    const summary = () => button(gateSummary, gateDrawer());
    await waitFor(() => expect(summary()).toHaveTextContent(/결정 필요 1 ·/));
    expect(vfReads(host, beforeGate, 1)).toEqual([decisive]);
    expect(button(earlierHeader)).toBeVisible();

    const beforeReview = host.queries.length;
    click(summary());
    await waitFor(() => expect(button('VF-001')).toBeVisible());
    expect(query().get('request')).toBe(decisive.requestId);
    expect(query().get('attempt')).toBe(decisive.attemptId);
    expect(vfReads(host, beforeReview, 25)).toEqual([decisive]);
  });

  it('shares one protected read when Gate and the standalone header show the same pair', async () => {
    const host = standalone();
    const header = () => button('로그 검증 결정 필요 1 · 근거 변경 0');
    await waitFor(() => expect(header()).toBeVisible());
    await act(async () => { await settleQueries(); });
    const beforeGate = host.queries.length;
    click(button('Gate 결정'));
    await waitFor(() => expect(button(gateSummary, gateDrawer())).toHaveTextContent(/결정 필요 1 ·/));
    await act(async () => { await settleQueries(); });
    expect(vfReads(host, beforeGate, 1)).toEqual([]);
    expect(header()).toBeVisible();
  });

  it.each(['forbidden', 'error'] as const)('keeps the decisive Gate summary when the earlier view returns %s', async outcome => {
    const host = standalone({ view: outcome });
    await selectEarlier();
    const unavailableHeader = () => button(/로그 검증 · /);
    await waitFor(() => expect(unavailableHeader()).toBeVisible());
    const beforeGate = host.queries.length;
    click(button('Gate 결정'));
    await waitFor(() => expect(button(gateSummary, gateDrawer())).toHaveTextContent(/결정 필요 1 ·/));
    expect(vfReads(host, beforeGate, 1)).toEqual([decisive]);
    expect(unavailableHeader()).toBeVisible();
  });

  it.each(['forbidden', 'error', 'no-basis'] as const)('omits the Gate summary on %s and preserves the earlier review draft', async outcome => {
    const host = standalone({ gate: outcome });
    await selectEarlier();
    await waitFor(() => expect(button(earlierHeader)).toBeVisible());
    click(button(earlierHeader));
    await waitFor(() => expect(button('VF-001')).toBeVisible());
    click(button('VF-001'));
    const reason = () => within(element('[data-testid="vf-review-drawer"]')).getByLabelText(/사유 \(한 줄\)/);
    await waitFor(() => expect(reason()).toBeEnabled());
    fireEvent.change(reason(), { target: { value: '합성 초안' } });
    click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
    const beforeGate = host.queries.length;
    click(button('Gate 결정'));
    await waitFor(() => expect(gateDrawer()).toBeVisible());
    await act(async () => { await settleQueries(); });
    expect(within(gateDrawer()).queryByRole('button', { name: gateSummary })).toBeNull();
    const gateReads = vfReads(host, beforeGate, 1).filter(pair => pair.requestId !== earlier.requestId);
    expect(gateReads).toEqual(outcome === 'no-basis' ? [] : [decisive]);
    const headerRemainedAnswered = earlierHeader.test(element('[data-testid="result-first-workbench"]').textContent ?? '');

    click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
    activateRoundTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-001')).toBeVisible());
    click(button('VF-001'));
    await waitFor(() => expect(reason()).toHaveValue('합성 초안'));
    expect(headerRemainedAnswered).toBe(true);
  });
});

describe('Round owner lifetime', () => {
  const reason = workspaceGateReason;
  const retryName = '같은 요청 다시 확인';
  const readRetry = '다시 시도';
  const gateRecorded = 'Gate 결정을 기록했습니다.';
  const rejectedRead = (outcome: 'forbidden' | 'error' | 'timeout'): ApiResponse<never> => ({
    ...ok(null), outcome, recovery: { retryable: true },
  });
  const reply = (outcome: 'ok' | 'unknown'): ActionResponse<unknown> => ({
    outcome, data: null, fieldErrors: [], version: null, replayed: false, correlationId: 'synthetic-lifetime',
  });
  function host(route: 'project' | 'round', search: string, read: NonNullable<typeof extraRead> = () => undefined) {
    return mount(search, 1, route, q => read(q) ?? twoRoundRead(q), { probes: true, contribute: true });
  }
  type Host = ReturnType<typeof host>;
  const answer = (t: Host, index: number, outcome: 'ok' | 'unknown') => act(async () => t.sent[index]!.resolve(reply(outcome)));
  const standaloneGate = async () => {
    await waitFor(() => expect(button('Gate 결정')).toBeEnabled());
    click(button('Gate 결정'));
    await waitFor(() => expect(reason()).not.toBeNull());
  };
  async function sendGate(t: Host, decision: 'approved' | 'rejected' = 'rejected') {
    click(element(`[role="radio"][value="${decision}"]`));
    typeWorkspaceGateDraft();
    click(button('Gate 결정 기록'));
    click(button('기록', element('[role="alertdialog"]')));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.gateDecide'));
  }
  async function sendClose(t: Host) {
    await waitFor(() => expect(button('차수 종료')).toBeEnabled());
    click(button('차수 종료'));
    await waitFor(() => expect(button('차수 종료', element('[role="dialog"]'))).toBeEnabled());
    click(button('차수 종료', element('[role="dialog"]')));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundClose'));
  }
  async function retryWrite(t: Host) {
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    click(button(retryName));
    await waitFor(() => expect(t.sent).toHaveLength(2));
    expect(t.sent[1]?.request).toBe(t.sent[0]?.request);
  }
  async function retryRead() {
    await waitFor(() => expect(button(readRetry)).toBeEnabled());
    click(button(readRetry));
  }
  const emptyGate = () => {
    expect(reason()).toHaveValue('');
    expect(text(retryName)).toBe(false);
    expect(text(gateRecorded)).toBe(false);
  };

  it('S1 discards an unknown standalone Gate result on round denial', async () => {
    let denied = false;
    const t = host('round', '', q => q.endpoint === 'logLifecycle.roundDetail' && denied ? rejectedRead('forbidden') : undefined);
    await standaloneGate();
    await sendGate(t);
    denied = true;
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(document.body).toHaveTextContent('이 Scope에 접근 권한이 없습니다'));
    denied = false;
    await t.refresh('roundDetail');
    await waitFor(emptyGate);
    expect(t.sent).toHaveLength(1);
  });

  it.each(['denied', 'mismatched'] as const)('S2/S3 discards a standalone Gate draft on %s project read', async problem => {
    let blocked = false;
    const t = host('round', '', q => q.endpoint === 'logLifecycle.projectDetail' && blocked
      ? problem === 'denied' ? rejectedRead('forbidden') : ok({ ...project, id: B })
      : undefined);
    await standaloneGate();
    typeWorkspaceGateDraft();
    blocked = true;
    await t.refresh('projectDetail');
    await waitFor(() => expect(reason()).toBeNull());
    blocked = false;
    await t.refresh('projectDetail');
    await waitFor(emptyGate);
  });

  it.each(['permission_denied', 'session_required'])('S4 discards a standalone Gate draft after server reason %s', async permission => {
    let blocked = false;
    const t = host('round', '', q => q.endpoint === 'logLifecycle.roundDetail' && blocked
      ? ok({ ...round, gateAvailability: { ...round.gateAvailability, reasons: [permission] } })
      : undefined);
    await standaloneGate();
    typeWorkspaceGateDraft();
    blocked = true;
    await t.refresh('roundDetail');
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail')).toHaveLength(2));
    blocked = false;
    await t.refresh('roundDetail');
    await waitFor(emptyGate);
  });

  it('S5 discards a standalone Gate draft across a client permission flip', async () => {
    const t = host('round', '');
    await standaloneGate();
    typeWorkspaceGateDraft();
    t.setLivePermission(GATE_DECIDE, false);
    await waitFor(() => expect(reason()).toBeNull());
    t.setLivePermission(GATE_DECIDE, true);
    await standaloneGate();
    await waitFor(emptyGate);
  });

  it.each(['error', 'timeout'] as const)('S6 keeps the standalone Gate retry after a read %s', async outcome => {
    let failed = false;
    const t = host('round', '', q => q.endpoint === 'logLifecycle.roundDetail' && failed ? rejectedRead(outcome) : undefined);
    await standaloneGate();
    await sendGate(t);
    failed = true;
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(reason()).toBeDisabled());
    expect(reason()).toHaveValue(gateDraftReason);
    failed = false;
    await retryRead();
    await retryWrite(t);
  });

  it('S7 keeps a standalone Gate on the closed current round', async () => {
    const t = host('round', '', q => q.endpoint === 'logLifecycle.roundDetail' ? ok({ ...round, status: 'closed' }) : undefined);
    await standaloneGate();
    await sendGate(t);
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(reason()).toHaveValue(gateDraftReason));
    await retryWrite(t);
  });

  it('keeps a linked project Gate on the closed current round with the original retry key', async () => {
    const t = host('project', `&round=${ID}&stage=review&view=gate`, q => {
      if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
        ...twoRoundWorkspace, project: { ...twoRoundWorkspace.project, openRound: null },
        rounds: [{ ...historyRound, status: 'closed' }],
      });
      if (q.endpoint === 'logLifecycle.roundDetail') return ok({ ...round, status: 'closed' });
      return undefined;
    });
    await waitFor(() => expect(reason()).not.toBeNull());
    await sendGate(t);
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(reason()).toHaveValue(gateDraftReason));
    await retryWrite(t);
  });

  const linkedAddress = `&round=${ID}&stage=review&view=gate&request=${ID}&attempt=${ID}`;
  const gateDialog = () => within(container).getByRole('dialog', { name: 'Gate 결정' });
  const linkedRequest = { ...request(ID), attempts: [attempt(ID), { ...attempt(B), attemptNo: 2 }] };
  const closeLinkedGate = () => click(within(gateDialog()).getByRole('button', { name: '상세 닫기' }));

  const exactResults = `&round=${ID}&stage=validate&view=verify&request=${ID}&attempt=${ID}`;
  async function openResultsGate() {
    await waitFor(() => expect(button('Gate 결정')).toBeEnabled());
    button('Gate 결정').focus();
    click(button('Gate 결정'));
    await waitFor(() => expect(reason()).toBeEnabled());
    expect(query().get('stage')).toBe('review');
  }

  it('preserves the same exact Gate write across Results and browser history', async () => {
    const t = host('project', exactResults, q =>
      q.endpoint === 'logLifecycle.requestDetail' ? ok(linkedRequest) : undefined);
    await openResultsGate();
    await sendGate(t);
    await traverse('back');
    expect(query().get('stage')).toBe('validate');
    await waitFor(() => expect(reason()).toBeNull());
    await answer(t, 0, 'unknown');
    expect(text(retryName)).toBe(false);
    expect(t.sent).toHaveLength(1);
    const restoredFocus = document.activeElement === button('Gate 결정');
    await traverse('forward');
    expect(query().get('stage')).toBe('review');
    await waitFor(() => expect(reason()).toHaveValue(gateDraftReason));
    await retryWrite(t);
    expect(t.sent[1]?.request.input).toMatchObject({ roundId: ID });
    expect(t.sent[1]?.request.idempotencyKey).toBe(t.sent[0]?.request.idempotencyKey);
    expect(restoredFocus).toBe(true);
  });

  it.each(['subject', 'admission'] as const)('clears a Gate write on subject or admission loss (%s)', async loss => {
    let denied = false;
    const t = host('project', exactResults, q => q.endpoint === 'logLifecycle.requestDetail'
      ? denied ? rejectedRead('forbidden') : ok(linkedRequest)
      : undefined);
    await openResultsGate();
    await sendGate(t);
    await traverse('back');
    await answer(t, 0, 'unknown');
    // A closed Gate still owns the receipt. Prove that this is the write being retired.
    await traverse('forward');
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    const staleRetry = button(retryName);
    await traverse('back');
    if (loss === 'subject') {
      act(() => {
        window.history.replaceState(window.history.state, '', `?v=1${exactResults.replace(`attempt=${ID}`, `attempt=${B}`)}`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => expect(within(container).getByRole('table', { name: '규칙 결과' })).toBeVisible());
      expect(query().get('attempt')).toBe(B);
    } else {
      denied = true;
      await t.refresh('roundResults');
      await waitFor(() => expect(document.body).toHaveTextContent('이 Scope에 접근 권한이 없습니다'));
      denied = false;
      await t.refresh('roundResults');
    }
    await traverse('forward');
    expect(query().get('attempt')).toBe(ID);
    await waitFor(emptyGate);
    click(staleRetry);
    expect(t.sent).toHaveLength(1);
  });

  function migratedClosedRound(kind: 'eligible' | 'historical' | 'denied', address: 'exact' | 'bare' = 'exact') {
    const selected = kind === 'historical' ? historicalRound : { ...historyRound, status: 'closed' };
    const reasons = kind === 'eligible' ? [] : [kind === 'denied' ? 'permission_denied' : 'round_not_current'];
    const decisions = kind === 'eligible' ? {
      ...round.gateAvailability.decisions,
      rejected: { allowed: false, reasons: ['verdict_not_fail'] }, exception: { allowed: false, reasons: ['verdict_not_fail'] },
    } : Object.fromEntries(['approved', 'rejected', 'exception'].map(decision => [decision, { allowed: false, reasons }]));
    const search = address === 'exact' ? `&view=verify&request=${ID}&attempt=${ID}` : '';
    return mount(search, 1, 'round', q => {
      if (q.endpoint === 'logLifecycle.roundWorkspace') return ok({
        ...twoRoundWorkspace,
        project: kind === 'historical' ? twoRoundWorkspace.project : { ...twoRoundWorkspace.project, openRound: null },
        rounds: kind === 'historical' ? twoRoundWorkspace.rounds : [selected],
      });
      if (q.endpoint === 'logLifecycle.roundDetail') return ok({
        ...round, ...selected, gateAvailability: { ...round.gateAvailability, reasons, decisions, basis: {
          decisiveAttemptId: ID, attempts: [{ requestId: ID, attemptId: ID, verdict: 'pass' }],
        } },
      });
      if (q.endpoint === 'logLifecycle.requestDetail') return ok({
        ...request(ID), roundId: selected.id, latestVerdict: 'pass', attempts: [{ ...attempt(ID), verdict: 'pass' }],
      });
      return undefined;
    }, { roundPath: `/logDev/log-model-round/${ID}/${selected.id}`, migrateRound: true });
  }

  it('offers Gate from migrated Results for the eligible closed current Round', async () => {
    const t = migratedClosedRound('eligible');
    await waitFor(() => expect(window.location.pathname).toBe(`/logDev/log-model-project/${ID}`));
    await openResultsGate();
    click(element('[role="radio"][value="approved"]'));
    typeWorkspaceGateDraft();
    click(button('Gate 결정 기록'));
    click(button('기록', element('[role="alertdialog"]')));
    await waitFor(() => expect(t.sent[0]?.request.input).toMatchObject({ roundId: ID, decision: 'approved' }));
  });

  it.each(['historical', 'denied'] as const)('keeps historical or denied migrated Gate read only (%s)', async kind => {
    const t = migratedClosedRound(kind);
    await waitFor(() => expect(window.location.pathname).toBe(`/logDev/log-model-project/${ID}`));
    await waitFor(() => expect(within(container).getByRole('table', { name: '규칙 결과' })).toBeVisible());
    expect(within(container).queryByRole('button', { name: 'Gate 결정' })).toBeNull();
    click(button('Gate'));
    await waitFor(() => expect(query().get('view')).toBe('gate'));
    expect(reason()).toBeNull();
    expect(t.sent).toHaveLength(0);
  });

  const expectBareAddress = (roundId: string, stage: string, view: string) => {
    expect(window.location.pathname).toBe(`/logDev/log-model-project/${ID}`);
    expect(Object.fromEntries(query())).toMatchObject({ round: roundId, stage, view });
    expect(query().has('request')).toBe(false);
    expect(query().has('attempt')).toBe(false);
  };

  async function openBareGate() {
    await waitFor(() => expect(button('Gate 결정')).toBeEnabled());
    button('Gate 결정').focus();
    click(button('Gate 결정'));
    expectBareAddress(ID, 'review', 'gate');
    await waitFor(() => expect(reason()).toBeInTheDocument());
  }

  it('keeps a bare migrated closed Round Gate write across Back and Forward', async () => {
    const t = migratedClosedRound('eligible', 'bare');
    await waitFor(() => expectBareAddress(ID, 'validate', 'verify'));
    await openBareGate();
    await sendGate(t, 'approved');
    await traverse('back');
    expectBareAddress(ID, 'validate', 'verify');
    await waitFor(() => expect(reason()).toBeNull());
    await answer(t, 0, 'unknown');
    expect(t.sent).toHaveLength(1);
    expect(text(retryName)).toBe(false);
    const restoredFocus = document.activeElement === button('Gate 결정');

    await traverse('forward');
    expectBareAddress(ID, 'review', 'gate');
    await waitFor(() => expect(reason()).toHaveValue(gateDraftReason));
    await retryWrite(t);
    expect(t.sent[1]?.request.input).toMatchObject({ roundId: ID, decision: 'approved' });
    expect(t.sent[1]?.request.idempotencyKey).toBe(t.sent[0]?.request.idempotencyKey);
    expect(restoredFocus).toBe(true);
  });

  it('keeps a bare migrated closed Round Gate receipt after drawer close and reopen', async () => {
    const t = migratedClosedRound('eligible', 'bare');
    await openBareGate();
    await sendGate(t, 'approved');
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    const originalReceipt = within(gateDialog()).getByRole('alert').textContent;
    closeLinkedGate();
    await waitFor(() => expect(reason()).toBeNull());
    expectBareAddress(ID, 'review', 'verify');
    expect(t.sent).toHaveLength(1);

    await openBareGate();
    expect(reason()).toHaveValue(gateDraftReason);
    expect(within(gateDialog()).getByRole('alert').textContent).toBe(originalReceipt);
    await retryWrite(t);
    await answer(t, 1, 'unknown');
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    click(button(retryName));
    await waitFor(() => expect(t.sent).toHaveLength(3));
    expect(t.sent.map(({ request }) => request.idempotencyKey)).toEqual(Array(3).fill(t.sent[0]!.request.idempotencyKey));
  });

  it('retires a bare migrated closed Round Gate receipt on live grant loss', async () => {
    const t = migratedClosedRound('eligible', 'bare');
    await openBareGate();
    await sendGate(t, 'approved');
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    const staleRetry = button(retryName);
    closeLinkedGate();
    await waitFor(() => expect(reason()).toBeNull());

    t.setLivePermission(GATE_DECIDE, false);
    await waitFor(() => expect(within(container).queryByRole('button', { name: 'Gate 결정' })).toBeNull());
    expectBareAddress(ID, 'review', 'verify');
    t.setLivePermission(GATE_DECIDE, true);
    await openBareGate();
    await waitFor(emptyGate);
    click(staleRetry);
    expect(t.sent).toHaveLength(1);
    await sendGate(t, 'approved');
    await waitFor(() => expect(t.sent).toHaveLength(2));
    expect(t.sent[1]?.request.idempotencyKey).not.toBe(t.sent[0]?.request.idempotencyKey);
  });

  it.each(['eligible', 'historical', 'denied'] as const)('keeps the ordinary workspace Gate read-only from a bare migrated closed Round (%s)', async kind => {
    const t = migratedClosedRound(kind, 'bare');
    const roundId = kind === 'historical' ? B : ID;
    await waitFor(() => expectBareAddress(roundId, 'validate', 'verify'));
    if (kind !== 'eligible') {
      expect(within(container).queryByRole('button', { name: 'Gate 결정' })).toBeNull();
    }
    click(button('Gate'));
    await waitFor(() => expect(query().get('view')).toBe('gate'));
    expect(query().get('stage')).not.toBe('review');
    expect(reason()).toBeNull();
    expect(t.sent).toHaveLength(0);
  });

  it('restores the exact linked Gate draft and retry on Back after closing', async () => {
    const t = host('project', linkedAddress, q =>
      q.endpoint === 'logLifecycle.requestDetail' ? ok(linkedRequest) : undefined);
    await waitFor(() => expect(reason()).toBeEnabled());
    await sendGate(t);
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    const originalReceipt = within(gateDialog()).getByRole('alert').textContent;
    const originalAddress = window.location.href;
    const closedQuery = query();
    closedQuery.set('view', 'verify');
    closedQuery.sort();
    const originalKey = t.sent[0]!.request.idempotencyKey;

    closeLinkedGate();
    await waitFor(() => expect(reason()).toBeNull());
    expect(within(container).queryByRole('dialog', { name: 'Gate 결정' })).toBeNull();
    const actualClosedQuery = query();
    actualClosedQuery.sort();
    expect(actualClosedQuery.toString()).toBe(closedQuery.toString());
    expect(window.location.pathname).toBe(new URL(originalAddress).pathname);

    await traverse('back');
    expect(window.location.href).toBe(originalAddress);
    await waitFor(() => expect(reason()).toHaveValue(gateDraftReason));
    expect(within(gateDialog()).getByRole('alert').textContent).toBe(originalReceipt);
    await retryWrite(t);
    expect(t.sent[1]!.request.idempotencyKey).toBe(originalKey);
  });

  it('keeps a linked Gate action answered while closed through pending exact reproof', async () => {
    const pending = deferred<ApiResponse<never>>();
    let reprove = false;
    const t = host('project', linkedAddress, q => {
      if (q.endpoint === 'logLifecycle.requestDetail') return reprove ? pending.promise : ok(linkedRequest);
      return undefined;
    });
    await waitFor(() => expect(reason()).toBeEnabled());
    await sendGate(t);
    closeLinkedGate();
    await waitFor(() => expect(reason()).toBeNull());

    reprove = true;
    await t.refresh('roundResults');
    await answer(t, 0, 'unknown');
    await traverse('back');
    await waitFor(() => expect(gateDialog()).toBeVisible());
    expect(reason()).toBeNull();
    expect(text(retryName)).toBe(false);
    expect(t.sent).toHaveLength(1);

    await act(async () => pending.resolve(ok(linkedRequest)));
    await waitFor(() => expect(reason()).toHaveValue(gateDraftReason));
    await retryWrite(t);
  });

  it('retires a closed linked Gate on exact request denial before access returns', async () => {
    let denied = false;
    const t = host('project', linkedAddress, q => {
      if (q.endpoint === 'logLifecycle.requestDetail') return denied ? rejectedRead('forbidden') : ok(linkedRequest);
      return undefined;
    });
    await waitFor(() => expect(reason()).toBeEnabled());
    await sendGate(t);
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    closeLinkedGate();
    await waitFor(() => expect(reason()).toBeNull());

    denied = true;
    await t.refresh('roundResults');
    await waitFor(() => expect(container).toHaveTextContent('이 Scope에 접근 권한이 없습니다'));
    denied = false;
    await t.refresh('roundResults');
    await waitFor(() => expect(container).not.toHaveTextContent('이 Scope에 접근 권한이 없습니다'));
    await traverse('back');
    await waitFor(emptyGate);
    await sendGate(t);
    await waitFor(() => expect(t.sent).toHaveLength(2));
    expect(t.sent[1]?.request.idempotencyKey).not.toBe(t.sent[0]?.request.idempotencyKey);
  });

  it('admits linked Gate editing and dispatch after the exact request and attempt arrive', async () => {
    const admission = deferred<ApiResponse<never>>();
    const t = host('project', linkedAddress, q =>
      q.endpoint === 'logLifecycle.requestDetail' ? admission.promise : undefined);
    await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.requestDetail' && q.params.requestId === ID)).toBe(true));
    expect(reason()).toBeNull();
    expect(t.sent).toHaveLength(0);
    await act(async () => admission.resolve(ok(linkedRequest)));
    await waitFor(() => expect(reason()).toBeEnabled());
    await sendGate(t);
    expect(t.sent[0]?.request.input).toMatchObject({ roundId: ID, reason: gateDraftReason });
    expect(window.location.search).toBe(`?v=1${linkedAddress}`);
  });

  it('keeps the linked Gate DOM and focus during reproof and resumes only its original retry', async () => {
    let pending: ReturnType<typeof deferred<ApiResponse<never>>> | undefined;
    const t = host('project', linkedAddress, q =>
      q.endpoint === 'logLifecycle.requestDetail' ? pending?.promise ?? ok(linkedRequest) : undefined);
    await waitFor(() => expect(reason()).toBeEnabled());
    typeWorkspaceGateDraft();
    const drawer = gateDialog();
    const close = within(drawer).getByRole('button', { name: '상세 닫기' });
    const field = reason()!;
    act(() => close.focus());
    pending = deferred();
    await t.refresh('roundResults');
    await waitFor(() => expect(field.closest('[inert]')).toBeInTheDocument());
    expect(gateDialog()).toBe(drawer);
    expect(close).toHaveFocus();
    expect(reason()).toBe(field);
    expect(field).not.toBeVisible();
    change('input[id^="gate-reason"]', 'unproved edit');
    await act(async () => pending!.resolve(ok(linkedRequest)));
    await waitFor(() => expect(reason()).toHaveValue(gateDraftReason));
    expect(reason()).toBe(field);
    expect(close).toHaveFocus();
    await sendGate(t);
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    const retry = button(retryName);
    pending = deferred();
    await t.refresh('roundResults');
    await waitFor(() => expect(retry.closest('[inert]')).toBeInTheDocument());
    click(retry);
    expect(t.sent).toHaveLength(1);
    await act(async () => pending!.resolve(ok(linkedRequest)));
    await retryWrite(t);
  });

  it.each(['denial', 'foreign answer', 'same-Round attempt retarget'] as const)(
    'retires the linked Gate draft and receipt after %s', async loss => {
      let rejected: ApiResponse<never> | undefined;
      const t = host('project', linkedAddress, q =>
        q.endpoint === 'logLifecycle.requestDetail' ? rejected ?? ok(linkedRequest) : undefined);
      await waitFor(() => expect(reason()).toBeEnabled());
      await sendGate(t);
      await answer(t, 0, 'unknown');
      await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
      const staleRetry = button(retryName);
      if (loss === 'same-Round attempt retarget') {
        act(() => {
          window.history.pushState(null, '', `?v=1${linkedAddress.replace(`attempt=${ID}`, `attempt=${B}`)}`);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await waitFor(emptyGate);
        expect(query().get('request')).toBe(ID);
        expect(query().get('attempt')).toBe(B);
        await traverse('back');
      } else {
        rejected = loss === 'denial' ? rejectedRead('forbidden') : ok({ ...linkedRequest, projectId: B });
        await t.refresh('roundResults');
        await waitFor(() => expect(reason()).toBeNull());
        rejected = undefined;
        await t.refresh('roundResults');
      }
      await waitFor(emptyGate);
      click(staleRetry);
      expect(t.sent).toHaveLength(1);
      await sendGate(t);
      await waitFor(() => expect(t.sent).toHaveLength(2));
      expect(t.sent[1]?.request.idempotencyKey).not.toBe(t.sent[0]?.request.idempotencyKey);
    },
  );

  it('S8 drops an in-flight Gate answer from a denied generation', async () => {
    let denied = false;
    const t = host('round', '', q => q.endpoint === 'logLifecycle.roundDetail' && denied ? rejectedRead('forbidden') : undefined);
    await standaloneGate();
    await sendGate(t);
    denied = true;
    await t.refresh('roundDetail');
    await waitFor(() => expect(document.body).toHaveTextContent('이 Scope에 접근 권한이 없습니다'));
    await answer(t, 0, 'ok');
    denied = false;
    await t.refresh('roundDetail');
    await waitFor(emptyGate);
    expect(t.sent).toHaveLength(1);
  });

  it('S9 keeps the standalone form visible and suspends new submits during unrelated invalidation', async () => {
    let pending = false;
    const t = host('round', '', q => q.endpoint === 'logLifecycle.roundDetail' && pending ? new Promise(() => {}) : undefined);
    await standaloneGate();
    click(element('[role="radio"][value="rejected"]'));
    typeWorkspaceGateDraft();
    t.updateProject();
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.projectUpdate'));
    pending = true;
    await answer(t, 0, 'ok');
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail')).toHaveLength(2));
    expect(reason()).toBeVisible();
    expect(reason()).toHaveValue(gateDraftReason);
    expect(button('Gate 결정 기록')).toBeDisabled();
    expect(t.sent).toHaveLength(1);
  });

  it.each([['W1', 'roundWorkspace'], ['W2', 'roundDetail']] as const)('%s keeps the workspace Gate after %s fails', async (_, endpoint) => {
    let failed = false;
    const t = host('project', '&view=verify', q => q.endpoint === `logLifecycle.${endpoint}` && failed ? rejectedRead('error') : undefined);
    await openWorkspaceGate();
    await sendGate(t);
    failed = true;
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(readRetry)).toBeEnabled());
    expect(reason()).toBeDisabled();
    expect(reason()).toHaveValue(gateDraftReason);
    expect(t.sent).toHaveLength(1);
    failed = false;
    await retryRead();
    await retryWrite(t);
  });

  it.each([['W3', 'roundWorkspace'], ['W4', 'roundDetail']] as const)('%s suspends and keeps close after %s fails', async (_, endpoint) => {
    let failed = false;
    const t = host('project', '&stage=send', q => q.endpoint === `logLifecycle.${endpoint}` && failed ? rejectedRead('error') : undefined);
    await sendClose(t);
    failed = true;
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(readRetry)).toBeEnabled());
    const drawer = element('[role="dialog"]');
    expect(button('차수 종료', drawer)).toBeDisabled();
    expect(button(retryName, drawer)).toHaveAttribute('aria-disabled', 'true');
    failed = false;
    if (endpoint === 'roundDetail') click(button(readRetry, drawer));
    else await retryRead();
    await retryWrite(t);
  });

  it.each(['forbidden', 'absent', 'closed'] as const)('W5 ends close when the round read is %s', async outcome => {
    let blocked = false;
    const t = host('project', '&stage=send', q => {
      if (q.endpoint !== 'logLifecycle.roundDetail' || !blocked) return undefined;
      if (outcome === 'forbidden') return rejectedRead('forbidden');
      return ok(outcome === 'absent' ? null : { ...round, status: 'closed' });
    });
    await sendClose(t);
    blocked = true;
    await answer(t, 0, 'unknown');
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"] form')).toBeNull();
      expect(text(retryName)).toBe(false);
    });
    const close = document.querySelector<HTMLElement>('[role="dialog"] button[aria-label="상세 닫기"]');
    if (close) click(close);
    blocked = false;
    await t.refresh('roundDetail');
    click(button('차수 종료'));
    await waitFor(() => expect(button('차수 종료', element('[role="dialog"]'))).toBeEnabled());
    expect(text(retryName)).toBe(false);
  });

  it('W7 keeps the Gate retry across two step round trips', async () => {
    const t = host('project', '&view=verify');
    await openWorkspaceGate();
    await sendGate(t);
    await answer(t, 0, 'unknown');
    for (const stage of ['검수', '자동 검증']) {
      await waitFor(() => expect(button(stage)).toBeEnabled());
      click(button(stage));
      await waitFor(() => expect(reason()).toBeNull());
      click(button('Gate'));
      await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    }
    await retryWrite(t);
  });

  it('W8 drops a workspace Gate when round detail proves closure ahead of the workspace summary', async () => {
    let closed = false;
    const t = host('project', '&view=verify', q => q.endpoint === 'logLifecycle.roundDetail' && closed
      ? ok({ ...round, status: 'closed' })
      : undefined);
    await openWorkspaceGate();
    typeWorkspaceGateDraft();
    closed = true;
    await t.refresh('roundDetail');
    await waitFor(() => {
      expect(button('Gate')).toHaveAttribute('aria-pressed', 'true');
      expect(element('section[aria-label="Gate 결정"]')).toBeVisible();
      expect(reason()).toBeNull();
    });
    closed = false;
    await t.refresh('roundDetail');
    await waitFor(emptyGate);
  });

  const vfReason = '합성 VF 결정 초안';
  const discussionDraft = '합성 Round 댓글 초안';
  const vfReasonField = () => within(element('[data-testid="vf-review-drawer"]')).getByLabelText(/사유 \(한 줄\)/);
  const discussionField = () => within(container).getByRole('textbox', { name: /차수 전체 댓글/ });
  function draftHost(read: NonNullable<typeof extraRead> = () => undefined) {
    const item = {
      itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', pending: true,
      decisionVersion: 0, binding: { verdictRevision: 'synthetic', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
        membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64) },
      evidenceRefs: [], ruleResultIds: [], checkIds: [], decisions: [],
    };
    return host('project', '&stage=review&view=vf-review', q => {
      const overridden = read(q);
      if (overridden) return overridden;
      if (q.endpoint === 'logLifecycle.vfReviewItems') return ok({
        verdictRevision: 'synthetic', counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [item],
        selected: q.params.itemId ? { ...item, ...vfReadOwner(q.params) } : null, nextCursor: null, canDecide: true, followups: { updateNeeded: false },
      });
      if (q.endpoint === 'logLifecycle.roundDiscussion') return ok({ rows: [] });
      return undefined;
    });
  }
  async function openVfDraft() {
    await waitFor(() => expect(workspaceRoundTab('로그 검증 항목')).toBeEnabled());
    activateRoundTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-001')).toBeEnabled());
    if (!document.querySelector('[data-testid="vf-review-drawer"]')) click(button('VF-001'));
    await waitFor(() => expect(vfReasonField()).toBeEnabled());
  }
  async function writeDiscussionDraft() {
    await waitFor(() => expect(workspaceRoundTab('차수 토론')).toBeEnabled());
    activateRoundTab('차수 토론');
    await waitFor(() => expect(discussionField()).toBeEnabled());
    fireEvent.change(discussionField(), { target: { value: discussionDraft } });
  }
  async function writeVfDraft() {
    await openVfDraft();
    fireEvent.change(vfReasonField(), { target: { value: vfReason } });
  }
  async function expectDrafts() {
    await openVfDraft();
    expect(vfReasonField()).toHaveValue(vfReason);
    activateRoundTab('차수 토론');
    await waitFor(() => expect(discussionField()).toHaveValue(discussionDraft));
  }

  it('W6 keeps VF and discussion drafts through a Gate permission flip', async () => {
    const t = draftHost();
    await writeDiscussionDraft();
    await writeVfDraft();
    t.setLivePermission(GATE_DECIDE, false);
    t.setLivePermission(GATE_DECIDE, true);
    await expectDrafts();
  });

  async function visitStage(stage: string) {
    click(button(stage));
    await waitFor(() => expect(button(stage)).toHaveAttribute('aria-pressed', 'true'));
    click(button('검수'));
  }

  it.each(['Gate', '자동 검증'])('F2 preserves a VF draft through the %s step', async stage => {
    draftHost();
    await writeVfDraft();
    await visitStage(stage);
    await openVfDraft();
    expect(vfReasonField()).toHaveValue(vfReason);
  });

  it.each(['Gate', '자동 검증'])('F2 preserves a discussion draft through the %s step', async stage => {
    draftHost();
    await writeDiscussionDraft();
    await visitStage(stage);
    activateRoundTab('차수 토론');
    await waitFor(() => expect(discussionField()).toHaveValue(discussionDraft));
  });

  it('F2 ends the VF draft if its read is denied while Gate is open', async () => {
    let denied = false;
    const t = draftHost(q => q.endpoint === 'logLifecycle.vfReviewItems' && denied ? rejectedRead('forbidden') : undefined);
    await writeVfDraft();
    denied = true;
    click(button('Gate'));
    await waitFor(() => expect(t.queries.some(q => q.endpoint === 'logLifecycle.vfReviewItems'
      && q.params.limit === 1 && !q.params.itemId)).toBe(true));
    denied = false;
    click(button('검수'));
    await openVfDraft();
    expect(vfReasonField()).toHaveValue('');
  });

  it.each(['forbidden', 'absent', 'permission'] as const)('F2 starts with an empty discussion draft after %s', async loss => {
    let blocked = false;
    const t = draftHost(q => q.endpoint === 'logLifecycle.roundDiscussion' && blocked
      ? loss === 'forbidden' ? rejectedRead('forbidden') : ok(null)
      : undefined);
    await writeDiscussionDraft();
    if (loss === 'permission') {
      t.setLivePermission(ISSUE_CONTRIBUTE, false);
      expect(within(container).queryByRole('textbox', { name: /차수 전체 댓글/ })).toBeNull();
      t.setLivePermission(ISSUE_CONTRIBUTE, true);
    } else {
      blocked = true;
      await t.refresh('roundDiscussion');
      await waitFor(() => expect(document.body).toHaveTextContent(loss === 'forbidden'
        ? '이 Scope에 접근 권한이 없습니다' : '찾을 수 없거나 읽을 수 없습니다'));
      blocked = false;
      await t.refresh('roundDiscussion');
    }
    await waitFor(() => expect(discussionField()).toHaveValue(''));
  });

});

describe('Round owner lifetime', () => {
  const dialog = () => element('[role="dialog"]');
  const title = '합성 관찰';
  const draft = '합성 초안';
  const refusal = '이 동작의 권한이 없습니다. 관리자에게 요청해 주세요.';
  const sameRequest = '같은 요청 다시 확인';
  const decisive = { requestId: B, attemptId: B };
  const earlier = { requestId: ID, attemptId: ID };
  const gateRound = { ...round, gateAvailability: { ...round.gateAvailability, basis: {
    decisiveAttemptId: B, attempts: [{ ...decisive, verdict: 'fail' }, { ...earlier, verdict: 'fail' }],
  } } };
  const readFailure = (outcome: 'forbidden' | 'error'): ApiResponse<never> => ({
    ...ok(null), outcome, recovery: { retryable: true },
  });
  const host = (search: string, read: NonNullable<typeof extraRead> = () => undefined, link = false) =>
    mount(search, 2, 'project', q => read(q) ?? twoRoundRead(q), { probes: true, contribute: true, link });
  type Host = ReturnType<typeof host>;
  const answer = (t: Host, index: number, outcome: 'ok' | 'unknown' | 'forbidden', data: unknown = null) =>
    act(async () => t.sent[index]!.resolve({ outcome, data, fieldErrors: [], version: null, replayed: false, correlationId: 'synthetic-owner' }));
  const stage = async (name: string) => {
    click(button(name));
    await waitFor(() => expect(button(name)).toHaveAttribute('aria-pressed', 'true'));
  };

  it.each(['succeeded Attempt', 'no succeeded Attempt'] as const)('reads only embedded Gate summaries with %s', async variant => {
    const succeeded = variant === 'succeeded Attempt';
    const roundDetail = succeeded ? gateRound : round;
    const t = host(`&stage=gate&view=gate&request=${B}&attempt=${B}`, q => {
      if (q.endpoint === 'logLifecycle.roundDetail') return ok(roundDetail);
      if (q.endpoint === 'logLifecycle.requestDetail') return ok({
        ...request(B), attempts: succeeded ? [{ ...attempt(B), opinionCount: 1 }] : [],
      });
      return undefined;
    });
    await waitFor(() => expect(element('section[aria-label="Gate 결정"]')).toBeVisible());
    await act(settleQueries);
    const reads = (name: string) => t.queries.filter(q => q.endpoint === `logLifecycle.${name}`).map(q => q.params);
    expect({
      issues: reads('validationIssues'),
      rules: reads('ruleResults'),
      scale: reads('opinionScale'),
    }).toEqual({
      issues: [expect.objectContaining({ roundId: ID, limit: 10 })],
      rules: succeeded ? [expect.objectContaining({ attemptId: B, results: ['FAIL'], page: 0, pageSize: 25 })] : [],
      scale: [],
    });
    expect(document.querySelector('section[aria-label="규칙 결과"]')).not.toBeInTheDocument();
  });

  function vfHost() {
    const item = {
      itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', pending: true,
      decisionVersion: 0, binding: { verdictRevision: 'synthetic', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
        membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64) },
      evidenceRefs: [], ruleResultIds: [], checkIds: [], decisions: [],
    };
    return host(`&stage=review&view=vf-review&request=${ID}&attempt=${ID}`, q => {
      if (q.endpoint === 'logLifecycle.roundDetail') return ok(gateRound);
      if (q.endpoint !== 'logLifecycle.vfReviewItems') return undefined;
      const pending = q.params.attemptId === B ? 1 : 9;
      return ok({ verdictRevision: 'synthetic', counts: { all: pending, pending, stale: 0, hold: 0, missing: 0 },
        rows: [item], selected: q.params.itemId ? { ...item, ...vfReadOwner(q.params) } : null, nextCursor: null, canDecide: true, followups: { updateNeeded: false } });
    });
  }

  async function openVfItem() {
    await waitFor(() => expect(button('VF-001')).toBeEnabled());
    if (!document.querySelector('[data-testid="vf-review-drawer"]')) click(button('VF-001'));
    const field = () => within(element('[data-testid="vf-review-drawer"]')).getByLabelText(/사유 \(한 줄\)/);
    await waitFor(() => expect(field()).toBeEnabled());
    return field();
  }

  it('T1 shows and links the decisive attempt on Gate after reviewing the earlier attempt', async () => {
    const t = vfHost();
    await openVfItem();
    await stage('Gate');
    const summary = () => button(/Gate 결정과 별개/);
    await waitFor(() => expect(summary()).toHaveTextContent('결정 필요 1'));
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.limit === 1
      && q.params.requestId === B && q.params.attemptId === B)).toBe(true);
    click(summary());
    expect(button('검수')).toHaveAttribute('aria-pressed', 'true');
    expect(query().get('request')).toBe(B);
    expect(query().get('attempt')).toBe(B);
  });

  it('T2 preserves the earlier attempt draft through Gate and browser Back', async () => {
    vfHost();
    fireEvent.change(await openVfItem(), { target: { value: draft } });
    await stage('Gate');
    await traverse('back');
    expect(query().get('attempt')).toBe(ID);
    expect(await openVfItem()).toHaveValue(draft);
  });

  it('T3 a Review step click selects the default attempt and retires the earlier draft', async () => {
    const t = vfHost();
    fireEvent.change(await openVfItem(), { target: { value: draft } });
    await stage('Gate');
    click(button('검수'));
    // The step opens another attempt, so the typed reason is lost only after the user says so (#4801).
    expect(button('Gate')).toHaveAttribute('aria-pressed', 'true');
    click(button('버리기'));
    await waitFor(() => expect(button('검수')).toHaveAttribute('aria-pressed', 'true'));
    activateRoundTab('로그 검증 항목');
    expect(await openVfItem()).toHaveValue('');
    expect(t.queries.some(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.itemId === 'VF-001'
      && q.params.attemptId === B)).toBe(true);
    act(() => {
      window.history.replaceState(null, '', `?v=1&stage=review&view=vf-review&request=${ID}&attempt=${ID}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await openVfItem()).toHaveValue('');
  });

  function registrationHost(holdRound?: () => Promise<void> | undefined) {
    let saved = false;
    const t = host('&stage=review&view=verify', q => {
      if (q.endpoint === 'logLifecycle.roundDetail') {
        const held = holdRound?.();
        if (held) return held.then(() => twoRoundRead(q) ?? ok(round));
      }
      if (q.endpoint === 'logLifecycle.validationIssues') return ok({ rows: saved ? [issueRow(B, title)] : [] });
      if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok(issueDetail(B, title, draft));
      if (q.endpoint.startsWith('logLifecycle.validationIssue')) return ok({ rows: [] });
      return undefined;
    });
    return { ...t, save: (index: number) => { saved = true; return answer(t, index, 'ok', { id: B }); } };
  }

  async function openComposer() {
    await waitFor(() => expect(button('항목 등록', workspaceIssues())).toBeEnabled());
    click(button('항목 등록', workspaceIssues()));
    await waitFor(() => expect(document.querySelector('#issue-title')).not.toBeNull());
  }
  async function sendRegistration(t: Host) {
    await openComposer();
    change('#issue-title', title);
    change('#issue-body', draft);
    click(button('항목 등록', dialog()));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.validationIssueRegister'));
  }
  const closeComposer = () => click(element('[role="dialog"] button[aria-label="상세 닫기"]'));
  const expectThread = () => waitFor(() => {
    expect(query().get('issue')).toBe(B);
    expect(dialog()).toHaveTextContent(draft);
  });

  it.each([['T4', true], ['T5', false]] as const)('%s drops registration navigation when its composer has closed (leave step: %s)', async (_, leave) => {
    const t = registrationHost();
    await sendRegistration(t);
    closeComposer();
    if (leave) await stage('Gate');
    const focus = button(leave ? 'Gate' : '검수');
    act(() => focus.focus());
    const address = window.location.href;
    const pushes = t.history.mock.calls.length;
    await t.save(0);
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.validationIssues').length).toBeGreaterThan(1));
    expect(window.location.href).toBe(address);
    expect(t.history).toHaveBeenCalledTimes(pushes);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(focus).toHaveFocus();
    if (leave) {
      await stage('검수');
      activateRoundTab('결과·결함');
    }
    await waitFor(() => expect(button(title, workspaceIssues())).toBeEnabled());
    await openComposer();
    expect(element('#issue-title')).toHaveValue('');
    expect(element('#issue-body')).toHaveValue('');
  });

  it('T6 opens the saved issue while the sending composer is open', async () => {
    const t = registrationHost();
    await sendRegistration(t);
    await t.save(0);
    await expectThread();
  });

  it('B keeps the saved Issue selection pending until its Round reveals', async () => {
    let holdRound: Promise<void> | undefined;
    let release!: () => void;
    const t = registrationHost(() => holdRound);
    await sendRegistration(t);
    holdRound = new Promise<void>(resolve => { release = resolve; });
    try {
      const readsBefore = t.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail').length;
      await t.refresh('roundDetail');
      await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail').length).toBeGreaterThan(readsBefore));
      await t.save(0);
      expect(query().get('issue')).toBeNull();
      expect(t.queries.some(q => q.endpoint === 'logLifecycle.validationIssueDetail')).toBe(false);
    } finally {
      holdRound = undefined;
      await act(async () => release());
    }
    await expectThread();
  });

  it('T7 opens the saved issue when a reopened composer sends the same-request retry', async () => {
    const t = registrationHost();
    await sendRegistration(t);
    await answer(t, 0, 'unknown');
    closeComposer();
    await openComposer();
    await waitFor(() => expect(button(sameRequest, dialog())).not.toHaveAttribute('aria-disabled'));
    click(button(sameRequest, dialog()));
    await waitFor(() => expect(t.sent[1]?.request).toBe(t.sent[0]?.request));
    await t.save(1);
    await expectThread();
  });

  it('T8 finishes the evidence link off-step and reports it on return without moving the address', async () => {
    const rule = { ...rules[1]!, evidence: [{ fileRef: 'synthetic-equipment/sample.log', fileSha256: 'a'.repeat(64), line: 7 }] };
    const t = host(`&stage=review&view=verify&request=${ID}&attempt=${ID}&rule=${rule.id}`, q => {
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: [rule], total: 1 });
      if (q.endpoint === 'logLifecycle.validationIssues') return ok({ rows: [issueRow(B, title)] });
      return undefined;
    }, true);
    await waitFor(() => expect(button(new RegExp(title), dialog())).toBeEnabled());
    click(button(new RegExp(title), dialog()));
    click(button('규칙 결과 연결', dialog()));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.validationIssueLinkOccurrence'));
    await stage('Gate');
    const address = window.location.href;
    const pushes = t.history.mock.calls.length;
    await answer(t, 0, 'ok', { id: B, added: true });
    await waitFor(() => expect(t.sent[1]?.request).toMatchObject({
      action: 'logLifecycle.validationIssueLinkEvidence', input: { occurrenceId: B, refs: rule.evidence },
    }));
    await answer(t, 1, 'ok', { count: 1 });
    expect(t.sent).toHaveLength(2);
    expect(window.location.href).toBe(address);
    expect(t.history).toHaveBeenCalledTimes(pushes);
    await traverse('back');
    await waitFor(() => expect(dialog()).toHaveTextContent('규칙 결과를 연결했습니다. 근거 위치 1개 추가.'));
  });

  const commentField = () => within(container).queryByRole('textbox', { name: /차수 전체 댓글/ });
  function discussionHost() {
    let hold = false;
    let finish: ((data: ApiResponse<never>) => void) | undefined;
    const t = host('&stage=review&view=discussion', q => q.endpoint === 'logLifecycle.roundDiscussion'
      ? hold ? new Promise(resolve => { finish = resolve; }) : ok({ rows: [] }) : undefined);
    const reads = () => t.queries.filter(q => q.endpoint === 'logLifecycle.roundDiscussion').length;
    return { ...t, reads, hold: () => { hold = true; }, prove: () => act(async () => {
      expect(finish).toBeDefined();
      hold = false;
      finish!(ok({ rows: [] }));
    }) };
  }
  async function sendComment(t: Host) {
    await waitFor(() => expect(commentField()).toBeEnabled());
    fireEvent.change(commentField()!, { target: { value: draft } });
    click(button('댓글 남기기'));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundDiscussionComment'));
  }

  it.each([['T9', false], ['T10', true]] as const)('%s retires a refused comment (leave step: %s)', async (_, leave) => {
    const t = discussionHost();
    await sendComment(t);
    if (leave) await stage('Gate');
    const reads = t.reads();
    t.hold();
    await answer(t, 0, 'forbidden');
    if (leave) {
      await stage('검수');
      activateRoundTab('차수 토론');
    }
    await waitFor(() => expect(document.body).toHaveTextContent(refusal));
    const field = commentField();
    if (field && !field.hasAttribute('disabled')) {
      fireEvent.change(field, { target: { value: '거부 뒤 댓글' } });
      click(button('댓글 남기기'));
    }
    expect(t.sent).toHaveLength(1);
    expect(commentField()).toBeNull();
    await waitFor(() => expect(t.reads()).toBeGreaterThan(reads));
  });

  it('T11 admits a fresh empty comment after the post-refusal read answers', async () => {
    const t = discussionHost();
    await sendComment(t);
    t.hold();
    const reads = t.reads();
    await answer(t, 0, 'forbidden');
    await waitFor(() => expect(t.reads()).toBeGreaterThan(reads));
    await t.prove();
    await waitFor(() => expect(commentField()).toBeEnabled());
    expect(commentField()).toHaveValue('');
    fireEvent.change(commentField()!, { target: { value: '새 댓글' } });
    click(button('댓글 남기기'));
    await waitFor(() => expect(t.sent[1]?.request.input).toEqual({ roundId: ID, body: '새 댓글' }));
    expect(t.sent[1]?.request.idempotencyKey).not.toBe(t.sent[0]?.request.idempotencyKey);
  });

  it('T12 retires a refused Gate decision and re-reads before another decision', async () => {
    let hold = false;
    let finish: ((data: ApiResponse<never>) => void) | undefined;
    const t = host('&view=gate', q => q.endpoint === 'logLifecycle.roundDetail' && hold
      ? new Promise(resolve => { finish = resolve; }) : undefined);
    await waitFor(() => expect(workspaceGateReason()).toBeEnabled());
    click(element('[role="radio"][value="rejected"]'));
    typeWorkspaceGateDraft();
    click(button('Gate 결정 기록'));
    click(button('기록', element('[role="alertdialog"]')));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.gateDecide'));
    hold = true;
    await answer(t, 0, 'forbidden');
    await waitFor(() => expect(document.body).toHaveTextContent(refusal));
    if (workspaceGateReason()) {
      click(element('[role="radio"][value="rejected"]'));
      typeWorkspaceGateDraft();
      click(button('Gate 결정 기록'));
      const confirm = document.querySelector('[role="alertdialog"]');
      if (confirm) click(button('기록', confirm));
    }
    expect(t.sent).toHaveLength(1);
    expect(workspaceGateReason()).toBeNull();
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => { hold = false; finish!(ok(round)); });
    await waitFor(() => expect(workspaceGateReason()).toHaveValue(''));
  });

  async function sendClose(t: Host) {
    await waitFor(() => expect(button('차수 종료')).toBeEnabled());
    click(button('차수 종료'));
    await waitFor(() => expect(button('차수 종료', dialog())).toBeEnabled());
    click(button('차수 종료', dialog()));
    await waitFor(() => expect(t.sent[0]?.request.action).toBe('logLifecycle.roundClose'));
  }

  it.each(['absent', 'forbidden', 'closed'] as const)('T13 a %s detail ends the close intent even when detail recovers', async loss => {
    let blocked = false;
    const t = host('&stage=send', q => q.endpoint === 'logLifecycle.roundDetail' && blocked
      ? loss === 'forbidden' ? readFailure('forbidden') : ok(loss === 'absent' ? null : { ...round, status: 'closed' })
      : undefined);
    await sendClose(t);
    blocked = true;
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(document.querySelector('[role="dialog"] form')).toBeNull());
    blocked = false;
    await t.refresh('roundDetail');
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    click(button('차수 종료'));
    await waitFor(() => expect(button('차수 종료', dialog())).toBeEnabled());
    expect(text(sameRequest)).toBe(false);
  });

  it('T14 a non-denial detail failure preserves the close form and same-key retry', async () => {
    let failed = false;
    const t = host('&stage=send', q => q.endpoint === 'logLifecycle.roundDetail' && failed ? readFailure('error') : undefined);
    await sendClose(t);
    failed = true;
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button(sameRequest, dialog())).toHaveAttribute('aria-disabled', 'true'));
    failed = false;
    click(button('다시 시도', dialog()));
    await waitFor(() => expect(button(sameRequest, dialog())).not.toHaveAttribute('aria-disabled'));
    click(button(sameRequest, dialog()));
    await waitFor(() => expect(t.sent[1]?.request).toBe(t.sent[0]?.request));
  });
});

describe('Page title across independent reads, retries and cached-negative refreshes (#4133)', () => {
  const heading = () => element('h1').textContent?.trim();
  const failedRead = (outcome: 'forbidden' | 'error'): ApiResponse<never> => ({
    ...ok(null), outcome, recovery: { retryable: true },
  });

  it.each(['project-first', 'round-first'] as const)('keeps standalone Round title neutral until both reads settle (%s)', async order => {
    const projectGate = deferred<ApiResponse<never>>();
    const roundGate = deferred<ApiResponse<never>>();
    mount('', 1, 'round', q => {
      if (q.endpoint === 'logLifecycle.projectDetail') return projectGate.promise;
      if (q.endpoint === 'logLifecycle.roundDetail') return roundGate.promise;
      return undefined;
    }, { probes: true });

    await waitFor(() => expect(heading()).toBe('차수'));
    if (order === 'project-first') {
      await act(async () => { projectGate.resolve(ok(project)); await settleQueries(); });
      expect(heading()).toBe('차수');
      await act(async () => { roundGate.resolve(ok(round)); await settleQueries(); });
    } else {
      await act(async () => { roundGate.resolve(ok(round)); await settleQueries(); });
      expect(heading()).toBe('차수');
      await act(async () => { projectGate.resolve(ok(project)); await settleQueries(); });
    }
    await waitFor(() => expect(heading()).toBe('ETCH-300 · 3차'));
  });

  it('keeps standalone Round title neutral during a round-only retry and restores on settlement', async () => {
    let holdRound: ReturnType<typeof deferred<ApiResponse<never>>> | null = null;
    const t = mount('', 1, 'round', q => (
      q.endpoint === 'logLifecycle.roundDetail' && holdRound ? holdRound.promise : undefined
    ), { probes: true });

    await waitFor(() => expect(heading()).toBe('ETCH-300 · 3차'));
    holdRound = deferred<ApiResponse<never>>();
    await t.refresh('roundDetail');
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail')).toHaveLength(2));
    expect(heading()).toBe('차수');

    const release = holdRound;
    holdRound = null;
    await act(async () => { release.resolve(ok(round)); await settleQueries(); });
    await waitFor(() => expect(heading()).toBe('ETCH-300 · 3차'));
  });

  it('keeps the standalone Round concealed and Gate locked until the exact Request and results settle', async () => {
    const roundRead = deferred<ApiResponse<never>>();
    const requestRead = deferred<ApiResponse<never>>();
    const resultRead = deferred<ApiResponse<never>>();
    let pending = false;
    const t = mount(`&request=${ID}&attempt=${ID}`, 1, 'round', q => {
      if (!pending) return undefined;
      if (q.endpoint === 'logLifecycle.roundDetail') return roundRead.promise;
      if (q.endpoint === 'logLifecycle.requestDetail') return requestRead.promise;
      if (q.endpoint === 'logLifecycle.ruleResults') return resultRead.promise;
      return undefined;
    }, { probes: true });
    await waitFor(() => expect(rulesRegion()).toBeVisible());
    click(button('Gate 결정'));
    await waitFor(() => expect(button('Gate 결정 기록')).toBeVisible());
    click(element('[role="radio"][value="rejected"]'));
    typeWorkspaceGateDraft();
    await waitFor(() => expect(button('Gate 결정 기록')).toBeEnabled());
    const answer = element('[data-testid="result-first-workbench"]');
    const gateSubmit = button('Gate 결정 기록');
    const queryStart = t.queries.length;
    const held = () => {
      expect(answer).toBeInTheDocument();
      expect(answer.closest('[hidden][inert]')).toBeTruthy();
      expect(gateSubmit).toBeDisabled();
    };

    pending = true;
    await t.refresh('roundResults');
    await waitFor(held);
    await act(async () => { roundRead.resolve(ok(round)); await settleQueries(); });
    await waitFor(() => expect(heading()).toBe('ETCH-300 · 3차'));
    held();
    await act(async () => { requestRead.resolve(ok(request(ID))); await settleQueries(); });
    await waitFor(() => expect(t.queries.slice(queryStart).some(q => q.endpoint === 'logLifecycle.ruleResults')).toBe(true));
    held();
    click(gateSubmit);
    expect(t.sent).toHaveLength(0);

    await act(async () => { resultRead.resolve(ok({ rows: rules, total: rules.length })); await settleQueries(); });
    await waitFor(() => expect(answer).toBeVisible());
    expect(element('[data-testid="result-first-workbench"]')).toBe(answer);
    expect(button('Gate 결정 기록')).toBeEnabled();
    expect(t.queries.slice(queryStart).filter(q => q.endpoint === 'logLifecycle.requestDetail' && q.params.requestId === ID)).toHaveLength(1);
    expect(window.location.search).toContain(`attempt=${ID}`);
  });

  it.each([
    { kind: 'empty', answer: () => ok(null) },
    { kind: 'mismatched', answer: () => ok({ ...project, id: B }) },
    { kind: 'forbidden', answer: () => failedRead('forbidden') },
    { kind: 'error', answer: () => failedRead('error') },
  ] as const)('stays neutral while rechecking a cached $kind projectDetail answer, then settles', async ({ answer }) => {
    let mode: 'initial' | 'hold' = 'initial';
    let hold: ReturnType<typeof deferred<ApiResponse<never>>> | null = null;
    const t = mount('', 1, 'round', q => {
      if (q.endpoint !== 'logLifecycle.projectDetail') return undefined;
      return mode === 'initial' ? answer() : hold?.promise;
    }, { probes: true });

    await waitFor(() => expect(heading()).toBe('모델 확인 불가 · 차수'));
    mode = 'hold';
    hold = deferred<ApiResponse<never>>();
    await t.refresh('projectDetail');
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.projectDetail')).toHaveLength(2));
    expect(heading()).toBe('차수');

    await act(async () => { hold!.resolve(ok(project)); await settleQueries(); });
    await waitFor(() => expect(heading()).toBe('ETCH-300 · 3차'));
  });

  it.each([
    { kind: 'empty', answer: () => ok(null) },
    { kind: 'mismatched', answer: () => ok({ ...round, id: B }) },
    { kind: 'forbidden', answer: () => failedRead('forbidden') },
    { kind: 'error', answer: () => failedRead('error') },
  ] as const)('stays neutral while rechecking a cached $kind roundDetail answer, then settles', async ({ answer }) => {
    let mode: 'initial' | 'hold' = 'initial';
    let hold: ReturnType<typeof deferred<ApiResponse<never>>> | null = null;
    const t = mount('', 1, 'round', q => {
      if (q.endpoint !== 'logLifecycle.roundDetail') return undefined;
      return mode === 'initial' ? answer() : hold?.promise;
    }, { probes: true });

    await waitFor(() => expect(heading()).toBe('ETCH-300 · 차수'));
    mode = 'hold';
    hold = deferred<ApiResponse<never>>();
    await t.refresh('roundDetail');
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundDetail')).toHaveLength(2));
    expect(heading()).toBe('차수');

    await act(async () => { hold!.resolve(ok(round)); await settleQueries(); });
    await waitFor(() => expect(heading()).toBe('ETCH-300 · 3차'));
  });

  it.each([
    { kind: 'forbidden', answer: () => failedRead('forbidden') },
    { kind: 'error', answer: () => failedRead('error') },
    { kind: 'empty', answer: () => ok(null) },
    { kind: 'model-null', answer: () => ok({ project: { ...project, model: null, softwareLabel: null }, materials: { rows: [] }, rounds: [] }) },
  ] as const)('keeps Project workspace title neutral while loading/rechecking and settles for $kind', async ({ kind, answer }) => {
    let hold: ReturnType<typeof deferred<ApiResponse<never>>> | null = deferred<ApiResponse<never>>();
    const t = mount('', 1, 'project', q => (
      q.endpoint === 'logLifecycle.roundWorkspace' && hold ? hold.promise : undefined
    ), { probes: true });

    await waitFor(() => expect(heading()).toBe('개발 건'));
    const first = hold;
    hold = null;
    await act(async () => { first.resolve(answer()); await settleQueries(); });
    await waitFor(() => expect(heading()).toBe('모델 확인 불가 · 개발 건'));

    // Recheck after settled negative answer: stays neutral until the fresh read settles.
    hold = deferred<ApiResponse<never>>();
    if (kind === 'error') {
      click(button('다시 시도'));
    } else {
      await t.refresh('projectDetail');
    }
    await waitFor(() => expect(t.queries.filter(q => q.endpoint === 'logLifecycle.roundWorkspace')).toHaveLength(2));
    expect(heading()).toBe('개발 건');

    const second = hold;
    hold = null;
    await act(async () => {
      second.resolve(ok({ project: { ...project, softwareLabel: null }, materials: { rows: [] }, rounds: [] }));
      await settleQueries();
    });
    await waitFor(() => expect(heading()).toBe('ETCH-300 · 개발 건'));
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['bare UUID', '99999999-9999-4999-8999-999999999999'],
  ] as const)('validates ProjectTimeline actor displayName on late projectEvents when %s', async (_kind, rawName) => {
    const hold = deferred<ApiResponse<never>>();
    mount('', 0, 'project', q => (q.endpoint === 'logLifecycle.projectEvents' ? hold.promise : undefined));
    const user = userEvent.setup();
    await waitFor(() => expect(within(container).getByRole('tab', { name: '이력' })).toBeTruthy());
    const history = within(container).getByRole('tab', { name: '이력' });
    act(() => history.focus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(container).getByRole('tabpanel', { name: '이력' })).toBeTruthy());
    const panel = within(container).getByRole('tabpanel', { name: '이력' });
    expect(within(panel).getByRole('status')).toHaveTextContent('불러오는 중');

    await act(async () => {
      hold.resolve(ok({
        rows: [{
          id: B, kind: 'updated', at: AT, actor: { id: ID, displayName: rawName },
          before: null, after: { stage: 'registered' }, reason: '이력 검증 메모',
        }],
        total: 1,
      }));
      await settleQueries();
    });

    await waitFor(() => expect(within(panel).getByText('이력 검증 메모')).toBeVisible());
    expect(within(panel).getByText('이름 확인 불가')).toBeVisible();
    expect(panel.textContent).not.toContain('99999999-9999-4999-8999-999999999999');
  });
});

describe('a retry button that leaves outside a drawer hands its focus over (#4819)', () => {
  const retryName = '같은 요청 다시 확인';
  const answer = (t: ReturnType<typeof mount>, index: number, outcome: 'ok' | 'unknown' | 'forbidden') =>
    act(async () => t.sent[index]!.resolve({ outcome, data: {}, fieldErrors: [], version: null, replayed: false, correlationId: 'synthetic-focus' }));
  async function pressRetry(t: ReturnType<typeof mount>) {
    await waitFor(() => expect(button(retryName)).not.toHaveAttribute('aria-disabled'));
    act(() => button(retryName).focus());
    await userEvent.setup().keyboard('{Enter}');
    await waitFor(() => expect(t.sent).toHaveLength(2));
  }
  // The section starts folded, and a hidden control can hold no focus in a browser.
  const openMaterials = () => {
    const fold = element('[data-testid="material-upload"]').closest<HTMLElement>('[hidden]')!;
    click(element(`[aria-controls="${fold.id}"]`));
    expect(fold.hidden).toBe(false);
  };
  const gone = () => waitFor(() => expect(within(container).queryByRole('button', { name: retryName })).toBeNull());

  it('the workspace Gate: to its decision panel', async () => {
    const t = mount('&view=verify', 1, 'project', twoRoundRead);
    await openWorkspaceGate();
    click(element('[role="radio"][value="rejected"]'));
    typeWorkspaceGateDraft();
    click(button('Gate 결정 기록'));
    click(button('기록', element('[role="alertdialog"]')));
    await waitFor(() => expect(t.sent).toHaveLength(1));
    await answer(t, 0, 'unknown');
    await pressRetry(t);
    await answer(t, 1, 'ok');
    await gone();
    expect(document.activeElement === element('section[aria-label="Gate 결정"]')).toBe(true);
  });

  it('project materials: to the upload area', async () => {
    const t = mount('&view=verify', 1, 'project', twoRoundRead, {
      uploadFile: async file => ({
        outcome: 'ok', data: { id: B, name: file.name, size: file.file.size, mimeType: 'application/pdf' },
        fieldErrors: [], version: null, replayed: false, correlationId: 'synthetic-upload',
      }),
    });
    await ready();
    openMaterials();
    fireEvent.change(element('input[accept*=".pdf"]'), { target: { files: [new File(['synthetic'], 'synthetic.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(t.sent).toHaveLength(1));
    await answer(t, 0, 'unknown');
    await pressRetry(t);
    await answer(t, 1, 'ok');
    await gone();
    expect(document.activeElement === element('[data-testid="material-upload"]')).toBe(true);
  });

  it('project materials: «다시 선택» after a failed attach, to the upload area (#4971)', async () => {
    const t = mount('&view=verify', 1, 'project', twoRoundRead, {
      uploadFile: async file => ({
        outcome: 'ok', data: { id: B, name: file.name, size: file.file.size, mimeType: 'application/pdf' },
        fieldErrors: [], version: null, replayed: false, correlationId: 'synthetic-upload',
      }),
    });
    await ready();
    openMaterials();
    fireEvent.change(element('input[accept*=".pdf"]'), { target: { files: [new File(['synthetic'], 'synthetic.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(t.sent).toHaveLength(1));
    await answer(t, 0, 'unknown');
    await waitFor(() => expect(button('다시 선택')).toBeTruthy());
    const again = button('다시 선택');
    act(() => again.focus());
    await userEvent.setup().keyboard('{Enter}');
    expect(again.isConnected).toBe(false);
    expect(document.activeElement === element('[data-testid="material-upload"]')).toBe(true);
  });

  it.each([['refused', 'forbidden'], ['completed', 'ok']] as const)('kickoff %s: never to the page body', async (_what, outcome) => {
    const workspace = (stage: 'registered' | 'kickoff'): RoundWorkspace => ({
      project: { ...project, stage, version: stage === 'kickoff' ? '8' : project.version, openRound: null, softwareLabel: null }, materials: { rows: [] }, rounds: [],
    });
    let stage: 'registered' | 'kickoff' = 'registered';
    const t = mount('', 0, 'project', q => q.endpoint === 'logLifecycle.roundWorkspace' ? ok(workspace(stage)) : undefined);
    await waitFor(() => expect(button('착수 시작')).toBeTruthy());
    click(button('착수 시작'));
    await waitFor(() => expect(t.sent).toHaveLength(1));
    await answer(t, 0, 'unknown');
    await pressRetry(t);
    if (outcome === 'ok') stage = 'kickoff';
    await answer(t, 1, outcome);
    await gone();
    await waitFor(() => expect(document.activeElement === document.body).toBe(false));
  });
});
