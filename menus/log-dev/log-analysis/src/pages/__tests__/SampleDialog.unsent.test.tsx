// @vitest-environment jsdom
// The 조사 만들기 dialog keeps typed text until it is sent or thrown away on purpose (#4801).
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ScrollText } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ActionResponse, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { KernelFormSurfaceHost } from '@ap/components';
import { manifests } from '../../index';
import { SampleDialog } from '../ExplorerPanels';

const CREATED = '14730000-0000-4000-8000-000000000009';
const AT = '2026-11-18T00:00:00Z';
const source = (id: string, owner: string) => ({
  id, title: `Source ${owner}`, origin: 'standalone', roundId: null, status: 'open', version: '1', evidenceCount: 0, createdAt: AT, updatedAt: AT,
  filters: {}, evidence: [], sampleSet: { sourceOwner: owner, files: [{ fileRef: `${owner}.log`, order: 1, sha256: 'a'.repeat(64) }] },
});
const sources = [source('recent-a', 'a'), source('recent-b', 'b')];
const investigate = menuPermission('explorer:investigate');
const registry = createRegistry({
  permissions: [investigate, menuPermission('explorer:handoff')], menus: manifests,
  spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }],
  groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }],
});
const answered = (outcome: 'ok' | 'invalid') => ({ outcome, data: outcome === 'ok' ? { id: CREATED } : null, version: null, fieldErrors: [], replayed: false, correlationId: 'fixture' }) as ActionResponse<never>;

let outcome: 'ok' | 'invalid';
beforeEach(() => {
  outcome = 'ok';
  const storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  storage.setItem('platform:lang', 'ko');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Page() {
  const [open, setOpen] = useState(true);
  const { navigate, linkTo } = usePlatform();
  const leave = useLeaveRequest();
  return <>
    <button type="button" onClick={() => navigate(linkTo('log-explorer', { page: { tab: 'sequence' } }))}>다른 화면</button>
    <button type="button" onClick={() => setOpen(true)}>다시 열기</button>
    {leave && <p>이동 확인</p>}
    <SampleDialog open={open} onOpenChange={setOpen} />
  </>;
}
async function mount() {
  const session = testSession(['platform:view', investigate, menuPermission('explorer:handoff')]);
  const adapter = testAdapter({
    session: () => session, menuAction: async () => answered(outcome),
    menuQuery: async request => ({
      outcome: 'ok', assessments: [], trust: null, correlationId: request.endpoint,
      data: request.endpoint === 'logExplorer.investigations' ? { rows: sources, total: 2 }
        : sources.find(row => row.id === (request.params as { investigationId?: string }).investigationId) ?? null,
    }) as ApiResponse<never>,
  });
  window.history.replaceState(null, '', '/log/explorer');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><KernelFormSurfaceHost><Page /></KernelFormSurfaceHost></PlatformProvider></I18nProvider>);
  await screen.findByRole('button', { name: 'Source a' });
}

const dialog = () => screen.queryByRole('dialog', { name: '조사 만들기' });
const field = (label: string | RegExp) => within(dialog()!).getByLabelText(label) as HTMLInputElement;
const type = (label: string | RegExp, value: string) => fireEvent.change(field(label), { target: { value } });
const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
const answer = (name: '버리기' | '계속 작성') => fireEvent.click(within(asking()!).getByRole('button', { name }));
const pick = async (owner: 'a' | 'b') => { fireEvent.click(screen.getByRole('button', { name: `Source ${owner}` })); await waitFor(() => expect(field('Source 소유자').value).toBe(owner)); };
const leaves = async () => { fireEvent.click(screen.getByText('다른 화면')); return waitFor(() => { expect(screen.queryByText('이동 확인') !== null || window.location.search.includes('tab')).toBe(true); return screen.queryByText('이동 확인') !== null; }); };
const closes = {
  취소: () => fireEvent.click(within(dialog()!).getByRole('button', { name: '취소' })),
  닫기: () => fireEvent.click(within(dialog()!).getByRole('button', { name: '닫기' })),
  Esc: () => fireEvent.keyDown(dialog()!, { key: 'Escape' }),
};
const texts: [string, string | RegExp, string][] = [['조사 이름', '조사 이름', '작성 중'], ['Source 소유자', 'Source 소유자', 'team'], ['파일 목록', /파일 참조/, 'x.log']];

describe('a new investigation', () => {
  it.each(texts)('typed %s: every close asks and «버리기» closes', async (_name, label, value) => {
    await mount();
    type(label, value);
    for (const close of Object.values(closes)) {
      close();
      expect(asking()).toBeTruthy();
      answer('계속 작성');
      expect(field(label).value).toBe(value);
    }
    closes.취소();
    answer('버리기');
    await waitFor(() => expect(dialog()).toBeNull());
    fireEvent.click(screen.getByText('다시 열기'));
    await waitFor(() => expect(field(label).value).toBe(''));
  });

  it.each(texts)('typed %s: another screen asks', async (_name, label, value) => {
    await mount();
    type(label, value);
    expect(await leaves()).toBe(true);
  });

  it.each(Object.entries(closes))('nothing typed: %s closes without a question', async (_name, close) => {
    await mount();
    close();
    expect(asking()).toBeNull();
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it('nothing typed: another screen opens without a question', async () => {
    await mount();
    expect(await leaves()).toBe(false);
  });

  it('text copied from a saved Source is not typed text', async () => {
    await mount();
    await pick('a');
    closes.취소();
    expect(asking()).toBeNull();
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it('another saved Source asks before it replaces a typed owner or file list, and keeps the title', async () => {
    await mount();
    // Create a prior Platform history entry so Back moves to a different address.
    expect(await leaves()).toBe(false);
    type('조사 이름', '작성 중');
    await pick('a');
    type('Source 소유자', 'a, 직접 고침');
    fireEvent.click(screen.getByRole('button', { name: 'Source b' }));
    expect(asking()).toBeTruthy();
    answer('계속 작성');
    expect(field('Source 소유자').value).toBe('a, 직접 고침');
    fireEvent.click(screen.getByRole('button', { name: 'Source b' }));
    answer('버리기');
    await waitFor(() => expect(field('Source 소유자').value).toBe('b'));
    expect(field(/파일 참조/).value).toBe(`b.log\t${'a'.repeat(64)}`);
    expect(field('조사 이름').value).toBe('작성 중');

    // Remaining investigation name is still guarded for reload, Back and another screen (C13).
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    window.history.back();
    await waitFor(() => expect(screen.queryByText('이동 확인')).not.toBeNull());
    expect(await leaves()).toBe(true);
  });

  it('the title kept through a discarded Source still asks before another screen', async () => {
    await mount();
    type('조사 이름', '작성 중');
    type('Source 소유자', '직접 씀');
    fireEvent.click(screen.getByRole('button', { name: 'Source b' }));
    answer('버리기');
    await waitFor(() => expect(field('Source 소유자').value).toBe('b'));
    expect(field('조사 이름').value).toBe('작성 중');
    expect(await leaves()).toBe(true);
  });

  it('another saved Source asks nothing over copied values', async () => {
    await mount();
    type('조사 이름', '작성 중');
    await pick('a');
    await pick('b');
    expect(asking()).toBeNull();
  });

  it('a successful send opens the new investigation without a question', async () => {
    await mount();
    await pick('a');
    type('조사 이름', '작성 중');
    fireEvent.click(within(dialog()!).getByRole('button', { name: '조사 만들기' }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(asking()).toBeNull();
    expect(screen.queryByText('이동 확인')).toBeNull();
    await waitFor(() => expect(window.location.pathname).toContain(CREATED));
  });

  it('a refused send keeps the text and still asks', async () => {
    outcome = 'invalid';
    await mount();
    await pick('a');
    type('조사 이름', '작성 중');
    fireEvent.click(within(dialog()!).getByRole('button', { name: '조사 만들기' }));
    await within(dialog()!).findByRole('alert');
    expect(field('조사 이름').value).toBe('작성 중');
    closes.취소();
    expect(asking()).toBeTruthy();
  });
});
