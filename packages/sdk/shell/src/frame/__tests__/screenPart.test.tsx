import { useState, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId, type HierarchySource } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, type PlatformMenuEntry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { screenPart } from '../screenPart';

// #1876: a stale lazy shell chunk after a deploy (board host, sidebar hierarchy nav) rejects its import; the region shows a retry, not an empty root.
const { chunkError } = vi.hoisted(() => ({ chunkError: () => new TypeError('Failed to fetch dynamically imported module: /assets/fixture-chunk.js') }));
vi.mock('../SidebarHierarchyNav', () => { throw chunkError(); });
vi.mock('../../board/BoardHost', () => { throw chunkError(); });

const source: HierarchySource = { listChildren: async () => ({ nodes: [], nextCursor: null }), resolveAncestors: async () => [] } as unknown as HierarchySource;
function Source({ children }: { children: (source: HierarchySource) => ReactNode }) { return children(source); }
const menu = (id: string, over: Partial<PlatformMenuEntry> = {}): PlatformMenuEntry => ({ id, group: groupId('fixture-space'), path: `/${id}`, primary: false, label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'catalog', features: { export: false, savedView: false, annotate: false, compare: true, board: true } as PlatformMenuEntry['features'], pageKeys: [], component: (() => <p>screen content</p>) as unknown as PlatformMenuEntry['component'], ...over });
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'fixture-home' })],
  groups: [{ id: groupId('fixture-space'), space: spaceId('mars'), label: { ko: '공간', en: 'Space' }, icon: House }],
  menus: [menu('fixture-home', { primary: true, navTree: { label: { ko: '동적 항목', en: 'Dynamic items' }, Source } }), menu('fixture-other')],
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  localStorage.setItem('platform:sidebar-collapsed:v1:u1:', 'false');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

// The shell's own mount, as this file's `AppShell.chunkFailure` tests build it; the part under test sits beside the outlet.
const mountPart = (part: ReactNode) => {
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })}><AppShell><RouteOutlet /><div data-part>{part}</div></AppShell></PlatformProvider></I18nProvider>);
};

describe('screenPart (#4380)', () => {
  it('eager: starts the download when the part is defined, and a failed early download raises nothing', async () => {
    const load = vi.fn().mockRejectedValueOnce(chunkError()).mockResolvedValue({ default: () => <p>part</p> });
    const unhandled = vi.fn();
    window.addEventListener('unhandledrejection', unhandled);
    const Part = screenPart(load, { eager: true });
    expect(load).toHaveBeenCalledTimes(1);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(unhandled).not.toHaveBeenCalled();
    mountPart(<Part />);
    // The mount that needs the chunk downloads it again and draws the part.
    expect(await screen.findByText('part')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    window.removeEventListener('unhandledrejection', unhandled);
  });

  it('not eager: downloads when the part is first drawn, and keeps what the part holds through re-renders', async () => {
    const load = vi.fn(async () => ({ default: Counter }));
    const Part = screenPart<{ label: string }>(load);
    expect(load).not.toHaveBeenCalled();
    mountPart(<Part label="one" />);
    fireEvent.click(await screen.findByRole('button', { name: 'count' }));
    expect(await screen.findByText('1')).toBeInTheDocument();
    // The whole shell re-rendered for the route change below; the count set before it is still there, so the part was not replaced.
    fireEvent.click(screen.getAllByRole('link', { name: 'fixture-other' })[0]);
    expect(await screen.findByText('screen content')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shows the shell's retry line in the part's place after a failed download, and the screen stays", async () => {
    const Part = screenPart(vi.fn().mockRejectedValue(chunkError()));
    mountPart(<Part />);
    // This file's own mocks fail the sidebar hierarchy and board chunks too, so look inside the part's box.
    await waitFor(() => expect(document.querySelector('[data-part] [data-shell-boundary]')).not.toBeNull());
        const retry = document.querySelector('[data-part] [data-shell-boundary] button');
    expect(retry?.textContent).toBe('다시 시도');
    expect((await screen.findAllByText('screen content')).length).toBeGreaterThan(0);
  });
});

function Counter({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return <p>{label}<button onClick={() => setCount(count + 1)}>count</button><span>{count}</span></p>;
}
