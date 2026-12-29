// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, settleQueries, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { KernelFormSurfaceHost } from '@ap/components';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, FORM_SURFACE_MESSAGES, useDetailPanelSlotHost } from '@ap/ui';
import { defineAction, groupId, spaceId, type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery, type PeopleSearch } from '@ap/contracts';
import { manifests } from '../../index';
import type { RoundWorkspace } from '@ap/contracts';
import { endpointNamed, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, PROJECT_MANAGE, ROUND_MANAGE, type IssueActivityEntry, type IssueState, type Project, type RoundDetail, type ValidationIssueDetail } from '../../endpoints';
import LifecyclePage from '../LifecyclePage';
import { loadCommentEditor } from './comment-editor-support';

// The real Kernel host renders the Round workbench per test; its first lazy reads outlasted the 5 s default of that time under CI load.
vi.setConfig({ testTimeout: 30_000 });

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ISSUE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const AT = '2026-11-07T00:00:00Z';
const project = { id: ID, modelId: ID, model: { code: 'ETCH-300', name: '식각', vendorName: '설비사' }, kind: 'new', stage: 'alpha', softwareId: null, owner: { id: ID, displayName: '김개발' }, targetDate: null, nextStages: ['beta'], reopenTo: null, openRound: { id: ID, seq: 3 }, version: '7', gateTarget: 'beta', gate: { latest: null } } as Project;
const round: RoundDetail = { id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT, specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '7', reasons: [], decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} } };
const registry = createRegistry({ permissions: [PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE], spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '개발 모델 관리', en: 'Model development' }, homeMenuId: 'log-models' }], groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }], menus: manifests });
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
const answer = (outcome: string, extra: Partial<ActionResponse<unknown>> = {}) => ({ outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: outcome, ...extra }) as ActionResponse<unknown>;

type Requirements = ValidationIssueDetail['allowedTransitions'][number]['requirements'];
const needs = (overrides: Partial<Requirements>): Requirements => ({ reason: 'optional', assigneeActorId: 'required', basisCommentId: 'optional', occurrenceId: 'forbidden', duplicateOfIssueId: 'forbidden', ...overrides });
/** A fixture of what the server sends this viewer; the screen never derives it. */
const MOVES: Partial<Record<IssueState, ValidationIssueDetail['allowedTransitions']>> = {
  reported: [{ toState: 'investigating', requirements: needs({}) }, { toState: 'dismissed', requirements: needs({ reason: 'required', assigneeActorId: 'optional', duplicateOfIssueId: 'optional' }) }],
  investigating: [{ toState: 'fix_requested', requirements: needs({ reason: 'required' }) }],
};

function DetailHost() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
/** The shell's leave question, headless: shown while the Kernel holds a move for an unsaved edit. */
function LeaveQuestion() {
  const request = useLeaveRequest();
  if (request?.kind !== 'form') return null;
  return <div role="alertdialog" aria-label={FORM_SURFACE_MESSAGES.title.ko}>
    <button type="button" onClick={request.cancel}>{FORM_SURFACE_MESSAGES.keep.ko}</button>
    <button type="button" onClick={request.confirm}>{FORM_SURFACE_MESSAGES.discard.ko}</button>
  </div>;
}
let root: Root;
let container: HTMLDivElement;
let restoreGeometry: () => void;
// Load the lazy comment editor first, so its import time does not count against a wait inside a test (#4079).
beforeAll(loadCommentEditor);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  restoreGeometry = stubCompactTableGeometry(900);
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); restoreGeometry(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const refreshRound = defineAction({
  id: 'fixture.refreshRound', menuId: 'log-model-round', permission: 'platform:view', requiresScope: false,
  concurrency: 'none', inputKeys: {}, invalidates: [endpointNamed('roundDetail')],
});
const refreshRequest = defineAction({
  id: 'fixture.refreshRequest', menuId: 'log-model-round', permission: 'platform:view', requiresScope: false,
  concurrency: 'none', inputKeys: {}, invalidates: [endpointNamed('requestDetail')],
});
function RefreshRound() {
  const { run } = useMenuAction(refreshRound);
  return <button onClick={() => void run({})}>Refresh Round fixture</button>;
}
function RefreshRequest() {
  const { run } = useMenuAction(refreshRequest);
  return <button onClick={() => void run({})}>Refresh request fixture</button>;
}

type Options = {
  surface?: 'project';
  linkedRequest?: boolean;
  permissions?: readonly string[];
  /** What the server sends as `allowedTransitions`; defaults to the fixture of the current state. */
  moves?: ValidationIssueDetail['allowedTransitions'];
  /** Answers the next change instead of the fake server's own judgement. */
  respond?: (request: MenuAction) => ActionResponse<unknown> | Promise<ActionResponse<unknown>> | undefined;
  rows?: () => unknown[];
  lookupGate?: Promise<void>;
  readAnswer?: (query: MenuQuery) => ApiResponse<never> | undefined;
  nextOccurrenceCursor?: string;
  /** The item's assignee before any change. */
  assignee?: string;
  /** Names the people lookup knows (3763i); omitted, the lookup knows nobody. */
  people?: Record<string, string>;
  /** Optional custom people lookup (e.g. deferred response). */
  lookupPeople?: NonNullable<Parameters<typeof testAdapter>[0]>['lookupPeople'];
  /** The platform people search (a host with a saved-view store); omitted, the platform has none. */
  searchPeople?: PeopleSearch;
};
/** A fake server: the issue's state, version and activity live here, and a change moves them as the real action does. */
function mount(options: Options = {}) {
  const server = {
    state: 'reported' as IssueState, version: 0, assignee: (options.assignee ?? null) as string | null, activity: [] as IssueActivityEntry[],
    /** While set, detail reads wait for it: the test decides when a re-read answers. */
    detailGate: null as Promise<void> | null,
    /** While set, activity reads wait for it: the activity can answer after the item, as on a real server. */
    activityGate: null as Promise<void> | null,
    /** While set, the project's rounds read waits for it: the round labels in the detail can arrive after the item and its activity. */
    roundsGate: null as Promise<void> | null,
    /** While set, round detail reads wait for it (the detail's first Round name). */
    roundDetailGate: null as Promise<void> | null,
    requestGate: null as Promise<void> | null,
    requestProject: ID,
    actions: [] as MenuAction[], queries: [] as MenuQuery<Record<string, unknown>>[],
  };
  const detail = (): ValidationIssueDetail => ({
    id: ISSUE, projectId: ID, firstRoundId: ID, title: '합성 항목', body: '합성 설명', expected: null, actual: null, repro: null,
    reporterActorId: OTHER, createdAt: AT, displayNo: 12, state: server.state, assigneeActorId: server.assignee, lastTransition: null,
    stateVersion: String(server.version), allowedTransitions: options.moves ?? MOVES[server.state] ?? [], occurrences: { rows: [], ...(options.nextOccurrenceCursor ? { nextCursor: options.nextOccurrenceCursor } : {}) },
  });
  const session = testSession(['platform:view', ...(options.permissions ?? [ISSUE_CONTRIBUTE, ISSUE_TRIAGE])] as Parameters<typeof testSession>[0], { user: { id: ID } });
  const people = options.people ?? {};
  const adapter = testAdapter({
    session: () => session,
    lookupPeople: options.lookupPeople ?? (async ids => ids.flatMap(id => people[id] !== undefined ? [{ userId: id, displayName: people[id], affiliation: '' }] : [])),
    menuQuery: async q => {
      server.queries.push(q as MenuQuery<Record<string, unknown>>);
      const scripted = options.readAnswer?.(q);
      if (scripted) return scripted;
      const p = q.params as Record<string, unknown>;
      if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
      if (q.endpoint === 'logLifecycle.roundWorkspace' && options.surface === 'project') return ok({
        project: { ...project, softwareLabel: null },
        materials: { rows: [] },
        rounds: [{
          id: ID, seq: round.seq, stage: round.stage, status: round.status, sampleCount: 0, validation: null,
          gateDecision: null, latestRequestCreatedAt: null, latestAttempt: null, roundLogFiles: { roundId: ID, seq: round.seq, rows: [] },
          latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null,
        }],
      } satisfies RoundWorkspace);
      if (q.endpoint === 'logLifecycle.roundDetail') {
        if (server.roundDetailGate) await server.roundDetailGate;
        return ok(round);
      }
      if (q.endpoint === 'logLifecycle.rounds') {
        if (server.roundsGate) await server.roundsGate;
        return ok({ rows: [] });
      }
      if (q.endpoint === 'logLifecycle.requests') return ok({ rows: [], total: 0 });
      if (q.endpoint === 'logLifecycle.requestDetail' && options.linkedRequest) {
        await server.requestGate;
        return ok({ id: ID, projectId: server.requestProject, roundId: ID, attempts: [{ id: OTHER, outcome: 'running' }] });
      }
      if (q.endpoint === 'logLifecycle.validationIssues') {
        if (options.lookupGate && p.projectId === ID && p.limit === 100) await options.lookupGate;
        return ok({ rows: options.rows?.() ?? [] });
      }
      if (q.endpoint === 'logLifecycle.validationIssueDetail') {
        if (server.detailGate) await server.detailGate;
        return ok(p.issueId === ISSUE ? detail() : null);
      }
      if (q.endpoint === 'logLifecycle.validationIssueActivity') {
        if (server.activityGate) await server.activityGate;
        const categories = p.categories as string[] | undefined;
        return ok({ rows: server.activity.filter(entry => !categories || categories.includes(entry.kind === 'transition' ? 'history' : entry.kind)) });
      }
      if (q.endpoint === 'logLifecycle.roundDiscussion') return ok({ rows: [] });
      return ok(null);
    },
    menuAction: async req => {
      if (req.action === refreshRound.id || req.action === refreshRequest.id) return answer('ok');
      server.actions.push(req);
      if (req.action === 'logLifecycle.validationIssueComment') {
        const id = `comment-${server.actions.length}`;
        server.activity.push({ kind: 'comment', id, at: AT, actorId: ID, body: '합성 댓글', bodyRichContent: null, correctsCommentId: null, references: [] });
        return answer('ok', { data: { id, issueId: ISSUE } });
      }
      const scripted = options.respond?.(req);
      if (scripted) return scripted;
      if (req.expectedVersion !== String(server.version)) return answer('conflict', { version: String(server.version) });
      const input = req.input as Record<string, string>;
      server.version += 1;
      server.activity.push({ kind: 'transition', id: `transition-${server.version}`, at: `2026-11-07T00:0${server.version}:00Z`, actorId: ID, from: server.state, to: input.toState as IssueState,
        reason: input.reason ?? null, assigneeActorId: input.assigneeActorId ?? null, basisCommentId: null, occurrenceId: null, duplicateOfIssueId: null });
      server.state = input.toState as IssueState;
      server.assignee = input.assigneeActorId ?? null;
      return answer('ok', { data: { id: `transition-${server.version}`, issueId: ISSUE, seq: server.version, state: server.state }, version: String(server.version) });
    },
  });
  const address = options.surface === 'project'
    ? `/logDev/log-model-project/${ID}?v=1&round=${ID}&stage=validate&view=verify&issue=${ISSUE}${options.linkedRequest ? `&request=${ID}&attempt=${OTHER}` : ''}`
    : `/logDev/log-model-round/${ID}/${ID}?v=1&issue=${ISSUE}`;
  const params: Record<string, string> = options.surface === 'project' ? { projectId: ID } : { projectId: ID, roundId: ID };
  window.history.replaceState(null, '', address);
  const savedViews = options.searchPeople ? { ...createFakeSavedViewStore(), searchPeople: options.searchPeople } : undefined;
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} {...(savedViews ? { savedViews } : {})}><DetailPanelSlotProvider>
    <KernelFormSurfaceHost>{options.lookupGate && <RefreshRound />}{options.linkedRequest && <RefreshRequest />}<LifecyclePage params={params} /><DetailHost /><LeaveQuestion /></KernelFormSurfaceHost>
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
  return server;
}

async function waitFor(assertion: () => void) {
  for (let i = 0; i < 50; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 49) throw error; }
  }
}
function find<T extends HTMLElement>(selector: string, parent: ParentNode = document): T {
  const found = parent.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}
function button(name: string, parent: ParentNode = document): HTMLButtonElement {
  const found = [...parent.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}
function radio(name: string, parent: ParentNode): HTMLButtonElement {
  const found = [...parent.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(r => r.id && parent.querySelector(`label[for="${r.id}"]`)?.textContent?.trim() === name);
  if (!found) throw new Error(`Missing radio ${name}`);
  return found;
}
/** Radix radios select on pointer down / click. */
function choose(node: HTMLElement) {
  act(() => {
    node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    node.click();
  });
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const click = (node: HTMLElement) => act(() => node.click());
function pasteComment(value: string) {
  const editor = find('[role="textbox"][aria-label="댓글 작성"]');
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [], items: [], getData: (type: string) => type === 'text/plain' ? value : '' } });
  act(() => { editor.dispatchEvent(event); });
}
const properties = () => find('[data-detail-region="properties"]');
const stateChangeSubmit = (name: string) => within(find('form', properties())).getByRole('button', { name });
/** The control a visible label names (the label may carry a required mark after the name). */
function field(name: string, parent: ParentNode = properties()): HTMLInputElement {
  const label = [...parent.querySelectorAll('label')].find(l => l.textContent?.trim().startsWith(name) && l.htmlFor);
  const control = label && document.getElementById(label.htmlFor);
  if (!control) throw new Error(`Missing field ${name}`);
  return control as HTMLInputElement;
}
/** Text a person can see in `root`: text nodes under a `[hidden]` element are out of the page and the accessibility tree. */
function visibleText(root: Element): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('[hidden]')) text += node.textContent;
  return text;
}
/**
 * jsdom has no layout. A browser moves focus off an element whose ancestor becomes `hidden` (the drawer then parks it on
 * itself), and `focus()` on an element under `hidden` does nothing; this models both. If jsdom ignores the blur, move focus
 * to the drawer directly.
 */
function focusFixup() {
  const blurHidden = () => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.closest('[hidden]')) return;
    active.blur();
    if (document.activeElement === active) active.closest<HTMLElement>('[role="dialog"]')?.focus();
  };
  const observer = new MutationObserver(blurHidden);
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('focus', blurHidden, true);
  return { disconnect: () => { observer.disconnect(); document.removeEventListener('focus', blurHidden, true); } };
}
const detailReads = (server: ReturnType<typeof mount>) => server.queries.filter(q => q.endpoint === 'logLifecycle.validationIssueDetail').length;

describe('issue state and assignee in the item detail (3763f)', () => {
  it.each(['detail', 'occurrences', 'basis comments', 'older basis comments'].flatMap(site => [
    ['forbidden', '이 Scope에 접근 권한이 없습니다'],
    ['too_large', '조회 범위가 너무 큽니다'],
    ['empty', site.includes('basis comments') ? '이 항목에 댓글이 없습니다. 근거가 되는 댓글을 먼저 남겨 주세요.' : '선택한 사람 등록 항목을 찾을 수 없거나 읽을 수 없습니다.'],
  ].map(([outcome, title]) => ({ site, outcome: outcome as ApiResponse<never>['outcome'], title }))))(
    'shows the SDK $outcome state for protected issue $site', async ({ site, outcome, title }) => {
      const isBasis = site.includes('basis comments');
      const isOlderBasis = site === 'older basis comments';
      mount({
        ...(site === 'occurrences' ? { nextOccurrenceCursor: 'fixture-cursor' } : {}),
        readAnswer: q => {
          const params = q.params as { cursor?: string; categories?: string[] };
          if (isBasis && q.endpoint === 'logLifecycle.validationIssueActivity' && params.categories?.includes('comment')) {
            if (isOlderBasis && !params.cursor) return ok({ rows: [{
              kind: 'comment', id: OTHER, at: AT, actorId: ID, body: '기존 근거 댓글', bodyRichContent: null, correctsCommentId: null, references: [],
            }], olderCursor: 'fixture-cursor' });
            return { ...ok(null), outcome };
          }
          if (!isBasis && q.endpoint === 'logLifecycle.validationIssueDetail' && (params.cursor !== undefined) === (site === 'occurrences')) {
            return { ...ok(null), outcome };
          }
        },
      });
      if (site === 'occurrences') {
        await waitFor(() => expect(button('발생 더 보기')).toBeTruthy());
        click(button('발생 더 보기'));
      }
      if (isBasis) {
        await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
        click(button('상태 변경', properties()));
        choose(radio('조사 중', properties()));
      }
      if (isOlderBasis) {
        await waitFor(() => expect(visibleText(properties())).toContain('기존 근거 댓글'));
        click(button('이전 댓글 더 보기', properties()));
      }
      const dialog = () => find('[role="dialog"]');
      await waitFor(() => expect(visibleText(dialog())).toContain(title));
      expect([...dialog().querySelectorAll('button')].some(node => !node.closest('[hidden]') && node.textContent?.trim() === '다시 시도')).toBe(false);
      if (isOlderBasis && outcome !== 'too_large') expect(visibleText(properties())).not.toContain('기존 근거 댓글');
      const keepsDetail = isBasis || (site === 'occurrences' && outcome === 'too_large');
      if (keepsDetail) expect(visibleText(dialog())).toContain('합성 설명');
      else expect(visibleText(dialog())).not.toContain('합성 설명');
      if (outcome === 'empty') {
        expect([...dialog().querySelectorAll('[role="status"]')].some(node => node.textContent?.includes(title))).toBe(true);
      }
      expect(find('button[aria-label="상세 닫기"]', dialog())).toBeTruthy();
    });
  it('a triage holder moves the item with a reason and an assignee; the newest activity entry is the transition and the issue list is re-read', async () => {
    const server = mount();
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    const listReads = server.queries.filter(q => q.endpoint === 'logLifecycle.validationIssues').length;
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    type(field('결정 사유'), '재현 확인 시작');
    click(stateChangeSubmit('조사 중'));

    await waitFor(() => expect(find('[data-detail-region="activity"] ol[role="list"] > li:last-child').textContent).toContain('등록 → 조사 중'));
    expect(server.actions).toHaveLength(1);
    expect(server.actions[0]).toMatchObject({ action: 'logLifecycle.validationIssueChangeState', expectedVersion: '0',
      input: { issueId: ISSUE, toState: 'investigating', assigneeActorId: ID, reason: '재현 확인 시작' } });
    expect(find('[data-detail-region="activity"] ol[role="list"] > li:last-child').textContent).toContain('재현 확인 시작');
    expect(properties().textContent).toContain('조사 중');
    expect(properties().querySelector('form')).toBeNull();
    expect(server.queries.filter(q => q.endpoint === 'logLifecycle.validationIssues').length).toBeGreaterThan(listReads);
  });

  it.each([
    ['without lifecycle:issue-triage', { permissions: [ISSUE_CONTRIBUTE] }],
    ['with no allowed move', { moves: [] }],
  ] satisfies [string, Options][])('shows the state as read-only text %s', async (_, options) => {
    mount(options);
    await waitFor(() => expect(properties().textContent).toContain('등록'));
    expect([...properties().querySelectorAll('button')].map(b => b.textContent?.trim())).not.toContain('상태 변경');
    expect(properties().querySelector('[role="radio"]')).toBeNull();
  });

  it('answers a stale version with conflict, keeps the chosen move and reason, and re-reads the detail', async () => {
    let stale = true;
    const server = mount({ respond: req => {
      if (!stale) return undefined;
      stale = false;
      // Another person moved the item meanwhile: the version is now 1.
      server.version = 1;
      return answer('conflict', { version: '1' });
    }, assignee: OTHER });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    type(field('결정 사유'), '충돌 뒤에도 남을 사유');
    const before = detailReads(server);
    let release!: () => void;
    server.detailGate = new Promise(done => { release = done; });
    click(stateChangeSubmit('조사 중'));

    // A protected re-read: while the re-read is pending, the drawer keeps the control mounted but hidden, and nothing of the
    // prior answer shows in any region.
    await waitFor(() => expect(properties().closest('[hidden]')).not.toBeNull());
    expect(find('form', properties())).toBeTruthy();
    expect(find('[tabindex="-1"]', properties()).textContent).toBe('');
    const shown = visibleText(find('[data-detail-main-scroll]'));
    for (const prior of ['등록', '조사 중', '현재 담당', '사용자 cccccccc']) expect(shown).not.toContain(prior);
    server.detailGate = null;
    await act(async () => release());

    await waitFor(() => expect(properties().closest('[hidden]')).toBeNull());
    // The menu's own conflict text: the item was already re-read, so it never asks for a refresh.
    await waitFor(() => expect(properties().textContent).toContain('다른 곳에서 이 항목이 바뀌어 최신 상태를 다시 읽었습니다. 확인한 뒤 다시 보내 주세요.'));
    expect(properties().textContent).not.toContain('새로 고친 뒤');
    expect(detailReads(server)).toBeGreaterThan(before);
    expect(field('결정 사유').value).toBe('충돌 뒤에도 남을 사유');
    expect(radio('조사 중', properties()).getAttribute('aria-checked')).toBe('true');
    expect(radio('나', properties()).getAttribute('aria-checked')).toBe('true');

    // The kept input goes again against the re-read version.
    click(stateChangeSubmit('조사 중'));
    await waitFor(() => expect(server.actions).toHaveLength(2));
    expect(server.actions[1]).toMatchObject({ expectedVersion: '1', input: { toState: 'investigating', reason: '충돌 뒤에도 남을 사유', assigneeActorId: ID } });
  });

  it.each([
    ['conflict', '조사 중', () => answer('conflict', { version: '1' })],
    ['ok', '상태 변경', undefined],
  ] as const)('returns focus into the control after the hidden re-read of a %s answer', async (_, focusedName, scripted) => {
    let first = true;
    const server = mount({ respond: () => {
      if (!scripted || !first) return undefined;
      first = false;
      server.version = 1;
      return scripted();
    } });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    const submit = stateChangeSubmit('조사 중');
    act(() => submit.focus());
    const fixup = focusFixup();
    // The re-read answers after the control has settled, as on a slow server: the control is still hidden when it settles.
    let release!: () => void;
    server.detailGate = new Promise(done => { release = done; });
    try {
      click(submit);
      await waitFor(() => expect(server.actions).toHaveLength(1));
      await waitFor(() => expect(properties().closest('[hidden]')).not.toBeNull());
      await act(async () => { await settleQueries(); });
      // Focus has left the hidden control (the drawer parks it elsewhere) by the time the control settles.
      expect(properties().contains(document.activeElement)).toBe(false);
      server.detailGate = null;
      await act(async () => release());
      await waitFor(() => {
        expect(properties().closest('[hidden]')).toBeNull();
        const expected = focusedName === '상태 변경' ? button(focusedName, properties()) : stateChangeSubmit(focusedName);
        expect(document.activeElement).toBe(expected);
      });
    } finally { fixup.disconnect(); }
  });

  it.each([
    ['without lifecycle:issue-triage', { permissions: [ISSUE_CONTRIBUTE] }],
    ['with no allowed move', { moves: [] }],
  ] satisfies [string, Options][])('keeps the normal loading, with no 속성 region, while the detail re-reads %s', async (_, options) => {
    const server = mount(options);
    await waitFor(() => expect(properties().textContent).toContain('등록'));
    let release!: () => void;
    server.detailGate = new Promise(done => { release = done; });
    // A comment re-reads the detail as a state change does (both invalidate the item's reads).
    pasteComment('합성 댓글');
    click(button('댓글 남기기', find('[data-detail-region="activity"]')));
    await waitFor(() => expect(server.actions).toHaveLength(1));
    await waitFor(() => expect(document.querySelector('[role="dialog"] [data-detail-region="body"]')?.textContent).not.toContain('합성 설명'));
    // The drawer keeps every viewer's regions behind the loading (SDK `regions.reading`), hidden: no 속성 region shows.
    expect([...document.querySelectorAll('[data-detail-region="properties"]')].filter(node => !node.closest('[hidden]'))).toEqual([]);
    expect(visibleText(find('[data-detail-main-scroll]'))).not.toContain('합성 설명');
    server.detailGate = null;
    await act(async () => release());
    await waitFor(() => expect(properties().textContent).toContain('등록'));
  });

  it('keeps a state change being typed through the re-read another write causes, hidden meanwhile (SDK regions.reading)', async () => {
    const server = mount();
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    type(field('결정 사유'), '댓글 뒤에도 남을 사유');
    let release!: () => void;
    server.detailGate = new Promise(done => { release = done; });
    // A comment re-reads the detail while the state change is still being written.
    pasteComment('합성 댓글');
    click(button('댓글 남기기', find('[data-detail-region="activity"]')));
    await waitFor(() => expect(server.actions).toHaveLength(1));
    await waitFor(() => expect(properties().closest('[hidden]')).not.toBeNull());
    expect(visibleText(find('[data-detail-main-scroll]'))).not.toContain('합성 설명');
    server.detailGate = null;
    await act(async () => release());

    await waitFor(() => expect(properties().closest('[hidden]')).toBeNull());
    expect(field('결정 사유').value).toBe('댓글 뒤에도 남을 사유');
    expect(radio('조사 중', properties()).getAttribute('aria-checked')).toBe('true');
    expect(radio('나', properties()).getAttribute('aria-checked')).toBe('true');
    expect(server.actions.map(action => action.action)).toEqual(['logLifecycle.validationIssueComment']);
  });

  async function proveStatusReread(options?: Options) {
    const server = mount(options);
    const editor = () => find('[role="textbox"][aria-label="댓글 작성"]');
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    await waitFor(() => expect(editor()).toBeTruthy());
    pasteComment('Synthetic Issue revalidation trigger');
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    const reason = field('결정 사유');
    const drawer = reason.closest('[role="dialog"]');
    const draft = 'Synthetic status draft retained under own Issue hold';
    type(reason, draft);
    act(() => reason.focus());
    expect(document.activeElement).toBe(reason);

    let release!: () => void;
    server.detailGate = new Promise(done => { release = done; });
    const fixup = focusFixup();
    try {
      click(button('댓글 남기기', find('[data-detail-region="activity"]')));
      await waitFor(() => expect(properties().closest('[hidden]')).not.toBeNull());
      expect(properties().contains(document.activeElement)).toBe(false);
      expect(reason.value).toBe(draft);
      server.detailGate = null;
      await act(async () => release());
      await waitFor(() => {
        expect(properties().closest('[hidden]')).toBeNull();
        expect(document.activeElement === drawer).toBe(true);
      });
      expect(field('결정 사유')).toBe(reason);
      expect(reason.value).toBe(draft);
      expect(radio('조사 중', properties()).getAttribute('aria-checked')).toBe('true');
      expect(server.actions.map(action => action.action)).toEqual(['logLifecycle.validationIssueComment']);
    } finally {
      release();
      fixup.disconnect();
    }
  }
  it('R3 status change re-read parity', () => proveStatusReread());
  it('R3 status change re-read parity on the canonical project destination', () => proveStatusReread({ surface: 'project' }));

  it.each(['admitted', 'foreign'] as const)('holds the linked Issue draft until the request reread is %s', async answer => {
    const server = mount({ surface: 'project', linkedRequest: true });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    const reason = field('결정 사유');
    const draft = 'Synthetic draft from a linked request';
    type(reason, draft);
    let release!: () => void;
    server.requestGate = new Promise(done => { release = done; });
    try {
      click(button('Refresh request fixture'));
      await waitFor(() => expect(reason).not.toBeVisible());
      expect(reason).toBeInTheDocument();
      expect(reason).toHaveValue(draft);
      if (answer === 'foreign') server.requestProject = OTHER;
      server.requestGate = null;
      await act(async () => release());
      if (answer === 'admitted') {
        await waitFor(() => expect(reason).toBeVisible());
        expect(field('결정 사유')).toBe(reason);
        expect(reason).toHaveValue(draft);
      } else {
        await waitFor(() => expect(reason).not.toBeInTheDocument());
        expect(document.body).not.toHaveTextContent('합성 설명');
      }
      expect(server.actions).toHaveLength(0);
    } finally {
      release();
    }
  });

  it.each(['visible', 'held'] as const)('focuses a late Issue status validation error after %s delivery', async mode => {
    let releaseStatus!: (result: ActionResponse<unknown>) => void;
    const statusAnswer = new Promise<ActionResponse<unknown>>(resolve => { releaseStatus = resolve; });
    const server = mount({ respond: () => statusAnswer });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    if (mode === 'held') {
      await waitFor(() => expect(find('[role="textbox"][aria-label="댓글 작성"]')).toBeTruthy());
      pasteComment('Synthetic parallel re-read');
    }
    const trigger = button('상태 변경', properties());
    click(trigger);
    choose(radio('기각', properties()));
    const reason = field('결정 사유');
    const drawer = reason.closest('[role="dialog"]');
    const draft = 'Synthetic draft for late validation';
    type(reason, draft);
    const submit = stateChangeSubmit('기각');
    act(() => submit.focus());
    const fixup = focusFixup();
    let reveal!: () => void;
    const hold = new Promise<void>(resolve => { reveal = resolve; });
    try {
      click(submit);
      await waitFor(() => expect(server.actions.map(action => action.action)).toEqual(['logLifecycle.validationIssueChangeState']));
      if (mode === 'held') {
        server.detailGate = hold;
        click(button('댓글 남기기', find('[data-detail-region="activity"]')));
        await waitFor(() => {
          expect(properties().closest('[hidden]')).toHaveAttribute('inert');
          expect(document.activeElement).toBe(drawer);
        });
      }
      await act(async () => releaseStatus(answer('invalid', { fieldErrors: [{ path: ['reason'], code: 'secret_detected' }] })));
      await waitFor(() => expect(reason.getAttribute('aria-invalid')).toBe('true'));
      if (mode === 'held') {
        expect(properties().closest('[hidden]')).not.toBeNull();
        expect(document.activeElement).toBe(drawer);
        expect(reason.value).toBe(draft);
        server.detailGate = null;
        await act(async () => reveal());
        await waitFor(() => expect(properties().closest('[hidden]')).toBeNull());
      }
      expect(field('결정 사유')).toBe(reason);
      expect(reason).toHaveValue(draft);
      expect(reason).toHaveAttribute('aria-invalid', 'true');
      expect(reason).toHaveAccessibleDescription('사유에서 비밀 정보로 보이는 내용을 지워 주세요.');
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(radio('기각', properties())).toHaveAttribute('aria-checked', 'true');
      expect(stateChangeSubmit('기각')).toBe(submit);
      expect(submit).toBeEnabled();
      expect(reason).toHaveFocus();
      expect(server.actions.map(action => action.action)).toEqual(mode === 'held'
        ? ['logLifecycle.validationIssueChangeState', 'logLifecycle.validationIssueComment']
        : ['logLifecycle.validationIssueChangeState']);
    } finally {
      reveal();
      fixup.disconnect();
    }
  });

  it('gives the comment editor focus back once the activity shows again after the re-read its send causes', async () => {
    const server = mount({ permissions: [ISSUE_CONTRIBUTE] });
    const editor = () => find('[role="textbox"][aria-label="댓글 작성"]');
    const activity = () => find('[data-detail-region="activity"]');
    await waitFor(() => expect(editor()).toBeTruthy());
    pasteComment('합성 댓글');
    const send = button('댓글 남기기', activity());
    act(() => send.focus());
    const fixup = focusFixup();
    // The detail re-read answers only when the test releases it: the activity stays hidden until then.
    let release!: () => void;
    server.detailGate = new Promise(done => { release = done; });
    try {
      click(send);
      await waitFor(() => expect(server.actions).toHaveLength(1));
      await waitFor(() => expect(activity().closest('[hidden]')).not.toBeNull());
      await act(async () => { await settleQueries(); });
      expect(activity().contains(document.activeElement)).toBe(false);
      server.detailGate = null;
      await act(async () => release());
      await waitFor(() => {
        expect(activity().closest('[hidden]')).toBeNull();
        expect(document.activeElement).toBe(editor());
      });
    } finally { fixup.disconnect(); }
  });

  it('keeps the reader\'s place in the detail through the re-read a write causes (SDK regions.reading)', async () => {
    // jsdom has no layout: the body scroll's room is 900 while it shows the item and 0 while the loading stands in (the item
    // kept behind it is hidden, so it takes no room), and an offset beyond the room is clamped for good when read, as a
    // browser does on layout.
    const offsets = new Map<Element, number>();
    const mainScroll = () => find('[data-detail-main-scroll]');
    const roomOf = (element: Element) => (element.hasAttribute('data-detail-main-scroll') && visibleText(element).includes('합성 설명') ? 900 : 0);
    const read = (element: Element) => { const top = Math.min(offsets.get(element) ?? 0, roomOf(element)); offsets.set(element, top); return top; };
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', { configurable: true,
      get(this: HTMLElement) { return read(this); },
      set(this: HTMLElement, value: number) { offsets.set(this, Math.max(0, Math.min(value, roomOf(this)))); } });
    try {
      const server = mount({ permissions: [ISSUE_CONTRIBUTE] });
      await waitFor(() => expect(find('[role="textbox"][aria-label="댓글 작성"]')).toBeTruthy());
      act(() => { mainScroll().scrollTop = 600; mainScroll().dispatchEvent(new Event('scroll')); });
      let release!: () => void;
      server.detailGate = new Promise(done => { release = done; });
      pasteComment('합성 댓글');
      click(button('댓글 남기기', find('[data-detail-region="activity"]')));
      await waitFor(() => expect(visibleText(mainScroll())).not.toContain('합성 설명'));
      // The browser clamps the offset to the loading's room and reports it.
      act(() => { mainScroll().dispatchEvent(new Event('scroll')); });
      expect(mainScroll().scrollTop).toBe(0);
      server.detailGate = null;
      await act(async () => release());
      await waitFor(() => expect(visibleText(mainScroll())).toContain('합성 설명'));
      expect(mainScroll().scrollTop).toBe(600);
    } finally { delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop; }
  });

  it.each([['rounds', 'roundDetail'], ['roundDetail', 'rounds']] as const)('keeps the reader\'s place until the round labels of the detail have answered too, %s first and %s last (a late read grows the body above the place)', async (first, last) => {
    // jsdom has no layout. The body scroll's room is 300 while the project's rounds read or the first Round's read is still out, 900 once both answered, and 0
    // while only the loading stand-in shows; an offset beyond the room is clamped for good when read, as a browser does on layout.
    const offsets = new Map<Element, number>();
    const mainScroll = () => find('[data-detail-main-scroll]');
    let server!: ReturnType<typeof mount>;
    let showedStandIn = false;
    const roomOf = (element: Element) => {
      if (!element.hasAttribute('data-detail-main-scroll')) return 0;
      if (!visibleText(element).includes('합성 설명')) { showedStandIn = true; return 0; }
      return showedStandIn && (server.roundsGate || server.roundDetailGate) ? 300 : 900;
    };
    const read = (element: Element) => { const top = Math.min(offsets.get(element) ?? 0, roomOf(element)); offsets.set(element, top); return top; };
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', { configurable: true,
      get(this: HTMLElement) { return read(this); },
      set(this: HTMLElement, value: number) { offsets.set(this, Math.max(0, Math.min(value, roomOf(this)))); } });
    try {
      server = mount({ permissions: [ISSUE_CONTRIBUTE] });
      await waitFor(() => expect(find('[role="textbox"][aria-label="댓글 작성"]')).toBeTruthy());
      await waitFor(() => expect(roomOf(mainScroll())).toBe(900));
      act(() => { mainScroll().scrollTop = 600; mainScroll().dispatchEvent(new Event('scroll')); });
      showedStandIn = false;
      let releaseDetail!: () => void;
      let releaseRounds!: () => void;
      let releaseRoundDetail!: () => void;
      server.detailGate = new Promise(done => { releaseDetail = done; });
      server.roundsGate = new Promise(done => { releaseRounds = done; });
      server.roundDetailGate = new Promise(done => { releaseRoundDetail = done; });
      pasteComment('합성 댓글');
      click(button('댓글 남기기', find('[data-detail-region="activity"]')));
      await waitFor(() => expect(visibleText(mainScroll())).not.toContain('합성 설명'));
      act(() => { mainScroll().dispatchEvent(new Event('scroll')); });
      expect(mainScroll().scrollTop).toBe(0);
      // The item answers; the rounds read is still out, so the place can only reach the room there is.
      server.detailGate = null;
      await act(async () => releaseDetail());
      await waitFor(() => expect(visibleText(mainScroll())).toContain('합성 설명'));
      expect(mainScroll().scrollTop).toBe(300);
      // Each Round read answers later than the keeper's own 1 s window would last: the detail still reads, so the place is still followed.
      const release = { rounds: releaseRounds, roundDetail: releaseRoundDetail };
      const open = (name: 'rounds' | 'roundDetail') => { server[name === 'rounds' ? 'roundsGate' : 'roundDetailGate'] = null; return act(async () => release[name]()); };
      await act(async () => { await new Promise(done => setTimeout(done, 1200)); });
      await open(first);
      await act(async () => { await new Promise(done => setTimeout(done, 1200)); });
      await open(last);
      await waitFor(() => expect(mainScroll().scrollTop).toBe(600));
    } finally { delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop; }
  });

  it('keeps the reader\'s place through a state change whose activity answers after the item, with the control\'s focus return in between (real-server order)', async () => {
    // jsdom has no layout. The body scroll's room is 300 while it shows the item with its activity still loading, 900 once the activity
    // has answered, and 0 while only the loading stand-in shows; an offset beyond the room is clamped for good when read.
    const offsets = new Map<Element, number>();
    const mainScroll = () => find('[data-detail-main-scroll]');
    const activityAnswered = (root: Element) => [...root.querySelectorAll('[data-detail-region="activity"]')].some(region => !region.closest('[hidden]')
      && ![...region.querySelectorAll('[aria-busy="true"]')].some(busy => !busy.closest('[hidden]')));
    const roomOf = (element: Element) => {
      if (!element.hasAttribute('data-detail-main-scroll') || !visibleText(element).includes('합성 설명')) return 0;
      return activityAnswered(element) ? 900 : 300;
    };
    const read = (element: Element) => { const top = Math.min(offsets.get(element) ?? 0, roomOf(element)); offsets.set(element, top); return top; };
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', { configurable: true,
      get(this: HTMLElement) { return read(this); },
      set(this: HTMLElement, value: number) { offsets.set(this, Math.max(0, Math.min(value, roomOf(this)))); } });
    const fixup = focusFixup();
    try {
      const server = mount();
      await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
      await waitFor(() => expect(roomOf(mainScroll())).toBe(900));
      act(() => { mainScroll().scrollTop = 600; mainScroll().dispatchEvent(new Event('scroll')); });
      click(button('상태 변경', properties()));
      choose(radio('조사 중', properties()));
      await waitFor(() => expect(radio('나', properties())).toBeTruthy());
      choose(radio('나', properties()));
      type(field('결정 사유'), '실서버 순서 사유');
      const submit = stateChangeSubmit('조사 중');
      act(() => submit.focus());
      let releaseDetail!: () => void;
      let releaseActivity!: () => void;
      server.detailGate = new Promise(done => { releaseDetail = done; });
      server.activityGate = new Promise(done => { releaseActivity = done; });
      click(submit);
      await waitFor(() => expect(server.actions).toHaveLength(1));
      await waitFor(() => expect(properties().closest('[hidden]')).not.toBeNull());
      // The browser clamps the offset to the loading's room and reports it.
      act(() => { mainScroll().dispatchEvent(new Event('scroll')); });
      expect(mainScroll().scrollTop).toBe(0);

      // The item answers first; its activity is still reading. The control puts focus back on its trigger meanwhile.
      server.detailGate = null;
      await act(async () => releaseDetail());
      await waitFor(() => expect(document.activeElement).toBe(button('상태 변경', properties())));
      expect(mainScroll().scrollTop).toBe(300);
      // The activity takes longer than the keeper's 1 s window.
      await act(async () => { await new Promise(done => setTimeout(done, 1200)); });
      server.activityGate = null;
      await act(async () => releaseActivity());
      await waitFor(() => expect(find('[data-detail-region="activity"]').textContent).toContain('실서버 순서 사유'));
      await waitFor(() => expect(mainScroll().scrollTop).toBe(600));
      expect(document.activeElement).toBe(button('상태 변경', properties()));
    } finally {
      fixup.disconnect();
      delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
    }
  });

  it.each([
    ['reason', 'secret_detected', '사유에서 비밀 정보로 보이는 내용을 지워 주세요.'],
    ['duplicateOfIssueId', 'other_project', '같은 개발 건의 항목만 고를 수 있습니다.'],
    ['toState', 'illegal_transition', '지금 상태에서는 이 상태로 바꿀 수 없습니다. 최신 상태를 확인해 주세요.'],
    ['reason', 'brand_new_code', '상태를 변경하지 못했습니다. 다시 시도하세요.'],
  ])('shows the message of %s/%s (an unmapped code shows the generic error)', async (path, code, message) => {
    mount({ respond: () => answer('invalid', { fieldErrors: [{ path: [path], code }] }) });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('기각', properties()));
    await waitFor(() => expect(find('form', properties()).textContent).toContain('중복 항목'));
    const form = find('form', properties());
    type(field('결정 사유', form), '합성 기각 사유');
    type(field('중복 항목', form), OTHER);
    click(stateChangeSubmit('기각'));
    await waitFor(() => expect(properties().textContent).toContain(message));
  });

  it.each([
    ['vi-8', { sent: OTHER }],
    ['VI-99', { message: '찾을 수 없거나 볼 수 없는 항목입니다.' }],
    ['8', { message: 'VI 번호(예: VI-12) 또는 항목 ID를 입력해 주세요.' }],
  ] as const)('takes «%s» as the duplicate: a VI number of the same project becomes its item id before anything is sent', async (typed, expected) => {
    const server = mount({ rows: () => [
      { id: OTHER, projectId: ID, firstRoundId: ID, title: '원래 항목', reporterActorId: OTHER, createdAt: AT, lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo: 8, state: 'reported', assigneeActorId: null },
    ] });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('기각', properties()));
    await waitFor(() => expect(find('form', properties()).textContent).toContain('중복 항목'));
    const form = find('form', properties());
    type(field('결정 사유', form), '합성 중복');
    type(field('중복 항목', form), typed);
    click(stateChangeSubmit('기각'));
    if ('sent' in expected) {
      await waitFor(() => expect(server.actions).toHaveLength(1));
      expect(server.actions[0]).toMatchObject({ input: { toState: 'dismissed', duplicateOfIssueId: expected.sent } });
      expect(server.queries.some(q => q.endpoint === 'logLifecycle.validationIssues' && q.params.projectId === ID && q.params.limit === 100)).toBe(true);
    } else {
      await waitFor(() => expect(properties().textContent).toContain(expected.message));
      expect(server.actions).toHaveLength(0);
    }
  });

  it.each(['Issue', 'Round', 'retarget'] as const)('keeps the duplicate draft without an error when lookup settles during a committed %s hold', async hold => {
    let resolveLookup!: () => void;
    const lookupGate = new Promise<void>(resolve => { resolveLookup = resolve; });
    const server = mount({ lookupGate, rows: () => [{
      id: OTHER, projectId: ID, firstRoundId: ID, title: '원래 항목', reporterActorId: OTHER, createdAt: AT,
      lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo: 8, state: 'reported', assigneeActorId: null,
    }] });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    await waitFor(() => expect(find('[role="textbox"][aria-label="댓글 작성"]')).toBeTruthy());
    pasteComment('Synthetic recheck');
    click(button('상태 변경', properties()));
    choose(radio('기각', properties()));
    type(field('결정 사유'), '합성 중복');
    type(field('중복 항목'), 'VI-8');
    click(stateChangeSubmit('기각'));
    await waitFor(() => expect(server.queries.some(q => q.endpoint === 'logLifecycle.validationIssues' && q.params.projectId === ID && q.params.limit === 100)).toBe(true));

    let reveal!: () => void;
    const proof = new Promise<void>(resolve => { reveal = resolve; });
    if (hold !== 'Round') {
      server.detailGate = proof;
      click(button('댓글 남기기', find('[data-detail-region="activity"]')));
    } else {
      server.roundDetailGate = proof;
      click(button('Refresh Round fixture'));
    }
    const previousActions = hold === 'Round' ? [] : ['logLifecycle.validationIssueComment'];
    await waitFor(() => expect(properties().closest('[hidden]')).not.toBeNull());
    if (hold === 'retarget') {
      act(() => {
        window.history.pushState(null, '', `?v=1&issue=${OTHER}`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => expect(document.querySelector('[data-detail-region="properties"]')).toBeNull());
    }
    await act(async () => resolveLookup());
    expect(server.actions.map(action => action.action)).toEqual(previousActions);
    await act(async () => reveal());
    if (hold === 'retarget') {
      expect(document.querySelector('[data-detail-region="properties"]')).toBeNull();
      expect(server.actions).toHaveLength(previousActions.length);
      return;
    }
    await waitFor(() => expect(properties().closest('[hidden]')).toBeNull());
    expect(field('결정 사유')).toHaveValue('합성 중복');
    expect(field('중복 항목')).toHaveValue('VI-8');
    expect(properties().querySelector('[role="alert"]')).toBeNull();
    click(stateChangeSubmit('기각'));
    await waitFor(() => expect(server.actions.at(-1)).toMatchObject({
      action: 'logLifecycle.validationIssueChangeState', expectedVersion: '0',
      input: { issueId: ISSUE, toState: 'dismissed', duplicateOfIssueId: OTHER, reason: '합성 중복' },
    }));
    expect(server.actions).toHaveLength(previousActions.length + 1);
  });

  it('UX-3 tells a viewer without lifecycle:issue-contribute why there is no comment composer', async () => {
    mount({ permissions: [ISSUE_TRIAGE] });
    const activity = () => find('[data-detail-region="activity"]');
    await waitFor(() => expect(activity().textContent).toContain('댓글을 작성할 권한이 없습니다.'));
    expect(activity().querySelector('[contenteditable="true"]')).toBeNull();
    expect([...activity().querySelectorAll('button')].map(b => b.textContent?.trim())).not.toContain('댓글 남기기');
  });

  it('shows the 최근 활동 time of a row whose instant comes with microseconds, as the server sends it', async () => {
    mount({ rows: () => [
      { id: ISSUE, projectId: ID, firstRoundId: ID, title: '서버 시각 항목', reporterActorId: OTHER, createdAt: '2026-11-07T00:40:00.123456+00:00', lastActivityAt: '2026-11-07T00:45:12.345678+00:00', commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo: 9, state: 'reported', assigneeActorId: null },
    ] });
    const table = () => find('[role="region"][aria-label="사람 등록 항목"]');
    await waitFor(() => expect(table().textContent).toContain('서버 시각 항목'));
    const time = find('[data-column="activity"] time, [role="cell"] time', table());
    expect(time.textContent).not.toBe('—');
    expect(time.getAttribute('datetime')).toBe('2026-11-07T00:45:12.345678+00:00');
  });

  it('shows VI-n, 상태 and 담당 in the Round’s issue table', async () => {
    mount({ rows: () => [
      { id: ISSUE, projectId: ID, firstRoundId: ID, title: '담당 있는 항목', reporterActorId: OTHER, createdAt: AT, lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo: 7, state: 'fix_requested', assigneeActorId: ID },
      { id: OTHER, projectId: ID, firstRoundId: ID, title: '담당 없는 항목', reporterActorId: OTHER, createdAt: AT, lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo: 8, state: 'reported', assigneeActorId: null },
    ] });
    const table = () => find('[role="region"][aria-label="사람 등록 항목"]');
    await waitFor(() => expect(table().textContent).toContain('담당 없는 항목'));
    const headers = [...table().querySelectorAll('[role="columnheader"]')].map(h => h.textContent?.trim());
    expect(headers).toEqual(expect.arrayContaining(['번호', '상태', '담당']));
    const rows = [...table().querySelectorAll('[role="row"]')].map(row => [...row.querySelectorAll('[role="cell"], [role="gridcell"]')].map(cell => cell.textContent?.trim()));
    const assigned = rows.find(cells => cells.some(c => c?.includes('담당 있는 항목')))!;
    const unassigned = rows.find(cells => cells.some(c => c?.includes('담당 없는 항목')))!;
    expect(assigned).toEqual(expect.arrayContaining(['VI-7', '수정 요청', '나']));
    // Decided copy (lead, 3763f fix 1c): no assignee reads «미지정» in the table as in the item detail.
    expect(unassigned).toEqual(expect.arrayContaining(['VI-8', '등록', '미지정']));
  });
});

describe('the basis comment choice reads person-written text (#3763)', () => {
  it('shows each comment excerpt through the SDK user-text rule, still clamped to two lines', async () => {
    const server = mount();
    server.activity.push({ kind: 'comment', id: 'comment-basis', at: AT, actorId: OTHER, body: '다음 Round에서 다시 확인합니다.', bodyRichContent: null, correctsCommentId: null, references: [] });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    let excerpt: HTMLElement | undefined;
    await waitFor(() => {
      excerpt = [...properties().querySelectorAll<HTMLElement>('label span')].find(node => node.textContent?.includes('다음 Round에서 다시 확인합니다.'));
      expect(excerpt).toBeDefined();
    });
    expect(excerpt?.classList.contains('user-text')).toBe(true);
    expect(excerpt?.classList.contains('line-clamp-2')).toBe(true);
  });
});

describe('people names and the assignee picker (3763i)', () => {
  const PICKED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  /** The radio choices of the 담당 field (the group its label names). */
  const choices = () => {
    const group = [...properties().querySelectorAll('[role="radiogroup"]')].find(g => document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent?.trim().startsWith('담당'));
    return [...group?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []].map(r => properties().querySelector(`label[for="${r.id}"]`)?.textContent?.trim());
  };
  async function openAssignee(options: Options) {
    const server = mount(options);
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    return server;
  }

  it('shows the current assignee by name in the detail and among the choices; without a people search only the two radio choices remain', async () => {
    await openAssignee({ assignee: OTHER, people: { [OTHER]: '강민서' } });
    await waitFor(() => expect(choices()).toEqual(['나', '강민서 (현재 담당)']));
    expect([...properties().querySelectorAll('dt')].find(dt => dt.textContent === '담당')?.nextElementSibling?.textContent).toBe('강민서');
    expect(properties().querySelector('[role="combobox"]')).toBeNull();
  });

  it('labels the viewer as current assignee with the same name the 담당 row shows', async () => {
    await openAssignee({ assignee: ID, people: { [ID]: '한지우' } });
    await waitFor(() => expect(choices()).toEqual(['나 · 한지우 (현재 담당)']));
    expect([...properties().querySelectorAll('dt')].find(dt => dt.textContent === '담당')?.nextElementSibling?.textContent).toBe('한지우');
  });

  it('a searched person can be chosen as 담당 and is sent as assigneeActorId', async () => {
    const searchPeople = vi.fn<PeopleSearch>(async query => query === '윤' ? [{ userId: PICKED, displayName: '윤도현', affiliation: '식각공정팀' }] : []);
    const server = await openAssignee({ assignee: OTHER, people: { [OTHER]: '강민서' }, searchPeople });
    await waitFor(() => expect(field('담당').getAttribute('role')).toBe('combobox'));
    expect(choices()).toEqual([]);
    click(field('담당'));
    const listbox = () => find('[role="listbox"]');
    expect([...listbox().querySelectorAll('[role="option"]')].map(o => o.textContent?.trim())).toEqual(['나', '강민서 (현재 담당)']);
    type(find<HTMLInputElement>('[aria-autocomplete="list"]'), '윤');
    await waitFor(() => expect(listbox().textContent).toContain('윤도현 (식각공정팀)'));
    expect([...listbox().querySelectorAll('[role="option"]')].map(o => o.textContent?.trim())).toEqual(['나', '강민서 (현재 담당)', '윤도현 (식각공정팀)']);
    click([...listbox().querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent?.includes('윤도현'))!);
    expect(field('담당').textContent).toContain('윤도현 (식각공정팀)');
    type(field('결정 사유'), '담당 지정');
    click(stateChangeSubmit('조사 중'));

    await waitFor(() => expect(server.actions).toHaveLength(1));
    expect(server.actions[0]).toMatchObject({ action: 'logLifecycle.validationIssueChangeState', input: { toState: 'investigating', assigneeActorId: PICKED } });
  });

  it('shows the assignee by name in the Round’s issue table, and the fallback for a person without a name', async () => {
    mount({ people: { [OTHER]: '강민서' }, rows: () => [
      { id: ISSUE, projectId: ID, firstRoundId: ID, title: '이름 있는 담당', reporterActorId: OTHER, createdAt: AT, lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo: 7, state: 'fix_requested', assigneeActorId: OTHER },
      { id: OTHER, projectId: ID, firstRoundId: ID, title: '이름 없는 담당', reporterActorId: OTHER, createdAt: AT, lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo: 8, state: 'reported', assigneeActorId: PICKED },
    ] });
    const table = () => find('[role="region"][aria-label="사람 등록 항목"]');
    const cells = (title: string) => [...table().querySelectorAll('[role="row"]')].map(row => [...row.querySelectorAll('[role="cell"], [role="gridcell"]')].map(cell => cell.textContent?.trim()))
      .find(row => row.some(c => c?.includes(title)))!;
    await waitFor(() => expect(cells('이름 있는 담당')).toContain('강민서'));
    await waitFor(() => expect(cells('이름 없는 담당')).toContain('이름 확인 불가'));
    expect(cells('이름 없는 담당')).not.toContain('사용자 dddddddd');
  });

  it.each([
    ['blank', ''],
    ['whitespace-only', '   '],
    ['bare UUID', '99999999-9999-4999-8999-999999999999'],
  ] as const)('ignores %s self displayName from a late lookup and validates searched people in IssueState', async (_kind, rawName) => {
    let resolveLookup!: (members: readonly { userId: string; displayName: string; affiliation: string }[]) => void;
    const lookupPeople = vi.fn(() => new Promise<readonly { userId: string; displayName: string; affiliation: string }[]>(resolve => { resolveLookup = resolve; }));
    let resolveSearch!: (members: readonly { userId: string; displayName: string; affiliation: string }[]) => void;
    const searchPeople = vi.fn<PeopleSearch>(() => new Promise(resolve => { resolveSearch = resolve; }));
    await openAssignee({ assignee: ID, lookupPeople, searchPeople });
    await waitFor(() => expect(field('담당').getAttribute('role')).toBe('combobox'));

    await act(async () => { resolveLookup([{ userId: ID, displayName: rawName, affiliation: '' }]); });
    click(field('담당'));
    const listbox = () => find('[role="listbox"]');
    await waitFor(() => expect([...listbox().querySelectorAll('[role="option"]')].map(o => o.textContent?.trim())).toEqual(['나 (현재 담당)']));

    type(find<HTMLInputElement>('[aria-autocomplete="list"]'), '검색');
    await act(async () => { resolveSearch([{ userId: PICKED, displayName: rawName, affiliation: '식각팀' }]); });
    await waitFor(() => expect(listbox().textContent).toContain('이름 확인 불가 (식각팀)'));
    expect(listbox().textContent).not.toContain('99999999-9999-4999-8999-999999999999');
  });

  const SAME_A = '11111111-1111-4111-8111-111111111111';
  const SAME_B = '22222222-2222-4222-8222-222222222222';

  it('distinguishes two searched people with the same name and affiliation in the assignee combobox and submits the chosen id', async () => {
    const searchPeople = vi.fn<PeopleSearch>(async query => query === '김'
      ? [{ userId: SAME_A, displayName: '김민수', affiliation: '식각팀' }, { userId: SAME_B, displayName: '김민수', affiliation: '식각팀' }]
      : []);
    const server = await openAssignee({ assignee: OTHER, people: { [OTHER]: '강민서' }, searchPeople });
    await waitFor(() => expect(field('담당').getAttribute('role')).toBe('combobox'));
    click(field('담당'));
    const listbox = () => find('[role="listbox"]');
    type(find<HTMLInputElement>('[aria-autocomplete="list"]'), '김');
    await waitFor(() => expect(within(listbox()).getByRole('option', { name: `김민수 (식각팀) · ${SAME_A}` })).toBeTruthy());
    const optionB = within(listbox()).getByRole('option', { name: `김민수 (식각팀) · ${SAME_B}` });
    click(optionB);
    expect(field('담당').textContent).toContain(`김민수 (식각팀) · ${SAME_B}`);
    type(field('결정 사유'), '동명이인 지정');
    click(stateChangeSubmit('조사 중'));

    await waitFor(() => expect(server.actions).toHaveLength(1));
    expect(server.actions[0]).toMatchObject({ action: 'logLifecycle.validationIssueChangeState', input: { toState: 'investigating', assigneeActorId: SAME_B } });
  });

  it('scopes assignee presentation, distinguishes it from fixed choices, and keeps the selected exact ID', async () => {
    const searchPeople = vi.fn<PeopleSearch>(async (query, _signal, options) => {
      if (query === 'refresh') return [{ userId: SAME_A, displayName: '새 이름', affiliation: '' }];
      if (query !== 'names') return [];
      return options?.personPresentation ? [
        { userId: SAME_A, displayName: 'Na', affiliation: '', disambiguation: 'Na@first.test' },
        { userId: SAME_B, displayName: '나', affiliation: '', disambiguation: 'other' },
        { userId: PICKED, displayName: 'Na', affiliation: '', disambiguation: 'Na@second.test' },
      ] : [{ userId: SAME_A, displayName: 'old@example.test', affiliation: '' }];
    });
    const server = await openAssignee({ assignee: OTHER, people: { [OTHER]: '강민서' }, searchPeople });
    const listbox = () => within(find('[role="listbox"]'));
    const search = () => find<HTMLInputElement>('[aria-autocomplete="list"]');
    click(field('담당'));
    type(search(), 'names');
    await waitFor(() => expect(listbox().getByRole('option', { name: 'Na@first.test' })).toBeTruthy());
    expect(listbox().getByRole('option', { name: '나' })).toBeTruthy();
    expect(listbox().getByRole('option', { name: '나 · other' })).toBeTruthy();
    click(listbox().getByRole('option', { name: 'Na@first.test' }));
    expect(field('담당').textContent).toContain('Na@first.test');
    click(field('담당'));
    type(search(), 'refresh');
    await waitFor(() => expect(listbox().getByRole('option', { name: '새 이름', selected: true })).toBeTruthy());
    expect(field('담당').textContent).toContain('새 이름');
    click(listbox().getByRole('option', { name: '새 이름' }));
    type(field('결정 사유'), '담당 지정');
    click(stateChangeSubmit('조사 중'));
    await waitFor(() => expect(server.actions).toHaveLength(1));
    expect(server.actions[0]).toMatchObject({ input: { assigneeActorId: SAME_A } });
  });

  it('distinguishes two unnamed searched people in the assignee combobox and submits the chosen id, while one alone shows no id', async () => {
    const searchPeople = vi.fn<PeopleSearch>(async query => query === '단독'
      ? [{ userId: SAME_A, displayName: '김민수', affiliation: '식각팀' }]
      : query === '미확인'
        ? [{ userId: SAME_A, displayName: '', affiliation: '식각팀' }, { userId: SAME_B, displayName: SAME_B, affiliation: '식각팀' }]
        : []);
    const server = await openAssignee({ assignee: OTHER, people: { [OTHER]: '강민서' }, searchPeople });
    await waitFor(() => expect(field('담당').getAttribute('role')).toBe('combobox'));
    click(field('담당'));
    const listbox = () => find('[role="listbox"]');
    const searchInput = () => find<HTMLInputElement>('[aria-autocomplete="list"]');
    type(searchInput(), '단독');
    await waitFor(() => expect(within(listbox()).getByRole('option', { name: '김민수 (식각팀)' })).toBeTruthy());
    expect(listbox().textContent).not.toContain(SAME_A);

    type(searchInput(), '미확인');
    await waitFor(() => expect(within(listbox()).getByRole('option', { name: `이름 확인 불가 (식각팀) · ${SAME_A}` })).toBeTruthy());
    const optionB = within(listbox()).getByRole('option', { name: `이름 확인 불가 (식각팀) · ${SAME_B}` });
    click(optionB);
    expect(field('담당').textContent).toContain(`이름 확인 불가 (식각팀) · ${SAME_B}`);
    type(field('결정 사유'), '미확인 동명이인 지정');
    click(stateChangeSubmit('조사 중'));

    await waitFor(() => expect(server.actions).toHaveLength(1));
    expect(server.actions[0]).toMatchObject({ action: 'logLifecycle.validationIssueChangeState', input: { toState: 'investigating', assigneeActorId: SAME_B } });
  });
});

describe('a typed state change is not dropped silently (rq11b Q45)', () => {
  it.each(['취소', 'Escape'] as const)('%s asks before discarding the chosen move and its reason; «계속 작성» keeps them, «버리기» closes', async how => {
    mount();
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    type(field('결정 사유'), '버리지 말아야 할 사유');
    const leave = () => how === '취소'
      ? click(button('취소', find('form', properties())))
      : act(() => { field('결정 사유').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    leave();
    await waitFor(() => expect(document.body.textContent).toContain('작성 중인 내용을 버릴까요?'));
    click(button('계속 작성'));
    await waitFor(() => expect(document.body.textContent).not.toContain('작성 중인 내용을 버릴까요?'));
    expect(field('결정 사유').value).toBe('버리지 말아야 할 사유');

    leave();
    await waitFor(() => expect(button('버리기')).toBeTruthy());
    click(button('버리기'));
    await waitFor(() => expect(properties().querySelector('form')).toBeNull());
  });
});

const leaveQuestion = () => document.querySelector('[role="alertdialog"][aria-label="작성 중인 내용을 버릴까요?"]');

describe('a typed state change holds the address (rq12 Q48)', () => {
  const issueRow = (id: string, title: string, displayNo: number) => ({ id, projectId: ID, firstRoundId: ID, title, reporterActorId: OTHER, createdAt: AT, lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 0, displayNo, state: 'reported', assigneeActorId: null });
  const rows = () => [issueRow(ISSUE, '합성 항목', 12), issueRow(OTHER, '다른 항목', 13)];
  const issueParam = () => new URLSearchParams(window.location.search).get('issue');
  const table = () => find('[role="region"][aria-label="사람 등록 항목"]');
  const moves = {
    close: () => click(find('[role="dialog"] button[aria-label="상세 닫기"]')),
    'other row': () => click(button('다른 항목', table())),
    back: () => act(async () => { window.history.back(); await new Promise(resolve => setTimeout(resolve, 20)); }),
  };

  it.each(Object.keys(moves) as (keyof typeof moves)[])('%s asks before the drawer leaves the typed reason, and keeps it', async move => {
    mount({ rows });
    await waitFor(() => expect(button('합성 항목', table())).toBeTruthy());
    if (move === 'back') {
      // The person opened the item from the table, so Back goes to the Round without it.
      click(find('[role="dialog"] button[aria-label="상세 닫기"]'));
      await waitFor(() => expect(issueParam()).toBeNull());
      click(button('합성 항목', table()));
      await waitFor(() => expect(issueParam()).toBe(ISSUE));
    }
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    type(field('결정 사유'), '옮기기 전에 쓴 사유');

    await moves[move]();
    await waitFor(() => expect(leaveQuestion()).not.toBeNull());
    expect(issueParam()).toBe(ISSUE);
    click(button('계속 작성'));
    await waitFor(() => expect(leaveQuestion()).toBeNull());
    expect(issueParam()).toBe(ISSUE);
    expect(field('결정 사유').value).toBe('옮기기 전에 쓴 사유');
  });

  it('lets the drawer close without asking once nothing is chosen', async () => {
    mount({ rows });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    click(find('[role="dialog"] button[aria-label="상세 닫기"]'));
    await waitFor(() => expect(issueParam()).toBeNull());
    expect(leaveQuestion()).toBeNull();
  });
});

describe('a move off a typed state change is one write, its effect only when it lands (#3763 C1, C2)', () => {
  const issueParam = () => new URLSearchParams(window.location.search).get('issue');
  const dialog = (name: string) => [...document.querySelectorAll('[role="dialog"]')].find(node => node.getAttribute('aria-label') === name || node.querySelector('h2')?.textContent === name) ?? null;
  async function typedReason() {
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    type(field('결정 사유'), '옮기기 전에 쓴 사유');
  }

  it('«Gate 결정» asks first; «계속 작성» keeps the issue and its reason, the discard closes it and opens the Gate', async () => {
    mount({ permissions: [ISSUE_CONTRIBUTE, ISSUE_TRIAGE, GATE_DECIDE] });
    await typedReason();
    click(button('Gate 결정'));
    await waitFor(() => expect(leaveQuestion()).not.toBeNull());
    click(button('계속 작성'));
    await waitFor(() => expect(leaveQuestion()).toBeNull());
    expect(issueParam()).toBe(ISSUE);
    expect(field('결정 사유').value).toBe('옮기기 전에 쓴 사유');
    expect(dialog('Gate 결정')).toBeNull();

    click(button('Gate 결정'));
    await waitFor(() => expect(leaveQuestion()).not.toBeNull());
    click(button('버리기'));
    await waitFor(() => expect(issueParam()).toBeNull());
    await waitFor(() => expect(dialog('Gate 결정')).not.toBeNull());
  });

  it('a «항목 등록» kept out by «계속 작성» does not come back when the drawer is closed later', async () => {
    mount();
    await typedReason();
    click(button('항목 등록'));
    await waitFor(() => expect(leaveQuestion()).not.toBeNull());
    click(button('계속 작성'));
    await waitFor(() => expect(leaveQuestion()).toBeNull());
    click(find('[role="dialog"] button[aria-label="상세 닫기"]'));
    await waitFor(() => expect(leaveQuestion()).not.toBeNull());
    click(button('버리기'));
    await waitFor(() => expect(issueParam()).toBeNull());
    expect(dialog('항목 등록')).toBeNull();
  });
});

describe('issue state refusal invalidation and focus (#4201)', () => {
  it('derives re-read focus restoration from spec.invalidatesOnRefusal: restores focus after not_found re-read and does not invalidate on forbidden', async () => {
    let first = true;
    const nfServer = mount({
      respond: () => {
        if (!first) return undefined;
        first = false;
        return answer('not_found');
      },
    });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    const nfSubmit = stateChangeSubmit('조사 중');
    act(() => nfSubmit.focus());
    const fixup = focusFixup();
    let release!: () => void;
    nfServer.detailGate = new Promise(done => { release = done; });
    try {
      click(nfSubmit);
      await waitFor(() => expect(nfServer.actions).toHaveLength(1));
      await waitFor(() => expect(properties().closest('[hidden]')).not.toBeNull());
      await act(async () => { await settleQueries(); });
      expect(properties().contains(document.activeElement)).toBe(false);
      nfServer.detailGate = null;
      await act(async () => release());
      await waitFor(() => {
        expect(properties().closest('[hidden]')).toBeNull();
        expect(document.activeElement).toBe(stateChangeSubmit('조사 중'));
      });
    } finally { fixup.disconnect(); }

    act(() => root.unmount());
    container.remove();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    const forbiddenServer = mount({ respond: () => answer('forbidden') });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    const readsBefore = detailReads(forbiddenServer);
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    const forbiddenSubmit = stateChangeSubmit('조사 중');
    act(() => forbiddenSubmit.focus());
    click(forbiddenSubmit);
    await waitFor(() => expect(forbiddenServer.actions).toHaveLength(1));
    await act(async () => { await settleQueries(); });
    expect(detailReads(forbiddenServer)).toBe(readsBefore);
    expect(properties().closest('[hidden]')).toBeNull();
  });

  it('drops protected detail, clears body and activity, shows missing state with no retry, and keeps focus inside dialog when changeState answers not_found and re-read finds no issue', async () => {
    let missing = false;
    const server = mount({
      respond: () => {
        missing = true;
        return answer('not_found');
      },
      readAnswer: q => (missing && q.endpoint === 'logLifecycle.validationIssueDetail'
        ? ok(null)
        : undefined),
    });
    const note = 'Existing protected activity';
    server.activity.push({ kind: 'comment', id: OTHER, at: AT, actorId: ID, body: note, bodyRichContent: null, correctsCommentId: null, references: [] });
    await waitFor(() => expect(visibleText(find('[role="dialog"]'))).toContain(note));
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    const submit = stateChangeSubmit('조사 중');
    act(() => submit.focus());
    const fixup = focusFixup();
    try {
      click(submit);
      await waitFor(() => expect(server.actions).toHaveLength(1));
      await waitFor(() => {
        const dialog = find('[role="dialog"]');
        expect(dialog.textContent).toContain('선택한 사람 등록 항목을 찾을 수 없거나 읽을 수 없습니다.');
      });
      const dialog = find('[role="dialog"]');
      expect(visibleText(dialog)).not.toContain('합성 설명');
      expect(dialog.textContent).not.toContain(note);
      expect(dialog.querySelector('[data-detail-region="properties"]')).toBeNull();
      expect([...dialog.querySelectorAll('button')].some(b => b.textContent?.trim() === '다시 시도')).toBe(false);
      expect(dialog.contains(document.activeElement)).toBe(true);
    } finally { fixup.disconnect(); }
  });
});
