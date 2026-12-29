import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '../../index';
import { useHostPlatform, useToastList, type HostPlatform } from '../../host';
import { noContext, testAdapter, testSession, testSpace } from '../../testing';

const label = (text: string) => ({ ko: text, en: text });
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'items' })],
  groups: [{ id: groupId('g'), label: label('G'), icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'items', path: '/mars/items', group: groupId('g'), label: label('items'), description: label(''), icon: House, primary: true,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
    pageKeys: ['q', 'secret'], hiddenPageKeys: ['secret'],
    features: { export: false, savedView: false, annotate: false, compare: false },
  }, {
    id: 'scoped', path: '/mars/scoped', group: groupId('g'), label: label('scoped'), description: label(''), icon: House,
    permission: 'platform:view' as const, requiresScope: true, context: { ...noContext, roomNames: 'reference' as const }, pageType: 'overview' as const, pageKeys: [],
    features: { export: false, savedView: false, annotate: false, compare: false },
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

let host: HostPlatform;
let notices: string[];
function Probe() { host = useHostPlatform(); notices = useToastList().map(({ text }) => text); return <output>{`${host.pageParam('q')}|${host.pageParam('secret')}`}</output>; }
function mount() {
  window.history.replaceState(null, '', '/mars/items?v=1&q=old');
  const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
  act(() => { host.setPage({ secret: 'before' }); });
  return () => view.container.querySelector('output')!.textContent;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.sessionStorage.clear(); window.history.replaceState(null, '', '/'); });

describe('a write the browser did not take changes neither the visible nor the hidden part of the first screen', () => {
  it.each(['pushState', 'replaceState'] as const)('%s dropped: both old values stay, and the next write starts from them', (method) => {
    const shown = mount();
    expect(shown()).toBe('old|before');
    const entry = window.history.state as unknown;
    const onWritten = vi.fn();
    const spies = (['pushState', 'replaceState'] as const).map((name) => vi.spyOn(window.history, name).mockImplementation(() => {}));
    act(() => { host.setPage({ q: 'new', secret: 'after' }, { replace: method === 'replaceState', onWritten }); });
    spies.forEach((spy) => { spy.mockRestore(); });
    expect(window.history.state).toEqual(entry);
    expect(shown()).toBe('old|before');
    expect(onWritten).not.toHaveBeenCalled();

    act(() => { host.setPage({ q: 'later' }); });
    expect(shown()).toBe('later|before');
  });

  it.each([false, true])('says that a Scope change cleared conditions only once it is written (replace: %s)', (replace) => {
    window.history.replaceState(null, '', '/mars/scoped?v=1&scopeId=A');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
    act(() => { host.setGlobal({ roomNames: ['ETCH'] }); });
    expect([host.global.scopeId, host.global.roomNames]).toEqual(['A', ['ETCH']]);
    const spies = (['pushState', 'replaceState'] as const).map((name) => vi.spyOn(window.history, name).mockImplementation(() => {}));
    act(() => { host.setGlobal({ scopeId: 'B' }, { replace }); });
    spies.forEach((spy) => { spy.mockRestore(); });
    expect(host.global.scopeId).toBe('A');
    expect(notices).toEqual([]);

    act(() => { host.setGlobal({ scopeId: 'B' }, { replace }); });
    expect([host.global.scopeId, host.global.roomNames]).toEqual(['B', null]);
    expect(notices).toEqual([expect.stringContaining('Site')]);
  });
});
