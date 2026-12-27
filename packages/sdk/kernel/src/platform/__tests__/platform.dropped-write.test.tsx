import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '../../index';
import { useHostPlatform, type HostPlatform } from '../../host';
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
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

let host: HostPlatform;
function Probe() { host = useHostPlatform(); return <output>{`${host.pageParam('q')}|${host.pageParam('secret')}`}</output>; }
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
});
