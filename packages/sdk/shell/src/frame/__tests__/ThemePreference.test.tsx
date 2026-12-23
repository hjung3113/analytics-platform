import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type JsonValue, type PlatformAdapter, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePreferenceController } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { subscribeThemeChange } from '@ap/ui/theme';
import { ThemePreferenceHost } from '../ThemePreference';

const registry = createRegistry({
  spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const root = document.documentElement;
const COPY = 'platform:theme-last';
const accent = { base: '#2f6f8f', hover: '#255a75', soft: '#e6f0f4', row: '#dcebf1' };
const own = { version: 1, name: 'Sample', from: 'blue', accent, chart: { set: 'sample' } };
const userSession = (id: string) => testSession(['platform:view'], { user: { id, name: id } });

/** Every account of one server; `refuse` makes it an older server that does not know the key, `hold` keeps the reads waiting. */
function server(accounts: Record<string, Record<string, JsonValue>>, options: { importedAt?: string | null; refuse?: boolean } = {}) {
  let session: Session = userSession('u1');
  const listeners = new Set<() => void>();
  const imports: Readonly<Record<string, JsonValue>>[] = [];
  const patches: unknown[] = [];
  const control = { gate: null as Promise<void> | null, save: null as Promise<void> | null, refuse: options.refuse ?? false };
  let importedAt = options.importedAt === undefined ? '2026-11-01T00:00:00Z' : options.importedAt;
  const answer = (id: string) => ({ outcome: 'ok' as const, data: { values: { ...accounts[id] }, importedAt }, assessments: [], trust: null, correlationId: 'c' });
  const adapter: PlatformAdapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    readPreferences: async () => { const id = session.user.id; await control.gate; return answer(id); },
    importPreferences: async ({ values }) => { imports.push(values); accounts[session.user.id] = { ...values, ...accounts[session.user.id] }; importedAt = '2026-11-01T00:00:00Z'; return answer(session.user.id); },
    patchPreferences: async patch => {
      patches.push(patch);
      await control.save;
      if (control.refuse && patch.set && 'theme' in patch.set) return { ...answer(session.user.id), outcome: 'error' as const, data: null };
      accounts[session.user.id] = { ...accounts[session.user.id], ...patch.set };
      return answer(session.user.id);
    },
  });
  return { adapter, accounts, imports, patches, control, enter: (id: string) => { session = userSession(id); for (const listener of [...listeners]) listener(); } };
}

let preferences: ReturnType<typeof usePreferenceController>;
function Probe() { preferences = usePreferenceController(); return null; }
const tree = (adapter: PlatformAdapter, account = true) => (
  <I18nProvider><PlatformProvider registry={registry} adapter={adapter} serverPreferences={account}><ThemePreferenceHost /><Probe /></PlatformProvider></I18nProvider>
);
const ready = () => waitFor(() => expect(preferences?.state().status).toBe('ready'));
const clean = () => { for (const { name } of [...root.attributes]) root.removeAttribute(name); };

beforeEach(() => { clean(); vi.stubGlobal('localStorage', memoryStorage()); window.history.replaceState(null, '', '/'); });
afterEach(() => { cleanup(); clean(); vi.unstubAllGlobals(); });

describe('the theme of the person in this session (#4639)', () => {
  it('touches neither the root nor browser storage when nothing is stored', async () => {
    const f = server({ u1: {} });
    render(tree(f.adapter));
    await ready();
    expect([...root.attributes].map(({ name }) => name).filter(name => name !== 'lang')).toEqual([]);
    expect(localStorage.getItem(COPY)).toBeNull();
    expect(localStorage.getItem('platform:theme')).toBeNull();
    expect(f.patches).toEqual([]);
  });

  it('leaves a data-theme the app set itself when nobody chose a theme', async () => {
    root.dataset.theme = 'violet';
    const { unmount } = render(tree(server({ u1: {} }).adapter));
    await ready();
    unmount();
    expect(root.dataset.theme).toBe('violet');
  });

  it('shows the account value over the remembered one, and remembers what it shows', async () => {
    localStorage.setItem(COPY, JSON.stringify({ user: 'u1', theme: 'violet' }));
    const f = server({ u1: { theme: 'green' } });
    let answer!: () => void;
    f.control.gate = new Promise(resolve => { answer = resolve; });
    render(tree(f.adapter));
    expect(root.dataset.theme).toBe('violet');
    answer();
    await waitFor(() => expect(root.dataset.theme).toBe('green'));
    expect(JSON.parse(localStorage.getItem(COPY) ?? '')).toEqual({ user: 'u1', theme: 'green' });
  });

  it.each([['a later name', 'dark-violet'], ['a higher version', { ...own, version: 2 }], ['a broken value', { version: 1, from: 'violet', accent: { base: 7 } }]])('shows blue for %s and leaves it stored', async (_, theme) => {
    localStorage.setItem('platform:theme', '"violet"');
    const f = server({ u1: { theme: theme as JsonValue } });
    render(tree(f.adapter));
    await ready();
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(f.patches).toEqual([]);
    expect(f.accounts.u1).toEqual({ theme });
  });

  it('saves an own theme whole and redraws once, not again for the server\'s answer', async () => {
    const f = server({ u1: { theme: 'blue' } });
    render(tree(f.adapter));
    await ready();
    const change = vi.fn();
    const stop = subscribeThemeChange(change);
    act(() => preferences?.set('theme', own, { revertOnFailure: true }));
    await waitFor(() => expect(f.accounts.u1).toEqual({ theme: own }));
    await act(async () => {});
    stop();
    expect(root.dataset.theme).toBe('blue');
    expect(root.style.getPropertyValue('--color-neon-lime')).toBe('47 111 143');
    expect(change).toHaveBeenCalledTimes(1);
  });

  it('returns to the previous theme when the save fails, on the root and in the remembered copy', async () => {
    const f = server({ u1: { theme: 'green' } }, { refuse: true });
    render(tree(f.adapter));
    await waitFor(() => expect(root.dataset.theme).toBe('green'));
    act(() => preferences?.set('theme', 'violet', { revertOnFailure: true }));
    expect(root.dataset.theme).toBe('violet');
    await waitFor(() => expect(root.dataset.theme).toBe('green'));
    expect(JSON.parse(localStorage.getItem(COPY) ?? '')).toEqual({ user: 'u1', theme: 'green' });
    act(() => preferences?.set('lang', 'en'));
    await waitFor(() => expect(f.accounts.u1).toEqual({ theme: 'green', lang: 'en' }));
  });

  it('keeps the remembered theme when the account cannot be read', async () => {
    localStorage.setItem(COPY, JSON.stringify({ user: 'u1', theme: 'violet' }));
    const f = server({});
    f.control.gate = Promise.reject(new Error('down'));
    render(tree(f.adapter));
    await waitFor(() => expect(preferences?.state().status).toBe('failed'));
    expect(root.dataset.theme).toBe('violet');
    expect(JSON.parse(localStorage.getItem(COPY) ?? '').theme).toBe('violet');
  });

  it('works under StrictMode', async () => {
    render(<StrictMode>{tree(server({ u1: { theme: 'violet' } }).adapter)}</StrictMode>);
    await waitFor(() => expect(root.dataset.theme).toBe('violet'));
  });
});

describe('a first-paint copy holds only what the server confirmed (#4639)', () => {
  const copy = () => JSON.parse(localStorage.getItem(COPY) ?? 'null')?.theme;

  it('shows a choice at once and remembers it when it is saved', async () => {
    const f = server({ u1: { theme: 'blue' } });
    render(tree(f.adapter));
    await ready();
    let answer!: () => void;
    f.control.save = new Promise(resolve => { answer = resolve; });
    act(() => preferences?.set('theme', 'green', { revertOnFailure: true }));
    expect(root.dataset.theme).toBe('green');
    expect(copy()).toBe('blue');
    answer();
    await waitFor(() => expect(copy()).toBe('green'));
  });

  it('loses a refused choice even when its owner is gone and the next one cannot read the account', async () => {
    const f = server({ u1: { theme: 'violet' } }, { refuse: true });
    const first = render(tree(f.adapter));
    await waitFor(() => expect(root.dataset.theme).toBe('violet'));
    let answer!: () => void;
    f.control.save = new Promise(resolve => { answer = resolve; });
    act(() => preferences?.set('theme', 'green', { revertOnFailure: true }));
    first.unmount();
    f.control.gate = Promise.reject(new Error('down'));
    render(tree(f.adapter));
    answer();
    await waitFor(() => expect(preferences?.state().status).toBe('failed'));
    expect(root.dataset.theme).toBe('violet');
    expect(copy()).toBe('violet');
  });

  it('keeps the browser\'s own choice in the copy while the first account choice is saved', async () => {
    localStorage.setItem('platform:theme', '"violet"');
    const f = server({ u1: {} }, { refuse: true });
    render(tree(f.adapter));
    await waitFor(() => expect(copy()).toBe('violet'));
    act(() => preferences?.set('theme', 'green', { revertOnFailure: true }));
    expect(root.dataset.theme).toBe('green');
    expect(copy()).toBe('violet');
    await waitFor(() => expect(root.dataset.theme).toBe('violet'));
  });
});

describe('more than one shell on a page (#4639)', () => {
  it.each(['first', 'second'])('keeps the theme when the %s leaves, and takes it off with the last', async leaving => {
    const f = server({ u1: { theme: 'green' } });
    const first = render(tree(f.adapter));
    const second = render(tree(f.adapter));
    await waitFor(() => expect(root.dataset.theme).toBe('green'));
    const [gone, left] = leaving === 'first' ? [first, second] : [second, first];
    gone.unmount();
    expect(root.dataset.theme).toBe('green');
    left.unmount();
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('shows the theme of the one that stays', async () => {
    const first = render(tree(server({ u1: { theme: 'green' } }).adapter));
    await waitFor(() => expect(root.dataset.theme).toBe('green'));
    const second = render(tree(server({ u1: { theme: 'violet' } }).adapter));
    await waitFor(() => expect(root.dataset.theme).toBe('violet'));
    second.unmount();
    expect(root.dataset.theme).toBe('green');
    first.unmount();
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('counts a StrictMode mount once', async () => {
    const first = render(<StrictMode>{tree(server({ u1: { theme: 'green' } }).adapter)}</StrictMode>);
    await waitFor(() => expect(root.dataset.theme).toBe('green'));
    first.unmount();
    expect(root.hasAttribute('data-theme')).toBe(false);
  });
});

describe('two people on one browser (#4639)', () => {
  it('takes the previous person\'s theme off as soon as the session is known, and never saves it to the new account', async () => {
    // What the first-paint script left on the root.
    localStorage.setItem(COPY, JSON.stringify({ user: 'u0', theme: 'violet' }));
    root.dataset.theme = 'violet';
    root.setAttribute('data-theme-chosen', '');
    const f = server({ u1: {} }, { importedAt: null });
    let answer!: () => void;
    f.control.gate = new Promise(resolve => { answer = resolve; });
    render(tree(f.adapter));
    expect(root.hasAttribute('data-theme')).toBe(false);
    answer();
    await ready();
    expect(f.imports).toEqual([{}]);
    expect(f.patches).toEqual([]);
    expect(f.accounts.u1).toEqual({});
    expect(localStorage.getItem(COPY)).toBeNull();
  });

  it('follows a session that changes to another user and back', async () => {
    const f = server({ u1: { theme: 'violet' }, u2: { theme: 'green' }, u3: {} });
    render(tree(f.adapter));
    await waitFor(() => expect(root.dataset.theme).toBe('violet'));
    act(() => f.enter('u2'));
    expect(root.hasAttribute('data-theme')).toBe(false);
    await waitFor(() => expect(root.dataset.theme).toBe('green'));
    expect(JSON.parse(localStorage.getItem(COPY) ?? '').user).toBe('u2');
    act(() => f.enter('u3'));
    await ready();
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(localStorage.getItem(COPY)).toBeNull();
    act(() => f.enter('u1'));
    await waitFor(() => expect(root.dataset.theme).toBe('violet'));
  });
});

describe('a browser without an account (#4639)', () => {
  it('shows its own choice, remembers it for the first paint and takes it off when the shell leaves', () => {
    localStorage.setItem('platform:theme', JSON.stringify(own));
    const { unmount } = render(tree(server({}).adapter, false));
    expect(root.dataset.theme).toBe('blue');
    expect(JSON.parse(localStorage.getItem(COPY) ?? '')).toEqual({ user: 'u1', theme: { version: 1, from: 'blue', accent } });
    unmount();
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(root.style).toHaveLength(0);
  });
});
