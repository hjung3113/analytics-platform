import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform } from '../../platform/platform';
import { useEndpointWatch, type EndpointWatch } from '../query';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testSession, testSpace } from '../../testing';

// #3567: the watch snapshot names each endpoint losslessly, and its revision rises on every set or count change.
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
afterEach(cleanup);

function setup(initial: readonly string[]) {
  const seen: { watch: EndpointWatch | undefined; bump: (ids: string[]) => void } = { watch: undefined, bump: () => undefined };
  function Probe({ ids }: { ids: readonly string[] }) {
    const { refreshEpochs } = useHostPlatform();
    seen.bump = list => refreshEpochs.bump(list);
    seen.watch = useEndpointWatch(ids);
    return null;
  }
  const adapter = testAdapter({ session: () => session });
  const tree = (ids: readonly string[]) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe ids={ids} /></PlatformProvider></I18nProvider>;
  const { rerender } = render(tree(initial));
  return { seen, show: (ids: readonly string[]) => { act(() => { rerender(tree(ids)); }); } };
}

describe('useEndpointWatch', () => {
  it('tells two ids apart from one id that joins them', () => {
    const t = setup(['fx.a', 'fx.b']);
    const two = t.seen.watch!;
    t.show(['fx.a\u0000fx.b']);
    expect(t.seen.watch!.snapshot).not.toBe(two.snapshot);
    expect(t.seen.watch!.revision).toBe(two.revision + 1);
  });

  it('rises on a bump of a listed endpoint only and never returns to an earlier revision', () => {
    const t = setup(['fx.a']);
    act(() => { t.seen.bump(['fx.other']); });
    expect(t.seen.watch!.revision).toBe(0);
    act(() => { t.seen.bump(['fx.a']); });
    expect(t.seen.watch!.revision).toBe(1);
    t.show(['fx.a', 'fx.b']);
    t.show(['fx.a']);
    expect(t.seen.watch!.revision).toBe(3);
  });
});
