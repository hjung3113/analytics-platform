// @vitest-environment jsdom
// #3807 (rq9 Q34): an attachment entry reads its `action`. A deleted file is named on none of its entries (the server
// sends `fileName: null`), and its `deleted` entry carries the deletion reason.
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { IssueActivityEntry, ValidationIssueDetail } from '../../../endpoints';
import { IssueActivity } from '../IssueActivity';
import type { IssueApi } from '../useIssuePages';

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
  ['ko', [['첨부', 'synthetic-trace-01.log'], ['첨부', '삭제된 파일'], ['첨부 삭제', '삭제된 파일 · Synthetic wrong upload']]],
  ['en', [['Attachment', 'synthetic-trace-01.log'], ['Attachment', 'Deleted file'], ['Attachment deleted', 'Deleted file · Synthetic wrong upload']]],
] as const)('names an attached file, and reads a deleted file and its deletion by action (%s)', async (lang, expected) => {
  const preferences = memoryStorage();
  preferences.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', preferences);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<I18nProvider>
        <IssueActivity api={api} issue={issue} actorId={ACTOR} roundLabels={new Map()} epoch={0} composer={null}
          filter={{ category: 'attachment', change: 0 }} setFilter={vi.fn()} />
      </I18nProvider>);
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
