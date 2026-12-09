// @vitest-environment jsdom
// #3807 (rq9 Q34): an attachment entry reads its `action`. A deleted file is named on none of its entries (the server
// sends `fileName: null`), and its `deleted` entry carries the deletion reason.
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { Cpu } from 'lucide-react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { IssueActivityEntry, ValidationIssueDetail } from '../../../endpoints';
import { manifests } from '../../../index';
import { IssueActivity } from '../IssueActivity';
import type { IssueApi } from '../issueApi';

const ISSUE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FILE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const GONE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const entry = (id: string, over: Partial<Extract<IssueActivityEntry, { kind: 'attachment' }>>): IssueActivityEntry => ({
  kind: 'attachment', id, at: '2026-01-02T00:00:00Z', actorId: ACTOR, attachmentId: FILE, fileName: null, sizeBytes: 18,
  action: 'attached', reason: null, ...over,
});
const rows: IssueActivityEntry[] = [
  entry('11111111-1111-4111-8111-111111111111', { fileName: 'synthetic-trace-01.log' }),
  entry('22222222-2222-4222-8222-222222222222', { attachmentId: GONE }),
  entry('33333333-3333-4333-8333-333333333333', { attachmentId: GONE, action: 'deleted', reason: 'Synthetic wrong upload' }),
];
// Actor names come from the platform's people lookup (3763i), so the stream renders inside a platform.
const registry = createRegistry({
  permissions: [],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});
const session = testSession(['platform:view'], { user: { id: ACTOR } });
const issue = { id: ISSUE, reporterActorId: ACTOR, createdAt: '2026-01-01T00:00:00Z' } as ValidationIssueDetail;
const api: IssueApi = {
  useRead: <T,>(_name: string, _params: Record<string, unknown>, enabled = true) =>
    ({ status: 'done', data: (enabled ? { rows } : null) as T | null, retry: vi.fn() }),
};

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each([
  ['ko', [['첨부 추가', 'synthetic-trace-01.log18 B'], ['첨부 추가', '삭제된 파일'], ['첨부 삭제', '삭제된 파일Synthetic wrong upload']]],
  ['en', [['File attached', 'synthetic-trace-01.log18 B'], ['File attached', 'Deleted file'], ['File deleted', 'Deleted fileSynthetic wrong upload']]],
] as const)('names an attached file, and reads a deleted file and its deletion by action (%s)', async (lang, expected) => {
  const preferences = memoryStorage();
  preferences.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', preferences);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
        <IssueActivity api={api} issue={issue} roundLabels={new Map()} epoch={0} composer={null}
          filter={{ category: 'attachment', change: 0 }} setFilter={vi.fn()} />
      </PlatformProvider></I18nProvider>);
    });
    // Each entry reads as its heading, then its text; the heading ends where the actor name starts.
    const items = [...container.querySelectorAll('li')].map(node => node.textContent ?? '');
    expect(items).toHaveLength(expected.length);
    expected.forEach(([title, text], index) => {
      const item = items[index]!;
      expect(item.startsWith(title) && !item.startsWith(`${title} `), `«${item}» has the heading «${title}»`).toBe(true);
      expect(item.endsWith(text), `«${item}» ends with «${text}»`).toBe(true);
    });
  } finally {
    act(() => root.unmount());
  }
});

it.each([
  ['first', 'too_large', '조회 범위가 너무 큽니다'],
  ['older', 'too_large', '조회 범위가 너무 큽니다'],
  ['older', 'forbidden', '이 Scope에 접근 권한이 없습니다'],
] as const)('uses the SDK notice for a %s activity page answered %s', async (page, outcome, title) => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const retry = vi.fn();
  const response: ApiResponse<never> = { outcome, data: null, trust: null, assessments: [], correlationId: 'issue-read' };
  const activityApi: IssueApi = {
    useRead: <T,>(_name: string, params: Record<string, unknown>, enabled = true) => {
      if (!enabled) return { status: 'loading', data: null, retry };
      if (page === 'first' || params.cursor) {
        if (outcome === 'forbidden') return { status: 'done', data: null, denied: true, response, retry };
        return { status: 'error', data: null, response, retry };
      }
      return { status: 'done', data: { rows, olderCursor: 'older' } as T, retry };
    },
  };
  try {
    await act(async () => {
      root.render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
        <IssueActivity api={activityApi} issue={issue} roundLabels={new Map()} epoch={0}
          composer={<textarea aria-label="Draft" defaultValue="typed comment" />}
          filter={{ category: 'attachment', change: 0 }} setFilter={vi.fn()} />
      </PlatformProvider></I18nProvider>);
    });
    const button = (name: string) => [...container.querySelectorAll('button')].find(el => el.textContent === name);
    if (page === 'older') {
      expect(container.textContent).toContain('synthetic-trace-01.log');
      await act(async () => button('이전 활동')!.click());
    }
    expect(container.textContent).toContain(title);
    expect(button('다시 시도')).toBeUndefined();
    expect(button('이전 활동')).toBeUndefined();
    expect(container.textContent?.includes('synthetic-trace-01.log')).toBe(page === 'older' && outcome === 'too_large');
    if (outcome !== 'forbidden') expect(container.querySelector('textarea')?.value).toBe('typed comment');
    expect(retry).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});
