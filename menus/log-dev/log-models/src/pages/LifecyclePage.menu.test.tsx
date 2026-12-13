// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeAccessibleName, getRole } from 'dom-accessibility-api';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Cpu } from 'lucide-react';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { formText, STAGE_TEXT } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { manifests } from '../index';
import { GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE } from '../endpoints';
import { setRoundSourceView } from '../round-source-slot';
import LifecyclePage, { formatProjectEventSnapshot } from './LifecyclePage';
// eslint-disable-next-line ap/no-menu-mock-import -- Test-only MEN-8 migration reuses the E2E menu fixture and handlers without altering product code.
import { logLifecycleMock, logModelsActionsMock, mockProjectTransitions } from '../mock/index';
// eslint-disable-next-line ap/no-menu-mock-import -- Test-only: adds one history event to the shared fixture and removes it again.
import { events as fixtureEvents } from '../mock/fixtures';

const PROJECT = '14470000-0000-4000-8000-000000000101';
const ROUND = '14470000-0000-4000-8000-000000000201';
const REQUEST = '14470000-0000-4000-8000-000000000301';
const ATTEMPT = '14470000-0000-4000-8000-000000000401';
const registry = createRegistry({ permissions: [GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE], spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-models' }], groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }], menus: manifests });
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
function Slot() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
let restore: () => void;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => { restore = stubCompactTableGeometry(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); Element.prototype.scrollIntoView = vi.fn(); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); restore(); });
function mount(route = 'round', search = '') {
  const session = testSession(['platform:view', GATE_DECIDE, PROJECT_MANAGE, ROUND_MANAGE], { user: { id: 'admin' } });
  const adapter = testAdapter({ session: () => session, menuQuery: async q => {
    const endpoint = logLifecycleMock.find(e => e.spec.id === q.endpoint);
    return ok(endpoint ? await endpoint.handle({ params: q.params, actor: 'admin' } as never) : null);
  } });
  const path = manifests.find(m => m.id === (route === 'models' ? 'log-models' : route === 'requests' ? 'log-validation-requests' : route === 'project' ? 'log-model-project' : 'log-model-round'))!.path.replace(':projectId', PROJECT).replace(':roundId', ROUND);
  window.history.replaceState(null, '', `${path}?v=1${search}`);
  act(() => root.render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><LifecyclePage params={route === 'models' || route === 'requests' ? {} : { projectId: PROJECT, ...(route === 'round' ? { roundId: ROUND } : {}) }} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
}


function button(name: string) {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);
  if (!node) throw new Error(`Missing button ${name}`);
  return node;
}
// IM-05/IM-04 (#3733): rule openers are named «<id> · <description> <open detail>» and request openers show the shortest unique id prefix.
function buttonMatching(pattern: RegExp) {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => pattern.test(b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''));
  if (!node) throw new Error(`Missing button ${pattern}`);
  return node;
}
const click = (node: HTMLElement) => act(() => node.click());
async function waitFor(assertion: () => void) {
  for (let i = 0; i < 50; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 49) throw error; }
  }
}
describe('MEN-8 lifecycle menu assertions', () => {
  it('model with no development project shows 개발 건 없음', async () => {
    mount('models');
    await waitFor(() => expect(document.body.textContent).toContain('개발 건 없음'));
  });
  it('project lists five workspace stages', async () => {
    mount('project');
    await waitFor(() => expect(document.querySelector('[aria-label="작업 진행"]')?.querySelectorAll('li')).toHaveLength(5));
  });
  it('Gate approval is disabled for the incomplete synthetic Round', async () => {
    mount();
    await waitFor(() => expect(button('Gate 결정')).toBeTruthy());
    click(button('Gate 결정'));
    await waitFor(() => expect(document.querySelector('input[type="radio"][value="approved"]')?.hasAttribute('disabled')).toBe(true));
  });
  it('registration from a Round fixes that Round', async () => {
    mount();
    await waitFor(() => expect(document.querySelector('[role="tab"]')).toBeTruthy());
    const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith('설정·이력'))!;
    act(() => tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    await waitFor(() => expect(button('요청 등록')).toBeTruthy());
    click(button('요청 등록'));
    await waitFor(() => {
      const label = [...document.querySelectorAll('label')].find(l => l.textContent === '차수· 필수')!;
      const input = document.getElementById(label.htmlFor) as HTMLInputElement;
      expect(input.disabled).toBe(true); expect(input.value).toBe('3차'); expect(input.title).toBe(ROUND);
    });
  });
  it('purged excerpt has unknown state without deletion claims or a read action', async () => {
    mount('round', `&request=${REQUEST}&attempt=${ATTEMPT}&result=NOT_CHECKED`);
    await waitFor(() => expect(buttonMatching(/^SEQ-002 · .+ 상세 열기$/)).toBeTruthy());
    expect(document.querySelector('[aria-label="규칙 결과"]')?.textContent).toContain('SEQ-002');
    expect(document.querySelector('[aria-label="규칙 결과"]')?.textContent).not.toContain('TIME-001');
    click(buttonMatching(/^SEQ-002 · .+ 상세 열기$/));
    await waitFor(() => expect(document.body.textContent).toContain('발췌 상태 알 수 없음'));
    expect(document.body.textContent).not.toMatch(/삭제됨|만료/);
    expect([...document.querySelectorAll('button')].some(b => b.textContent === '발췌 보기')).toBe(false);
  });
  it('excerpt body requires an explicit read', async () => {
    mount('round', `&request=${REQUEST}&attempt=${ATTEMPT}&result=ERROR`);
    await waitFor(() => expect(buttonMatching(/^TIME-001 · .+ 상세 열기$/)).toBeTruthy());
    click(buttonMatching(/^TIME-001 · .+ 상세 열기$/));
    await waitFor(() => expect(button('발췌 보기')).toBeTruthy());
    expect(document.body.textContent).not.toContain('SYNTHETIC FIXTURE · 이벤트 형식 해석 실패');
    click(button('발췌 보기'));
    await waitFor(() => expect(document.body.textContent).toContain('SYNTHETIC FIXTURE · 이벤트 형식 해석 실패'));
  });
});

const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const fixtureText = [
  ['[role="cell"][data-column], [role="cell"][data-column] span, dd, dd span, .t-mono.text-text-secondary, [role="option"], [data-testid="workspace-summary"] span', /^(한빛설비|다온장비|식각 모델|식각|박막|세정|김개발)$/],
  ['[role="cell"][data-column="processes"]', /^식각 · 박막$/],
  ['dd, p', /^합성 fixture$/],
  ['[data-column="rule"] button .line-clamp-2', /^(?:· )?이벤트 순서와 해석 형식 일치$/],
  ['[data-column="observed"] span.line-clamp-2', /^(순서 불일치|미검증|일치)$/],
  ['[data-column="opinion"] span, [role="option"]', /^(등급 [1-4]|표식 [12])$/],
  ['[data-column="title"] button', /^종료 이벤트 순서 확인 필요$/],
  ['[role="cell"][data-column="actor"]', /^검토자 A$/],
] as const;

function assertNoHangulUi() {
  const exceptions = new Map<Text, string>();
  const elements = [document.body, ...document.body.querySelectorAll('*')];
  for (const el of elements) {
    for (const node of el.childNodes) {
      if (!(node instanceof Text)) continue;
      const value = node.data.trim();
      const vfTab = el.matches('[role="tab"][id$="-trigger-vf-review"]') && value === '로그 검증 항목';
      const vfHeader = el.matches('[data-testid="result-first-workbench"] > div > button') && /^로그 검증 결정 필요 \d+ · 근거 변경 \d+( · 적용 갱신 필요)?$/.test(value);
      const vfGate = el.matches('section[aria-label$="· Server decision basis"] > button') && /^로그 검증 항목 · 결정 필요 \d+ · 보류 \d+( · 적용 갱신 필요)? · Gate 결정과 별개$/.test(value);
      if (vfTab || vfHeader || vfGate || fixtureText.some(([selector, pattern]) => el.matches(selector) && pattern.test(value))) {
        exceptions.set(node, node.data);
      }
    }
  }
  // Computed names may include descendant text. Clear only the fixture nodes for the assertion.
  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const nameOptions = {
    computedStyleSupportsPseudoElements: false,
    getComputedStyle(el: Element) {
      const cached = styleCache.get(el);
      if (cached) return cached;
      const style = window.getComputedStyle(el);
      styleCache.set(el, style);
      return style;
    },
  };
  const leaks: string[] = [];
  const check = (el: Element, kind: string, rawText: string) => {
    // The rule opener's name repeats the visible rule description, which is mock/server data like the exempted text nodes.
    const text = el.tagName === 'BUTTON' ? rawText.replace(/^(RULE-\d+ · ).+( open detail)$/, '$1$2') : rawText;
    if (HANGUL.test(text)) leaks.push(`${kind} "${text}" on ${el.tagName}`);
  };
  try {
    for (const node of exceptions.keys()) node.data = '';
    for (const el of elements) {
      const text = [...el.childNodes].filter(node => node instanceof Text).map(node => node.textContent).join('');
      check(el, 'Text', text);
      if (getRole(el) || el.hasAttribute('aria-labelledby')) {
        check(el, 'Accessible name', computeAccessibleName(el, nameOptions));
      }
      for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) {
        check(el, attr, el.getAttribute(attr) ?? '');
      }
    }
    expect(leaks).toEqual([]);
  } finally {
    for (const [node, value] of exceptions) node.data = value;
  }
}

describe('F-1 list page ownership', () => {
  it('the model screen supplies its single PlatformPage', async () => {
    mount('models');
    await waitFor(() => expect(document.querySelector('[aria-label="모델 목록"]')).toBeTruthy());
    expect(document.querySelectorAll('[data-platform-page]')).toHaveLength(1);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
  });

  it.each([
    [
      'models',
      'ETCH-300',
      () => {
        const search = document.querySelector<HTMLInputElement>('input[type="search"][aria-label="Search model code or name"]');
        expect(search).not.toBeNull();
        expect(search?.placeholder).toBe('Search model code or name');
        expect(button('Filter & sort models')).toBeTruthy();
        expect(button('New project')).toBeTruthy();
        expect(document.body.textContent).toContain('Unclassified');
      },
    ],
    [
      'requests',
      '14470000',
      async () => {
        expect(document.querySelector('[role="group"][aria-label="Request state"]')).not.toBeNull();
        expect(button('More filters (0)')).toBeTruthy();
        expect(button('Run window details')).toBeTruthy();
        click(buttonMatching(/^14470000/));
        await waitFor(() => expect(document.querySelector('section[aria-label="Attempt history"]')).not.toBeNull());
        expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Request detail');
        expect(button('Open Round results')).toBeTruthy();
        expect(document.body.textContent).toContain('Ended requests cannot be re-run');
      },
    ],
    [
      'project',
      'ETCH-300',
      async () => {
        await waitFor(() => expect(button('Logs')).toBeTruthy());
        click(button('Logs'));
        await waitFor(() => expect(button('Round details')).toBeTruthy());
        expect(document.querySelector('[aria-label="Workspace progress"]')?.querySelectorAll('li')).toHaveLength(5);
        click(button('Manage project'));
        await waitFor(() => expect(button('Cancel project')).toBeTruthy());
        expect([...document.querySelectorAll('button')].map(el => computeAccessibleName(el))).not.toContain('Move to Beta');
        assertNoHangulUi();
        const historyTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith('History'));
        expect(historyTab).toBeTruthy();
        act(() => { historyTab!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
        await waitFor(() => expect(document.body.textContent).toContain('Project created'));
      },
    ],
    [
      'round',
      'RULE-001',
      async () => {
        expect(button('Gate decision')).toBeTruthy();
        expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.startsWith('Results · Issues')).toBe(true);
        assertNoHangulUi();
        setRoundSourceView(() => <div data-testid="source-slot-body">source</div>);
        try {
          const sourceTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith('Source'))!;
          act(() => { sourceTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
          await waitFor(() => expect(document.querySelector('[data-testid="round-source-slot"]')?.textContent).toContain('read-only'));
        } finally {
          setRoundSourceView(null);
        }
      },
    ],
  ] as const)('renders %s without Hangul UI copy in English mode except mock data (#3722)', async (route, marker, assertRoute) => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    mount(route);
    await waitFor(() => expect(document.body.textContent).toContain(marker));
    await assertRoute();
    assertNoHangulUi();
  });
});

describe('project history snapshot', () => {
  it('shortens a sent verdict revision and preserves the UUID-shaped recipient in History', async () => {
    const revisionId = '14470000-0000-4000-8000-000000000901';
    const recipient = '25580000-0000-4000-8000-000000000902';
    const added = {
      ...fixtureEvents[0]!,
      id: '477a0000-0000-4000-8000-000000000905',
      kind: 'result_sent' as const,
      before: {},
      after: {
        roundId: ROUND,
        recipient,
        summaryRef: { verdict: 'incomplete', verdictRevision: `rev:${revisionId}` },
      },
    };
    fixtureEvents.push(added);
    try {
      mount('project');
      await waitFor(() => expect(button('로그')).toBeTruthy());
      const historyTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith('이력'));
      act(() => { historyTab!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
      await waitFor(() => expect(document.body.textContent).toContain('3차 보낸 기록'));
      const historyPanel = document.querySelector('[role="tabpanel"]:not([hidden])')?.textContent ?? '';
      expect.soft(historyPanel).toContain('판정 리비전: rev:14470000…');
      expect.soft(historyPanel).toContain(`받는 사람: ${recipient}`);
      expect(historyPanel).not.toContain(revisionId);
    } finally {
      fixtureEvents.splice(fixtureEvents.indexOf(added), 1);
    }
  });

  it('names the event Round on a send record in project history', async () => {
    const added = { ...fixtureEvents[0]!, id: '14470000-0000-4000-8000-000000000699', kind: 'result_sent' as const,
      before: null, after: { roundId: ROUND, recipient: '합성 검증팀' } };
    fixtureEvents.push(added);
    try {
      mount('project');
      await waitFor(() => expect(button('로그')).toBeTruthy());
      const historyTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith('이력'));
      act(() => { historyTab!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
      await waitFor(() => expect(document.body.textContent).toMatch(/3차 보낸 기록.*합성 검증팀/s));
    } finally {
      fixtureEvents.splice(fixtureEvents.indexOf(added), 1);
    }
  });

  it.each([
    ['new', formText.kindNew, '유형: 신규', 'Type: New'],
    ['redevelopment', formText.kindRedevelopment, '유형: 재개발', 'Type: Redevelopment'],
  ] as const)('shares the registration label for %s in both languages', (kind, label, ko, en) => {
    expect(formatProjectEventSnapshot({ kind }, 'ko')).toBe(ko);
    expect(formatProjectEventSnapshot({ kind }, 'en')).toBe(en);
    const original = { ...label };
    Object.assign(label, { ko: '공유 문구', en: 'Shared label' });
    try {
      expect(formatProjectEventSnapshot({ kind }, 'ko')).toBe('유형: 공유 문구');
      expect(formatProjectEventSnapshot({ kind }, 'en')).toBe('Type: Shared label');
    } finally {
      Object.assign(label, original);
    }
  });

  it('shows a snapshot key named like an inherited member as its raw value (#3722)', async () => {
    const added = { ...fixtureEvents[0]!, id: '14470000-0000-4000-8000-000000000699', kind: 'stage_changed' as const, before: { constructor: 'raw', stage: 'beta' }, after: null };
    fixtureEvents.push(added);
    try {
      mount('project');
      await waitFor(() => expect(button('로그')).toBeTruthy());
      click(button('로그'));
      await waitFor(() => expect(button('차수 상세')).toBeTruthy());
      const historyTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith('이력'));
      act(() => { historyTab!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
      await waitFor(() => expect(document.body.textContent).toContain('constructor: raw · 단계: 베타'));
    } finally {
      fixtureEvents.splice(fixtureEvents.indexOf(added), 1);
    }
  });

  it('renders readable project history rows for result_sent, round_logs_opened, round_log_file_deleted, and gate_decided without raw keys or full UUIDs', async () => {
    const attachmentId = 'aa110000-0000-4000-8000-000000000801';
    const deletionEventId = 'bb220000-0000-4000-8000-000000000802';
    const gateDecisionId = '98290d9c-1e02-4915-a2bf-02519f672d4f';
    const added = [
      {
        ...fixtureEvents[0]!,
        id: '14470000-0000-4000-8000-000000000695',
        kind: 'result_sent' as const,
        before: {},
        after: {
          roundId: ROUND,
          recipient: '합성 수신처 B',
          summaryRef: { attemptId: ATTEMPT, verdict: 'incomplete', gateDecisionId: null, verdictRevision: null },
        },
      },
      {
        ...fixtureEvents[0]!,
        id: '14470000-0000-4000-8000-000000000696',
        kind: 'round_logs_opened' as const,
        before: {},
        after: { roundId: ROUND, roundSeq: 3, fileCount: 3 },
      },
      {
        ...fixtureEvents[0]!,
        id: '14470000-0000-4000-8000-000000000697',
        kind: 'round_log_file_deleted' as const,
        before: {},
        after: { roundId: ROUND, attachmentId, eventId: deletionEventId },
      },
      {
        ...fixtureEvents[0]!,
        id: '14470000-0000-4000-8000-000000000698',
        kind: 'gate_decided' as const,
        before: { stage: 'alpha' },
        after: { stage: 'beta', decision: 'approved', targetStage: 'beta', gateDecisionId, selfApproved: true },
      },
    ];
    fixtureEvents.push(...added);
    try {
      mount('project');
      await waitFor(() => expect(button('로그')).toBeTruthy());
      const historyTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(t => t.textContent?.startsWith('이력'));
      act(() => { historyTab!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
      await waitFor(() => expect(document.body.textContent).toContain('합성 수신처 B'));
      const historyPanel = document.querySelector('[role="tabpanel"]:not([hidden])')?.textContent ?? '';
      expect(historyPanel).toContain('3차 보낸 기록');
      expect(historyPanel).toContain('받는 사람: 합성 수신처 B · 보낸 요약: 판정: 불완전');
      expect(historyPanel).toContain('받은 로그로 차수 열기');
      expect(historyPanel).toContain('차수: 3 · 파일 수: 3');
      expect(historyPanel).toContain('3차 받은 로그 삭제');
      expect(historyPanel).toContain('첨부: aa110000…');
      expect(historyPanel).toContain('결정 ID: 98290d9c… · 자기 승인: 예');
      expect(historyPanel).not.toContain('[object Object]');
      expect(historyPanel).not.toContain(ROUND);
      expect(historyPanel).not.toContain(ATTEMPT);
      expect(historyPanel).not.toContain(attachmentId);
      expect(historyPanel).not.toContain(deletionEventId);
      expect(historyPanel).not.toContain(gateDecisionId);
      expect(historyPanel).not.toContain('roundId:');
      expect(historyPanel).not.toContain('roundSeq:');
      expect(historyPanel).not.toContain('fileCount:');
      expect(historyPanel).not.toContain('recipient:');
      expect(historyPanel).not.toContain('summaryRef:');
      expect(historyPanel).not.toContain('차수 ID:');
    } finally {
      for (const item of added) fixtureEvents.splice(fixtureEvents.indexOf(item), 1);
    }
  });
});

it('validates exactly the project stage vocabulary used by the lifecycle screens', () => {
  const open = logModelsActionsMock.find(action => action.spec.id === 'logLifecycle.roundOpen');
  const input = { sampleSet: { files: [], sourceOwner: 'fab-team' } };
  expect(Object.keys(mockProjectTransitions).sort()).toEqual(Object.keys(STAGE_TEXT).sort());
  for (const expectedStage of Object.keys(STAGE_TEXT)) {
    expect(open?.validate?.({ ...input, expectedStage })).toEqual([]);
  }
  expect(open?.validate?.({ ...input, expectedStage: 'constructor' }))
    .toEqual([{ path: ['expectedStage'], code: 'malformed' }]);
});
