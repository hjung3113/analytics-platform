// @vitest-environment jsdom
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { IssueActivityEntry, ValidationIssueDetail } from '../../../endpoints';
import { IssueActivity } from '../IssueActivity';
import type { IssueApi } from '../useIssuePages';

const ISSUE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const AT = '2026-01-02T00:00:00Z';
const issue = { id: ISSUE, reporterActorId: ACTOR, createdAt: AT } as ValidationIssueDetail;
const attachment = (fileName: string, action: 'attached' | 'deleted'): IssueActivityEntry =>
  ({ kind: 'attachment', id: `${action}-1`, at: AT, actorId: ACTOR, attachmentId: 'file-1', fileName, sizeBytes: 10, action });

/** Renders the attachment category with the given entries and returns each entry's title and content text. */
async function renderAttachments(rows: IssueActivityEntry[]) {
  const useRead: IssueApi['useRead'] = <T,>() => ({ status: 'done', data: { rows } as T, retry: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<I18nProvider><IssueActivity api={{ useRead }} issue={issue} actorId={ACTOR} roundLabels={new Map()} epoch={0}
        composer={null} filter={{ category: 'attachment', change: 0 }} setFilter={vi.fn()} /></I18nProvider>);
    });
    return [...container.querySelectorAll('ol[role="list"] > li')].map(li => ({
      title: li.querySelector('.t-card-title')?.textContent ?? '', text: li.textContent ?? '',
    }));
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
}

it.each([
  ['attached', '첨부', 'synthetic-added.log'],
  ['deleted', '첨부 삭제', 'synthetic-removed.log'],
] as const)('labels an %s attachment entry «%s» with its file name', async (action, title, fileName) => {
  const entries = await renderAttachments([attachment(fileName, action)]);
  expect(entries).toHaveLength(1);
  expect(entries[0]?.title).toBe(title);
  expect(entries[0]?.text).toContain(fileName);
});
