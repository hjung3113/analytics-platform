import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useQueryEngine } from '../../platform/platform';
import { useEndpointWatchSnapshot, useKeptAnswers, type KeptAnswers } from '../query';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testSession, testSpace } from '../../testing';

// #3567: the snapshot names each endpoint and count losslessly.
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
afterEach(cleanup);

function setup(initial: readonly string[]) {
  const seen: { snapshot: string; bump: (ids: string[]) => void } = { snapshot: '', bump: () => undefined };
  function Probe({ ids }: { ids: readonly string[] }) {
    const { refreshEpochs } = useHostPlatform();
    seen.bump = list => refreshEpochs.bump(list);
    seen.snapshot = useEndpointWatchSnapshot(ids);
    return null;
  }
  const adapter = testAdapter({ session: () => session });
  const tree = (ids: readonly string[]) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe ids={ids} /></PlatformProvider></I18nProvider>;
  const { rerender } = render(tree(initial));
  return { seen, show: (ids: readonly string[]) => { act(() => { rerender(tree(ids)); }); } };
}

describe('useEndpointWatchSnapshot', () => {
  it('tells two ids apart from one id that joins them', () => {
    const t = setup(['fx.a', 'fx.b']);
    const two = t.seen.snapshot;
    t.show(['fx.a\u0000fx.b']);
    expect(t.seen.snapshot).not.toBe(two);
  });

  it('changes on a bump of a listed endpoint only', () => {
    const t = setup(['fx.a']);
    const before = t.seen.snapshot;
    act(() => { t.seen.bump(['fx.other']); });
    expect(t.seen.snapshot).toBe(before);
    act(() => { t.seen.bump(['fx.a']); });
    expect(t.seen.snapshot).not.toBe(before);
  });

  it('gives reordered or repeated ids the same snapshot', () => {
    const t = setup(['fx.a', 'fx.b']);
    const snapshot = t.seen.snapshot;
    t.show(['fx.b', 'fx.a', 'fx.a']);
    expect(t.seen.snapshot).toBe(snapshot);
  });
});

describe('useKeptAnswers.drop', () => {
  it('matches equivalent hashed prefixes for both the scope and the exception (T10)', () => {
    let kept!: KeptAnswers;
    function Probe() {
      kept = useKeptAnswers();
      return null;
    }
    const adapter = testAdapter({ session: () => session });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
    act(() => {
      kept.keep(['host', undefined, 'page'], 'stale');
      kept.keep(['host', undefined, 'keep', 1], 'current');
    });
    expect(kept.read(['host', null, 'page'])).toBe('stale');
    act(() => { kept.drop(['host', null], ['host', null, 'keep']); });
    expect(kept.read(['host', null, 'page'])).toBeUndefined();
    expect(kept.read(['host', null, 'keep', 1])).toBe('current');
  });

  it('keeps the exception, sibling scopes, other reads and other generations', () => {
    let kept!: KeptAnswers;
    let engine!: ReturnType<typeof useQueryEngine>;
    function Probe() {
      kept = useKeptAnswers();
      engine = useQueryEngine();
      return null;
    }
    const adapter = testAdapter({ session: () => session });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
    const oldPage = ['table', 'k', 'old', 1];
    const currentPage = ['table', 'k', 'current', 1];
    const siblingPage = ['table', 'k2', 'old', 1];
    const otherRead = ['other', 'k', 'old', 1];
    const otherGeneration = ['kept', 'other-generation', ...oldPage];
    act(() => {
      for (const key of [oldPage, currentPage, siblingPage, otherRead]) kept.keep(key, 'answer');
      engine.client.setQueryData(otherGeneration, 'other session');
      kept.drop(['table', 'k'], ['table', 'k', 'current']);
    });
    expect(kept.read(oldPage)).toBeUndefined();
    expect(kept.read(currentPage)).toBe('answer');
    expect(kept.read(siblingPage)).toBe('answer');
    expect(kept.read(otherRead)).toBe('answer');
    expect(engine.client.getQueryData(otherGeneration)).toBe('other session');
  });
});
