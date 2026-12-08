// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { groupId, spaceId, type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery } from '@ap/contracts';
import { manifests } from '../../index';
import { GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, PROJECT_MANAGE, ROUND_MANAGE, type IssueActivityEntry, type IssueState, type Project, type RoundDetail, type ValidationIssueDetail } from '../../endpoints';
import LifecyclePage from '../LifecyclePage';

// The real Kernel host renders the Round workbench per test; its first lazy reads can outlast the 5 s default under CI load.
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
let root: Root;
let container: HTMLDivElement;
let restoreGeometry: () => void;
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

type Options = {
  permissions?: readonly string[];
  /** What the server sends as `allowedTransitions`; defaults to the fixture of the current state. */
  moves?: ValidationIssueDetail['allowedTransitions'];
  /** Answers the next change instead of the fake server's own judgement. */
  respond?: (request: MenuAction) => ActionResponse<unknown> | undefined;
  rows?: () => unknown[];
};
/** A fake server: the issue's state, version and activity live here, and a change moves them as the real action does. */
function mount(options: Options = {}) {
  const server = {
    state: 'reported' as IssueState, version: 0, assignee: null as string | null, activity: [] as IssueActivityEntry[],
    actions: [] as MenuAction[], queries: [] as MenuQuery<Record<string, unknown>>[],
  };
  const detail = (): ValidationIssueDetail => ({
    id: ISSUE, projectId: ID, firstRoundId: ID, title: '합성 항목', body: '합성 설명', expected: null, actual: null, repro: null,
    reporterActorId: OTHER, createdAt: AT, displayNo: 12, state: server.state, assigneeActorId: server.assignee, lastTransition: null,
    stateVersion: String(server.version), allowedTransitions: options.moves ?? MOVES[server.state] ?? [], occurrences: { rows: [] },
  });
  const session = testSession(['platform:view', ...(options.permissions ?? [ISSUE_CONTRIBUTE, ISSUE_TRIAGE])] as Parameters<typeof testSession>[0], { user: { id: ID } });
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async q => {
      server.queries.push(q as MenuQuery<Record<string, unknown>>);
      const p = q.params as Record<string, unknown>;
      if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
      if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
      if (q.endpoint === 'logLifecycle.requests') return ok({ rows: [], total: 0 });
      if (q.endpoint === 'logLifecycle.validationIssues') return ok({ rows: options.rows?.() ?? [] });
      if (q.endpoint === 'logLifecycle.validationIssueDetail') return ok(p.issueId === ISSUE ? detail() : null);
      if (q.endpoint === 'logLifecycle.validationIssueActivity') {
        const categories = p.categories as string[] | undefined;
        return ok({ rows: server.activity.filter(entry => !categories || categories.includes(entry.kind === 'transition' ? 'history' : entry.kind)) });
      }
      if (q.endpoint === 'logLifecycle.roundDiscussion') return ok({ rows: [] });
      return ok(null);
    },
    menuAction: async req => {
      server.actions.push(req);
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
  window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${ID}?v=1&issue=${ISSUE}`);
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>
    <LifecyclePage params={{ projectId: ID, roundId: ID }} /><DetailHost />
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
const properties = () => find('[data-detail-region="properties"]');
/** The control a visible label names (the label may carry a required mark after the name). */
function field(name: string, parent: ParentNode = properties()): HTMLInputElement {
  const label = [...parent.querySelectorAll('label')].find(l => l.textContent?.trim().startsWith(name) && l.htmlFor);
  const control = label && document.getElementById(label.htmlFor);
  if (!control) throw new Error(`Missing field ${name}`);
  return control as HTMLInputElement;
}
const detailReads = (server: ReturnType<typeof mount>) => server.queries.filter(q => q.endpoint === 'logLifecycle.validationIssueDetail').length;

describe('issue state and assignee in the item detail (3763f)', () => {
  it('a triage holder moves the item with a reason and an assignee; the newest activity entry is the transition and the issue list is re-read', async () => {
    const server = mount();
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    const listReads = server.queries.filter(q => q.endpoint === 'logLifecycle.validationIssues').length;
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    type(field('결정 사유'), '재현 확인 시작');
    click(button('조사 중', find('form', properties())));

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
    } });
    await waitFor(() => expect(button('상태 변경', properties())).toBeTruthy());
    click(button('상태 변경', properties()));
    choose(radio('조사 중', properties()));
    await waitFor(() => expect(radio('나', properties())).toBeTruthy());
    choose(radio('나', properties()));
    type(field('결정 사유'), '충돌 뒤에도 남을 사유');
    const before = detailReads(server);
    click(button('조사 중', find('form', properties())));

    await waitFor(() => expect(properties().textContent).toContain('다른 사람이 먼저'));
    expect(detailReads(server)).toBeGreaterThan(before);
    expect(field('결정 사유').value).toBe('충돌 뒤에도 남을 사유');
    expect(radio('조사 중', properties()).getAttribute('aria-checked')).toBe('true');
    expect(radio('나', properties()).getAttribute('aria-checked')).toBe('true');

    // The kept input goes again against the re-read version.
    click(button('조사 중', find('form', properties())));
    await waitFor(() => expect(server.actions).toHaveLength(2));
    expect(server.actions[1]).toMatchObject({ expectedVersion: '1', input: { toState: 'investigating', reason: '충돌 뒤에도 남을 사유', assigneeActorId: ID } });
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
    click(button('기각', form));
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
    click(button('기각', form));
    if ('sent' in expected) {
      await waitFor(() => expect(server.actions).toHaveLength(1));
      expect(server.actions[0]).toMatchObject({ input: { toState: 'dismissed', duplicateOfIssueId: expected.sent } });
      expect(server.queries.some(q => q.endpoint === 'logLifecycle.validationIssues' && q.params.projectId === ID)).toBe(true);
    } else {
      await waitFor(() => expect(properties().textContent).toContain(expected.message));
      expect(server.actions).toHaveLength(0);
    }
  });

  it('UX-3 tells a viewer without lifecycle:issue-contribute why there is no comment composer', async () => {
    mount({ permissions: [ISSUE_TRIAGE] });
    const activity = () => find('[data-detail-region="activity"]');
    await waitFor(() => expect(activity().textContent).toContain('댓글을 작성할 권한이 없습니다.'));
    expect(activity().querySelector('[contenteditable="true"]')).toBeNull();
    expect([...activity().querySelectorAll('button')].map(b => b.textContent?.trim())).not.toContain('댓글 남기기');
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
    expect(unassigned).toEqual(expect.arrayContaining(['VI-8', '등록', '없음']));
  });
});
