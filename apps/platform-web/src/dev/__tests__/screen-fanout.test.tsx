import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getRole, setRole } from '@ap/mock-server';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';

const probe = await vi.hoisted(async () => {
  const { installCommitFanout } = await import('./commit-fanout');
  return installCommitFanout();
});

// Keep the real mock assembly and all its slots, with the host's existing teardown.
let retire: (() => void) | undefined;
let holdAuditPage: { page: number; started: () => void; releaseWait: Promise<void>; settled: (info: { page: number; aborted: boolean; outcome: string; itemCount: number; firstRowId: string | null }) => void } | undefined;
vi.mock('#platform-assembly', async importOriginal => {
  const assembly = await importOriginal<typeof import('../mock-assembly')>();
  return {
    ...assembly,
    createAssembly: Object.assign((args: Parameters<typeof assembly.createAssembly>[0]) => {
      retire = args.retireApp;
      const wrap = (outcome: Awaited<ReturnType<typeof assembly.createAssembly>>) => {
        if (!('adapter' in outcome)) return outcome;
        const origAudit = outcome.adapter.auditTrail.bind(outcome.adapter);
        return {
          ...outcome,
          adapter: {
            ...outcome.adapter,
            auditTrail: async (query: Parameters<typeof origAudit>[0], signal?: Parameters<typeof origAudit>[1]) => {
              const held = holdAuditPage;
              if (!held || query.page !== held.page) return origAudit(query, signal);
              holdAuditPage = undefined;
              held.started();
              let info = { page: query.page ?? 0, aborted: signal?.aborted ?? false, outcome: 'thrown', itemCount: 0, firstRowId: null as string | null };
              try {
                const response = await origAudit(query, signal);
                await held.releaseWait;
                info = {
                  page: query.page ?? 0,
                  aborted: signal?.aborted ?? false,
                  outcome: response.outcome,
                  itemCount: response.data?.items.length ?? 0,
                  firstRowId: response.data?.items[0]?.id ?? null,
                };
                return response;
              } finally {
                held.settled(info);
              }
            },
          },
        };
      };
      const built = assembly.createAssembly(args);
      return built instanceof Promise ? built.then(wrap) : wrap(built);
    }, assembly.createAssembly),
  };
});

const originalRole = getRole();
let restoreGeometry: (() => void) | undefined;
afterEach(() => {
  holdAuditPage = undefined;
  act(() => retire?.());
  restoreGeometry?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setRole(originalRole);
  localStorage.clear();
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

it('keeps the rail settled over real screen actions and the sidebar settled during draft edits', async () => {
  expect(probe).toBeDefined();
  setRole('admin');
  localStorage.setItem('platform:lang', 'ko');
  restoreGeometry = stubCompactTableGeometry(1440);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('innerWidth', 1440);
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  const query = '?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO';
  window.history.replaceState(null, '', '/mars/equipment-master' + query);
  await act(async () => { await import('../../main'); });

  async function enter(address: string) {
    await act(async () => {
      window.history.replaceState(null, '', address);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  }
  const mainElement = await screen.findByRole('main');
  Object.defineProperty(mainElement, 'scrollTo', { value: vi.fn() });
  const main = () => within(mainElement);
  const observations: Record<string, { updates: string[]; mounts: string[] }> = {};
  async function measure(id: string, button: HTMLElement, done: () => Promise<unknown>, { waitSettled = true } = {}) {
    await waitFor(() => expect(probe.settled()).toBe(true), { timeout: 5000 });
    probe.arm();
    fireEvent.click(button);
    await done();
    if (waitSettled) await waitFor(() => expect(probe.settled()).toBe(true), { timeout: 5000 });
    const commits = probe.read();
    expect(commits.some(commit => commit.updates > 0), id).toBe(true);
    console.info(id, JSON.stringify(commits));
    observations[id] = {
      updates: [...new Set(commits.flatMap(commit => Object.keys(commit.subtreeUpdates)))].sort(),
      mounts: [...new Set(commits.flatMap(commit => Object.keys(commit.subtreeMounts)))].sort(),
    };
  }

  await measure('manage.drawer.open', await main().findByRole('button', { name: 'PHOTO0103 보기' }),
    () => screen.findByRole('button', { name: '상세 닫기' }));
  await enter('/operations/admin-audit?v=1');
  const auditAddress = window.location.href;
  const nextPage = await main().findByRole('button', { name: '다음' });
  const page1Grid = main().getByRole('grid').textContent ?? '';
  let markStarted!: () => void;
  let releaseAudit!: () => void;
  let markSettled!: (info: { page: number; aborted: boolean; outcome: string; itemCount: number; firstRowId: string | null }) => void;
  const auditStarted = new Promise<void>(r => { markStarted = r; });
  const auditRelease = new Promise<void>(r => { releaseAudit = r; });
  const auditSettled = new Promise<{ page: number; aborted: boolean; outcome: string; itemCount: number; firstRowId: string | null }>(r => { markSettled = r; });
  holdAuditPage = { page: 2, started: markStarted, releaseWait: auditRelease, settled: markSettled };
  await measure('table.page.next', nextPage, async () => {
    await waitFor(() => expect(window.location.href).not.toBe(auditAddress));
    await auditStarted;
    let firstRowId: string | null = null;
    await act(async () => {
      releaseAudit();
      const observed = await auditSettled;
      expect(observed.page).toBe(2);
      expect(observed.aborted).toBe(false);
      expect(observed.outcome).toBe('ok');
      expect(observed.itemCount).toBeGreaterThan(0);
      expect(observed.firstRowId).toBeTruthy();
      firstRowId = observed.firstRowId;
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      const grid = main().getByRole('grid');
      expect(grid.textContent ?? '').not.toBe(page1Grid);
      expect(grid.querySelector(`[data-row-id="${firstRowId}"]`)).not.toBeNull();
    });
  }, { waitSettled: false });
  await enter('/mars/cycle-time' + query);
  await main().findByRole('heading', { level: 1, name: '사이클타임 상세' });
  const expand = screen.queryByRole('button', { name: '조회 조건 펼치기' });
  if (expand) fireEvent.click(expand);
  const edit = screen.queryByRole('button', { name: '집계 시간' });
  if (edit) fireEvent.click(edit);
  const editor = edit ? await screen.findByRole('dialog', { name: '페이지 조건' }) : await main().findByTestId('page-filter-bar');
  const week = Array.from(editor.querySelectorAll('button')).find(button => button.textContent === '주');
  if (!week) throw new Error('Cycle Time did not render the weekly condition');
  await measure('analysis.condition.granularity', week, () => waitFor(() => expect(week.getAttribute('aria-pressed')).toBe('true')));
  for (const [id, subtrees] of Object.entries(observations)) {
    expect(subtrees.updates.filter(name => name.startsWith('AppRail')), `${id} updates`).toEqual([]);
    expect(subtrees.mounts.filter(name => name.startsWith('AppRail')), `${id} mounts`).toEqual([]);
  }
  expect(observations['analysis.condition.granularity']?.updates.filter(name => name.startsWith('AppSidebar'))).toEqual([]);
  expect(observations['analysis.condition.granularity']?.mounts.filter(name => name.startsWith('AppSidebar'))).toEqual([]);
}, 30_000);
