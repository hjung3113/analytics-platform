// @vitest-environment jsdom
import { groupId, spaceId, type GroupMember } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { fireEvent, within } from '@testing-library/react';
import { Cpu } from 'lucide-react';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { Action } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { ValidationIssueDetail } from '../../../endpoints';
import { manifests } from '../../../index';
import { IssueDetail } from '../IssueDetail';
import type { IssueApi } from '../issueApi';

const ISSUE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROUND = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VIEWER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';

const personId = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

function makeRegistry() {
  return createRegistry({
    permissions: [],
    spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
    groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
    menus: manifests,
  });
}

function mountIssueDetail({
  issue,
  activity,
  lookupPeople,
  triage,
}: {
  issue: ValidationIssueDetail;
  activity: readonly Record<string, unknown>[];
  lookupPeople: (ids: readonly string[], signal?: AbortSignal) => Promise<readonly GroupMember[]>;
  triage?: Action;
}) {
  const useRead: IssueApi['useRead'] = <T,>(name: string, params: Record<string, unknown>, enabled = true) => {
    if (!enabled) return { protection: { key: name, refreshEpoch: 0, gateClosed: false, outcome: 'answered' }, status: 'done', data: null, retry: vi.fn() };
    if (name === 'validationIssueDetail') return { protection: { key: name, refreshEpoch: 0, gateClosed: false, outcome: 'answered' }, status: 'done', data: issue as T, retry: vi.fn() };
    if (name === 'roundDetail') return { protection: { key: name, refreshEpoch: 0, gateClosed: false, outcome: 'answered' }, status: 'done', data: { id: ROUND, projectId: PROJECT, seq: 3 } as T, retry: vi.fn() };
    if (name === 'validationIssueActivity') {
      const categories = params.categories as readonly string[] | undefined;
      const rows = categories
        ? activity.filter(entry => categories.includes(String(entry.kind)))
        : activity;
      return { protection: { key: name, refreshEpoch: 0, gateClosed: false, outcome: 'answered' }, status: 'done', data: { rows } as T, retry: vi.fn() };
    }
    return { protection: { key: name, refreshEpoch: 0, gateClosed: false, outcome: 'answered' }, status: 'done', data: { rows: [] } as T, retry: vi.fn() };
  };

  const comments = { busy: false, state: () => undefined, composer: vi.fn(), run: vi.fn() };
  const session = testSession(['platform:view'], { user: { id: VIEWER } });
  const adapter = testAdapter({ session: () => session, lookupPeople });
  const preferences = memoryStorage();
  preferences.setItem('platform:lang', 'ko');
  vi.stubGlobal('localStorage', preferences);
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);

  const renderTree = async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={makeRegistry()}>
            <DetailPanelSlotProvider>
              <IssueDetail
                issueId={ISSUE}
                returnFocusRef={createRef()}
                onClose={vi.fn()}
                api={{ useRead }}
                actorId={VIEWER}
                canContribute={false}
                comments={comments}
                epoch={0}
                triage={triage}
              />
              <DetailHost />
            </DetailPanelSlotProvider>
          </PlatformProvider>
        </I18nProvider>,
      );
      await settleQueries();
    });
  };

  const cleanup = () => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  };

  return { renderTree, cleanup };
}

describe('log-models IssueDetail & IssueState pending «…» people names (#4085)', () => {
  it('shows «…» across IssueDetail while lookupPeople is pending and updates on late response', async () => {
    const [reporter, assignee, commenter, linker, uploader, unnamed] = ['1', '2', '3', '4', '5', '6'].map(personId);
    const pendingResolvers: Array<(members: readonly GroupMember[]) => void> = [];
    const lookupPeople = vi.fn(
      () => new Promise<readonly GroupMember[]>(resolve => { pendingResolvers.push(resolve); }),
    );
    const issue: ValidationIssueDetail = {
      id: ISSUE,
      projectId: PROJECT,
      firstRoundId: ROUND,
      title: '보류 이름 테스트',
      body: '본문 설명',
      expected: null,
      actual: null,
      repro: null,
      reporterActorId: reporter,
      createdAt: '2026-01-02T00:00:00Z',
      displayNo: 7,
      state: 'investigating',
      assigneeActorId: assignee,
      lastTransition: null,
      stateVersion: '1',
      allowedTransitions: [],
      occurrences: {
        rows: [
          {
            id: 'occ-1',
            roundId: ROUND,
            attemptId: null,
            ruleResultId: null,
            linkerActorId: linker,
            createdAt: '2026-01-02T00:00:00Z',
            evidence: [],
          },
        ],
      },
    };
    const activity = [
      {
        kind: 'comment',
        id: 'comment-1',
        at: '2026-01-02T00:01:00Z',
        actorId: commenter,
        body: '댓글 본문',
        bodyRichContent: null,
        correctsCommentId: null,
        references: [],
      },
      {
        kind: 'comment',
        id: 'comment-2',
        at: '2026-01-02T00:02:00Z',
        actorId: unnamed,
        body: '미확인 작성자 댓글',
        bodyRichContent: null,
        correctsCommentId: null,
        references: [],
      },
      {
        kind: 'attachment',
        id: 'att-event-1',
        at: '2026-01-02T00:03:00Z',
        actorId: uploader,
        action: 'attached',
        attachmentId: 'att-1',
        fileName: 'trace.log',
        sizeBytes: 128,
      },
    ];

    const { renderTree, cleanup } = mountIssueDetail({ issue, activity, lookupPeople });
    try {
      await renderTree();
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();
      const row = (label: string) =>
        [...(dialog?.querySelectorAll('dt') ?? [])].find(dt => dt.textContent === label)?.nextElementSibling?.textContent;

      // While lookupPeople is still pending, every unresolved actor shows «…» and never «이름 확인 불가» or UUID fragments.
      expect(row('등록자')).toBe('…');
      expect(row('담당')).toBe('…');
      const dialogTextWhilePending = dialog?.textContent ?? '';
      expect(dialogTextWhilePending).not.toContain('이름 확인 불가');
      for (const id of [reporter, assignee, commenter, linker, uploader, unnamed]) {
        expect(dialogTextWhilePending).not.toContain(id.slice(0, 8));
      }
      expect(pendingResolvers.length).toBeGreaterThanOrEqual(1);

      // Late lookup settles with readable names plus unusable values (blank, whitespace, bare UUID).
      await act(async () => {
        for (const resolve of pendingResolvers) {
          resolve([
            { userId: reporter, displayName: '김등록', affiliation: '' },
            { userId: assignee, displayName: '이담당', affiliation: '' },
            { userId: commenter, displayName: '박댓글', affiliation: '' },
            { userId: linker, displayName: '   ', affiliation: '' },
            { userId: uploader, displayName: BARE_UUID, affiliation: '' },
            { userId: unnamed, displayName: '', affiliation: '' },
          ]);
        }
        await settleQueries();
      });

      expect(row('등록자')).toBe('김등록');
      expect(row('담당')).toBe('이담당');
      const settledText = dialog?.textContent ?? '';
      expect(settledText).toContain('박댓글');
      expect(settledText).toContain('이름 확인 불가');
      expect(settledText).not.toContain(BARE_UUID);
      for (const id of [reporter, assignee, commenter, linker, uploader, unnamed]) {
        expect(settledText).not.toContain(id.slice(0, 8));
      }
    } finally {
      cleanup();
    }
  });

  it('shows «…» for current assignee and basis comment author in IssueState while pending and updates on late response', async () => {
    const [reporter, assignee, commenter] = ['1', '2', '3'].map(personId);
    const pendingResolvers: Array<(members: readonly GroupMember[]) => void> = [];
    const lookupPeople = vi.fn(
      () => new Promise<readonly GroupMember[]>(resolve => { pendingResolvers.push(resolve); }),
    );
    const issue: ValidationIssueDetail = {
      id: ISSUE,
      projectId: PROJECT,
      firstRoundId: ROUND,
      title: '상태 전환 대기 테스트',
      body: '본문 설명',
      expected: null,
      actual: null,
      repro: null,
      reporterActorId: reporter,
      createdAt: '2026-01-02T00:00:00Z',
      displayNo: 9,
      state: 'investigating',
      assigneeActorId: assignee,
      lastTransition: null,
      stateVersion: '1',
      allowedTransitions: [
        {
          toState: 'fix_requested',
          requirements: {
            reason: 'optional',
            assigneeActorId: 'required',
            basisCommentId: 'required',
            occurrenceId: 'forbidden',
            duplicateOfIssueId: 'forbidden',
          },
        },
      ],
      occurrences: { rows: [] },
    };
    const activity = [
      {
        kind: 'comment',
        id: 'comment-basis-1',
        at: '2026-01-02T00:01:00Z',
        actorId: commenter,
        body: '근거가 되는 댓글 내용',
        bodyRichContent: null,
        correctsCommentId: null,
        references: [],
      },
    ];

    const { renderTree, cleanup } = mountIssueDetail({
      issue,
      activity,
      lookupPeople,
      triage: { pending: false, run: vi.fn() },
    });
    try {
      await renderTree();
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();

      // Open StatusChangeControl and choose the transition that renders AssigneeField + BasisCommentField.
      const trigger = within(dialog!).getByRole('button', { name: '상태 변경' });
      await act(async () => {
        fireEvent.click(trigger);
        await settleQueries();
      });
      const targetRadio = within(dialog!).getByRole('radio', { name: '수정 요청' });
      await act(async () => {
        fireEvent.click(targetRadio);
        await settleQueries();
      });

      const assigneeGroup = within(dialog!).getByRole('radiogroup', { name: /^담당/ });
      const commentGroup = within(dialog!).getByRole('radiogroup', { name: /^근거 댓글/ });

      // While lookupPeople is pending, both IssueState fields show «…», never «이름 확인 불가» or UUID fragments.
      expect(assigneeGroup.textContent).toContain('… (현재 담당)');
      expect(assigneeGroup.textContent).not.toContain('이름 확인 불가');
      expect(assigneeGroup.textContent).not.toContain(assignee.slice(0, 8));

      expect(commentGroup.textContent).toContain('… · 근거가 되는 댓글 내용');
      expect(commentGroup.textContent).not.toContain('이름 확인 불가');
      expect(commentGroup.textContent).not.toContain(commenter.slice(0, 8));

      // Resolve late lookup: assignee gets readable name, commenter gets unusable bare UUID → «이름 확인 불가».
      await act(async () => {
        for (const resolve of pendingResolvers) {
          resolve([
            { userId: reporter, displayName: '김등록', affiliation: '' },
            { userId: assignee, displayName: '최담당', affiliation: '' },
            { userId: commenter, displayName: BARE_UUID, affiliation: '' },
          ]);
        }
        await settleQueries();
      });

      expect(assigneeGroup.textContent).toContain('최담당 (현재 담당)');
      expect(commentGroup.textContent).toContain('이름 확인 불가 · 근거가 되는 댓글 내용');
      expect(commentGroup.textContent).not.toContain(BARE_UUID);
    } finally {
      cleanup();
    }
  });
});
