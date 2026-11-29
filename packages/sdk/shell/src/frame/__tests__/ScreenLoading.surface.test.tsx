import { lazy } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, type ShareSnapshotStore } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';

// The skeleton's colour is `surface-blocked`, which equals the page canvas (#3297): a whole-screen loading placeholder must put the
// skeleton on a surface of another colour, or the screen looks blank while it loads. The light tokens are the shipped values.
// Tests run with the package as cwd; the repo root anchors the read so the turbo cross-read check sees it.
const REPO_ROOT = resolve(process.cwd(), '../../..');
const tokens = readFileSync(resolve(REPO_ROOT, 'packages/sdk/ui/src/styles/tokens.css'), 'utf8');
const rootBlock = tokens.slice(tokens.indexOf(':root'), tokens.indexOf('}', tokens.indexOf(':root')));
/** A token's RGB channels as numbers, following `var(--x)` references, so formatting differences never decide the comparison. */
function tokenRgb(name: string): [number, number, number] {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(rootBlock);
  if (!match) throw new Error(`token ${name} not found`);
  const value = match[1].replace(/\/\*.*?\*\//g, '').trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) return tokenRgb(ref[1]);
  const channels = value.split(/\s+/).map(Number);
  if (channels.length !== 3 || channels.some(Number.isNaN)) throw new Error(`token ${name} is not an RGB triple: ${value}`);
  return channels as [number, number, number];
}

/** The colour behind the skeleton: the nearest ancestor that paints a `bg-surface-*` background, else the body's canvas. */
function surfaceBehind(skeleton: Element): [number, number, number] {
  for (let node = skeleton.parentElement; node; node = node.parentElement) {
    const surface = /(?:^|\s)bg-surface-([\w-]+)/.exec(node.className)?.[1];
    if (surface) return tokenRgb(`--surface-${surface}`);
  }
  return tokenRgb('--surface-canvas');
}

function expectVisibleSkeleton(status: HTMLElement) {
  const bars = status.querySelectorAll('.bg-surface-blocked');
  expect(bars.length).toBeGreaterThan(0);
  bars.forEach(bar => expect(surfaceBehind(bar)).not.toEqual(tokenRgb('--surface-blocked')));
}

const group = groupId('overview');
const reportGroup = groupId('analytics');
const space = testSpace({ homeMenuId: 'report' });
const never = lazy(() => new Promise<never>(() => {}));
const registry = createRegistry({
  spaces: [space],
  groups: [
    { id: group, label: { ko: '개요', en: 'Overview' }, icon: House, space: null },
    { id: reportGroup, label: { ko: '분석', en: 'Analytics' }, icon: House, space: space.id },
  ],
  platformHomeMenuId: 'home',
  menus: [
    testMenu({ component: never }),
    testMenu({ id: 'report', group: reportGroup, path: '/report', label: { ko: '보고서', en: 'Report' }, component: never }),
  ],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const pendingStore: ShareSnapshotStore = {
  open: () => new Promise(() => {}), issue: async () => ({ ok: false, reason: 'unavailable' }), revoke: async () => ({ ok: false, reason: 'unavailable' }),
};

function mount(path: string, children = <RouteOutlet />) {
  window.history.replaceState(null, '', path);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} shareSnapshots={pendingStore}>
    <AppShell>{children}</AppShell>
  </PlatformProvider></I18nProvider>);
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  localStorage.setItem('platform:lang', 'ko');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('whole-screen loading placeholder surface (#3297)', () => {
  it('draws the share-link loading skeleton on a surface distinct from it', () => {
    mount('/share/0123456789AbCdEf');
    expectVisibleSkeleton(within(screen.getByRole('main')).getByRole('status'));
  });

  it('draws the lazy-screen loading skeleton on a surface distinct from it', () => {
    mount('/');
    expectVisibleSkeleton(within(screen.getByRole('main')).getAllByRole('status').find(el => el.getAttribute('aria-busy') === 'true')!);
  });

  it('draws the shell page fallback skeleton on a surface distinct from it', () => {
    const Suspends = never;
    mount('/', <Suspends />);
    expectVisibleSkeleton(within(screen.getByRole('main')).getAllByRole('status').find(el => el.getAttribute('aria-busy') === 'true')!);
  });
});
