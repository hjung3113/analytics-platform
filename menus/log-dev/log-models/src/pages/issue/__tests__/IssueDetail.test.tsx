// @vitest-environment jsdom
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { Cpu } from 'lucide-react';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ValidationIssueDetail } from '../../../endpoints';
import { manifests } from '../../../index';
import { IssueDetail } from '../IssueDetail';
import type { IssueApi } from '../issueApi';

const ISSUE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROUND = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACTOR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

it('renders a numbered issue with its first Round and activity without a Round host', async () => {
  const issue: ValidationIssueDetail = {
    id: ISSUE, projectId: PROJECT, firstRoundId: ROUND, title: 'Synthetic issue', body: 'Synthetic description',
    expected: 'Expected result', actual: null, repro: null, reporterActorId: ACTOR, createdAt: '2026-01-02T00:00:00Z',
    displayNo: 12, state: 'investigating', assigneeActorId: null, lastTransition: null, stateVersion: '0',
    allowedTransitions: [], occurrences: { rows: [] },
  };
  const useRead: IssueApi['useRead'] = <T,>(name: string, _params: Record<string, unknown>, enabled = true) => ({
    protection: { key: name, refreshEpoch: 0, gateClosed: false, outcome: 'answered' }, status: 'done', data: (!enabled ? null : name === 'validationIssueDetail' ? issue
      : name === 'roundDetail' ? { id: ROUND, projectId: PROJECT, seq: 3 }
      : { rows: [] }) as T | null, retry: vi.fn(),
  });
  const comments = { busy: false, state: () => undefined, composer: vi.fn(), run: vi.fn() };
  const registry = createRegistry({
    permissions: [],
    spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
    groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
    menus: manifests,
  });
  const session = testSession(['platform:view'], { user: { id: ACTOR } });
  const adapter = testAdapter({ session: () => session });
  const preferences = memoryStorage();
  preferences.setItem('platform:lang', 'en');
  vi.stubGlobal('localStorage', preferences);
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>
        <IssueDetail issueId={ISSUE} returnFocusRef={createRef()} onClose={vi.fn()}
          api={{ useRead }} actorId={ACTOR} canContribute={false} comments={comments} epoch={0} />
        <DetailHost />
      </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
      await settleQueries();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('VI-12 Synthetic issue');
    expect(dialog?.textContent).toContain('Synthetic description');
    expect(dialog?.textContent).toContain('Expected result');
    expect(dialog?.textContent).toContain('Investigating');
    expect(dialog?.textContent).toContain('R-3 · First observed');
    expect(dialog?.querySelector('a[href*="log-model-project"][href*="round="]')?.textContent).toBe('R-3');
    expect(dialog?.querySelector('[aria-label="Activity"]')?.textContent).toContain('Item registered');
    expect(dialog?.querySelector('[aria-label="Copy link"], [contenteditable="true"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('names every person in the drawer from one people lookup and falls back for a person without a name (3763i Q37)', async () => {
  const person = (n: string) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
  const [reporter, assignee, commenter, mover, linker, unnamed] = ['1', '2', '3', '4', '5', '6'].map(person);
  const NAMES: Record<string, string> = { [reporter]: 'Reporter Kim', [assignee]: 'Assignee Lee', [commenter]: 'Commenter Park', [mover]: 'Mover Choi', [linker]: 'Linker Jung' };
  const issue: ValidationIssueDetail = {
    id: ISSUE, projectId: PROJECT, firstRoundId: ROUND, title: 'Synthetic issue', body: 'Synthetic description',
    expected: null, actual: null, repro: null, reporterActorId: reporter, createdAt: '2026-01-02T00:00:00Z',
    displayNo: 12, state: 'investigating', assigneeActorId: assignee, lastTransition: null, stateVersion: '1',
    allowedTransitions: [], occurrences: { rows: [{ id: 'occurrence-1', roundId: ROUND, attemptId: null, ruleResultId: null, linkerActorId: linker, createdAt: '2026-01-02T00:00:00Z', evidence: [] }] },
  };
  const activity = [
    { kind: 'comment', id: 'comment-1', at: '2026-01-02T00:01:00Z', actorId: commenter, body: 'Synthetic comment', bodyRichContent: null, correctsCommentId: null, references: [] },
    { kind: 'transition', id: 'transition-1', at: '2026-01-02T00:02:00Z', actorId: mover, from: 'reported', to: 'investigating', reason: null, assigneeActorId: assignee, basisCommentId: null, occurrenceId: null, duplicateOfIssueId: null },
    { kind: 'comment', id: 'comment-2', at: '2026-01-02T00:03:00Z', actorId: unnamed, body: 'Unnamed comment', bodyRichContent: null, correctsCommentId: null, references: [] },
  ];
  const useRead: IssueApi['useRead'] = <T,>(name: string, _params: Record<string, unknown>, enabled = true) => ({
    protection: { key: name, refreshEpoch: 0, gateClosed: false, outcome: 'answered' }, status: 'done', data: (!enabled ? null : name === 'validationIssueDetail' ? issue
      : name === 'roundDetail' ? { id: ROUND, projectId: PROJECT, seq: 3 }
      : name === 'validationIssueActivity' ? { rows: activity }
      : { rows: [] }) as T | null, retry: vi.fn(),
  });
  const asked: { ids: readonly string[]; signal: AbortSignal | undefined }[] = [];
  const lookupPeople = vi.fn(async (ids: readonly string[], signal?: AbortSignal) => {
    asked.push({ ids, signal });
    return ids.flatMap(id => NAMES[id] ? [{ userId: id, displayName: NAMES[id], affiliation: '' }] : []);
  });
  const comments = { busy: false, state: () => undefined, composer: vi.fn(), run: vi.fn() };
  const registry = createRegistry({
    permissions: [],
    spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
    groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
    menus: manifests,
  });
  const session = testSession(['platform:view'], { user: { id: ACTOR } });
  const adapter = testAdapter({ session: () => session, lookupPeople });
  const preferences = memoryStorage();
  preferences.setItem('platform:lang', 'en');
  vi.stubGlobal('localStorage', preferences);
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>
        <IssueDetail issueId={ISSUE} returnFocusRef={createRef()} onClose={vi.fn()}
          api={{ useRead }} actorId={ACTOR} canContribute={false} comments={comments} epoch={0} />
        <DetailHost />
      </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
      await settleQueries();
    });
    const dialog = document.querySelector('[role="dialog"]');
    const row = (label: string) => [...(dialog?.querySelectorAll('dt') ?? [])].find(dt => dt.textContent === label)?.nextElementSibling?.textContent;
    expect(row('Reporter')).toBe('Reporter Kim');
    expect(row('Assignee')).toBe('Assignee Lee');
    const stream = dialog?.querySelector('[aria-label="Activity"]')?.textContent ?? '';
    for (const name of ['Reporter Kim', 'Commenter Park', 'Mover Choi', 'Name unavailable']) expect(stream).toContain(name);
    expect(stream).not.toContain(unnamed.slice(0, 8));
    expect(dialog?.textContent).toContain('Linker Jung');
    // One lookup for the whole drawer: every person's id in one request, none per row.
    const live = asked.filter(call => !call.signal?.aborted);
    expect(live).toHaveLength(1);
    expect(live[0]?.ids).toEqual([reporter, assignee, commenter, mover, linker, unnamed].sort());
    expect(lookupPeople).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
