// @vitest-environment jsdom
// #3763: text a person wrote reads through the SDK's one user-text rule (`user-text`, @ap/ui): line breaks kept, Korean broken
// between words, a long unbroken token wrapped inside the box. jsdom has no layout, so this pins the class (as UI-01 does).
import { groupId, spaceId } from '@ap/contracts';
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
const BODY = '합성 댓글의 첫 줄입니다\n둘째 줄 s3://synthetic/very/long/path/segment_without_breaks_sample-01.log:184';
const rows: IssueActivityEntry[] = [{
  kind: 'comment', id: '11111111-1111-4111-8111-111111111111', at: '2026-01-02T00:00:00Z', actorId: ACTOR,
  body: BODY, bodyRichContent: null, correctsCommentId: null, references: [],
}];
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

it('reads a plain comment body through the SDK user-text rule', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
        <IssueActivity api={api} issue={issue} roundLabels={new Map()} epoch={0} composer={null}
          filter={{ category: 'comment', change: 0 }} setFilter={vi.fn()} />
      </PlatformProvider></I18nProvider>);
    });
    const body = [...container.querySelectorAll('p')].find(node => node.textContent === BODY);
    expect(body).toBeDefined();
    expect(body?.classList.contains('user-text')).toBe(true);
  } finally {
    act(() => root.unmount());
  }
});
