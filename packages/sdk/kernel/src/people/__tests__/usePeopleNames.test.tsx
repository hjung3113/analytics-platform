import { act, cleanup, render } from '@testing-library/react';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupId, PEOPLE_LOOKUP_MAX, type GroupMember, type PlatformAdapter } from '@ap/contracts';
import { createRegistry, I18nProvider, PeopleNamesScope, PlatformProvider, useActorLabels, usePeopleNames } from '../../index';
import { testAdapter, testMenu, testSession, testSpace } from '../../testing';

const space = testSpace();
const menu = testMenu();
const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
const person = (userId: string, displayName: string): GroupMember => ({ userId, displayName, affiliation: '' });

let names: ReadonlyMap<string, string> = new Map();
function Probe({ ids }: { ids: readonly string[] }) {
  names = usePeopleNames(ids);
  return null;
}
function mount(adapter: PlatformAdapter, ids: readonly string[]) {
  const ui = (next: readonly string[]) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Probe ids={next} /></PlatformProvider></I18nProvider>;
  const view = render(ui(ids));
  return { ...view, setIds: (next: readonly string[]) => view.rerender(ui(next)) };
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

afterEach(() => { cleanup(); names = new Map(); });

it('asks once for a repeated id set, whatever its order or duplicates', async () => {
  const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.map(id => person(id, `Name ${id}`)));
  const { setIds } = mount(testAdapter({ lookupPeople }), ['b', 'a']);
  await flush();
  setIds(['a', 'b', 'a']);
  setIds(['b', 'a']);
  await flush();

  expect(lookupPeople).toHaveBeenCalledTimes(1);
  expect(lookupPeople.mock.calls[0]?.[0]).toEqual(['a', 'b']);
  expect(names).toEqual(new Map([['a', 'Name a'], ['b', 'Name b']]));
});

it('splits a long id set at the port limit', async () => {
  const ids = Array.from({ length: PEOPLE_LOOKUP_MAX + 1 }, (_, index) => `person-${String(index).padStart(4, '0')}`);
  const lookupPeople = vi.fn(async (chunk: readonly string[]) => chunk.map(id => person(id, `Name ${id}`)));
  mount(testAdapter({ lookupPeople }), ids);
  await flush();

  expect(lookupPeople.mock.calls.map(([chunk]) => chunk)).toEqual([ids.slice(0, PEOPLE_LOOKUP_MAX), ids.slice(PEOPLE_LOOKUP_MAX)]);
  expect(names.size).toBe(PEOPLE_LOOKUP_MAX + 1);
});

it('ignores a late answer for ids that changed and aborts its request', async () => {
  const late = deferred<readonly GroupMember[]>();
  const signals: AbortSignal[] = [];
  const lookupPeople = vi.fn((ids: readonly string[], signal?: AbortSignal) => {
    if (signal) signals.push(signal);
    return ids.includes('old') ? late.promise : Promise.resolve([person('new', 'New Person')]);
  });
  const { setIds } = mount(testAdapter({ lookupPeople }), ['old']);
  setIds(['new']);
  await flush();
  expect(signals[0]?.aborted).toBe(true);

  late.resolve([person('old', 'Old Person')]);
  await flush();

  expect(names).toEqual(new Map([['new', 'New Person']]));
});

it('aborts the request on unmount', async () => {
  const signals: AbortSignal[] = [];
  const lookupPeople = vi.fn((_ids: readonly string[], signal?: AbortSignal) => {
    if (signal) signals.push(signal);
    return new Promise<readonly GroupMember[]>(() => {});
  });
  const { unmount } = mount(testAdapter({ lookupPeople }), ['someone']);
  expect(signals).toHaveLength(1);
  expect(signals[0]?.aborted).toBe(false);

  unmount();

  expect(signals[0]?.aborted).toBe(true);
});

it('keeps the names of healthy chunks when another chunk fails', async () => {
  const unavailable = Array.from({ length: PEOPLE_LOOKUP_MAX }, (_, index) => `a-${String(index).padStart(4, '0')}`);
  const lookupPeople = vi.fn(async (chunk: readonly string[]) => {
    if (chunk.includes('a-0000')) throw new Error('Directory unavailable');
    return [person('visible', 'Visible Person')];
  });
  mount(testAdapter({ lookupPeople }), [...unavailable, 'visible']);
  await flush();

  expect(lookupPeople).toHaveBeenCalledTimes(2);
  expect(names).toEqual(new Map([['visible', 'Visible Person']]));
});

it.each(['change notice', 'user change without a notice'] as const)('hides the previous session\'s names after a %s and asks again', async change => {
  const next = deferred<readonly GroupMember[]>();
  const lookupPeople = vi.fn(async (ids: readonly string[]) => lookupPeople.mock.calls.length === 1 ? ids.map(id => person(id, `Name ${id}`)) : next.promise);
  let notify = () => {};
  let session = testSession([], { user: { id: 'first' } });
  const adapter = testAdapter({ lookupPeople, session: () => session, subscribe: listener => { notify = listener; return () => {}; } });
  const { setIds } = mount(adapter, ['a']);
  await flush();
  expect(names).toEqual(new Map([['a', 'Name a']]));

  if (change === 'change notice') act(() => notify());
  else { session = testSession([], { user: { id: 'second' } }); setIds(['a']); }
  await flush();

  expect(names).toEqual(new Map());
  expect(lookupPeople).toHaveBeenCalledTimes(2);
});

describe('PeopleNamesScope', () => {
  const seen = new Map<string, ReadonlyMap<string, string>>();
  function Named({ name, ids }: { name: string; ids: readonly string[] }) {
    seen.set(name, usePeopleNames(ids));
    return null;
  }
  const wrap = (adapter: PlatformAdapter, body: ReactNode) =>
    <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{body}</PlatformProvider></I18nProvider>;
  afterEach(() => seen.clear());

  it('asks once for the union of its callers\' ids and gives every caller the same names', async () => {
    const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.map(id => person(id, `Name ${id}`)));
    render(wrap(testAdapter({ lookupPeople }), <PeopleNamesScope>
      <Named name="one" ids={['b', 'a']} />
      <Named name="two" ids={['c', 'a']} />
    </PeopleNamesScope>));
    await flush();

    expect(lookupPeople).toHaveBeenCalledTimes(1);
    expect(lookupPeople.mock.calls[0]?.[0]).toEqual(['a', 'b', 'c']);
    expect(seen.get('one')).toBe(seen.get('two'));
    expect(seen.get('two')?.get('b')).toBe('Name b');
  });

  it('joins an inner scope to the outer one', async () => {
    const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.map(id => person(id, `Name ${id}`)));
    render(wrap(testAdapter({ lookupPeople }), <PeopleNamesScope>
      <Named name="outer" ids={['a']} />
      <PeopleNamesScope><Named name="inner" ids={['b']} /></PeopleNamesScope>
    </PeopleNamesScope>));
    await flush();
    expect(lookupPeople.mock.calls.map(([ids]) => ids)).toEqual([['a', 'b']]);
    expect(seen.get('inner')).toBe(seen.get('outer'));
  });

  it('asks only for ids it has not asked yet: a shrunk set asks nothing and keeps the names, a grown set asks for the new id', async () => {
    const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.map(id => person(id, `Name ${id}`)));
    const adapter = testAdapter({ lookupPeople });
    const ui = (extra: readonly string[]) => wrap(adapter, <PeopleNamesScope>
      <Named name="stay" ids={['a']} />
      {extra.length ? <Named name="extra" ids={extra} /> : null}
    </PeopleNamesScope>);
    const view = render(ui(['b']));
    await flush();
    expect(lookupPeople.mock.calls.map(([ids]) => ids)).toEqual([['a', 'b']]);

    view.rerender(ui([]));
    await flush();
    expect(lookupPeople).toHaveBeenCalledTimes(1);
    expect(seen.get('stay')?.get('a')).toBe('Name a');

    view.rerender(ui(['b', 'c']));
    await flush();
    expect(lookupPeople.mock.calls.map(([ids]) => ids)).toEqual([['a', 'b'], ['c']]);
    expect(seen.get('stay')?.get('b')).toBe('Name b');
    expect(seen.get('stay')?.get('c')).toBe('Name c');
  });

  it('asks again for every id after a session change', async () => {
    const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.map(id => person(id, `Name ${id}`)));
    let notify = () => {};
    const adapter = testAdapter({ lookupPeople, subscribe: listener => { notify = listener; return () => {}; } });
    render(wrap(adapter, <PeopleNamesScope><Named name="one" ids={['a']} /></PeopleNamesScope>));
    await flush();
    act(() => notify());
    await flush();
    expect(lookupPeople.mock.calls.map(([ids]) => ids)).toEqual([['a'], ['a']]);
    expect(seen.get('one')?.get('a')).toBe('Name a');
  });

  it('asks once when a caller mounts in a later commit of the same render cascade (a portal host, a ref)', async () => {
    const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.map(id => person(id, `Name ${id}`)));
    function Later() {
      const [shown, setShown] = useState(false);
      useLayoutEffect(() => setShown(true), []);
      return shown ? <Named name="later" ids={['z']} /> : null;
    }
    render(wrap(testAdapter({ lookupPeople }), <PeopleNamesScope><Named name="first" ids={['a']} /><Later /></PeopleNamesScope>));
    await flush();

    expect(lookupPeople.mock.calls.map(([ids]) => ids)).toEqual([['a', 'z']]);
    expect(seen.get('first')?.get('z')).toBe('Name z');
  });

  it('asks nothing while no caller holds an id', async () => {
    const lookupPeople = vi.fn(async () => []);
    render(wrap(testAdapter({ lookupPeople }), <PeopleNamesScope><Named name="none" ids={[]} /></PeopleNamesScope>));
    await flush();
    expect(lookupPeople).not.toHaveBeenCalled();
  });
});

describe('useActorLabels', () => {
  let label: (id: string) => string = () => '';
  function Labels({ ids }: { ids: readonly string[] }) {
    label = useActorLabels(ids);
    return null;
  }
  it.each([
    ['ko', ['김개발', '나', '이름 확인 불가']],
    ['en', ['김개발', 'Me', 'Name unavailable']],
  ] as const)('names a known person, the viewer as «나» and anyone else as unavailable (%s)', async (lang, expected) => {
    localStorage.setItem('platform:lang', lang);
    try {
      const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.flatMap(id => id === 'known' ? [person(id, '김개발')] : []));
      const session = testSession([], { user: { id: 'me' } });
      const adapter = testAdapter({ lookupPeople, session: () => session });
      render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Labels ids={['known', 'me', 'abcdef12-3456']} /></PlatformProvider></I18nProvider>);
      await flush();
      expect(['known', 'me', 'abcdef12-3456'].map(id => label(id))).toEqual(expected);
    } finally { localStorage.removeItem('platform:lang'); }
  });

  it('shows «…» while a lookup is pending, keeps known names, and settles empty, failed or refused reads to «이름 확인 불가»', async () => {
    const first = deferred<readonly GroupMember[]>();
    const second = deferred<readonly GroupMember[]>();
    let rejectThird!: (reason: Error) => void;
    const third = new Promise<readonly GroupMember[]>((_, reject) => { rejectThird = reject; });
    const lookupPeople = vi.fn((ids: readonly string[]) => {
      if (ids.includes('missing')) return second.promise;
      if (ids.includes('failed')) return third;
      return first.promise;
    });
    const session = testSession([], { user: { id: 'me' } });
    const adapter = testAdapter({ lookupPeople, session: () => session });
    const renderScoped = (ids: readonly string[]) => (
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <PeopleNamesScope><Labels ids={ids} /></PeopleNamesScope>
        </PlatformProvider>
      </I18nProvider>
    );

    const view = render(renderScoped(['known', 'me']));
    expect(label('known')).toBe('…');
    expect(label('me')).toBe('나');

    first.resolve([person('known', '김개발')]);
    await flush();
    expect(label('known')).toBe('김개발');

    view.rerender(renderScoped(['known', 'missing']));
    expect(label('known')).toBe('김개발');
    expect(label('missing')).toBe('…');

    second.resolve([]);
    await flush();
    expect(label('known')).toBe('김개발');
    expect(label('missing')).toBe('이름 확인 불가');

    view.rerender(renderScoped(['known', 'failed']));
    expect(label('failed')).toBe('…');

    rejectThird(new Error('403 forbidden'));
    await flush();
    expect(label('failed')).toBe('이름 확인 불가');
  });

  it('settles a rejected standalone lookup from «…» to «이름 확인 불가» and resets to «…» on session change', async () => {
    let rejectFirst!: (reason: Error) => void;
    const first = new Promise<readonly GroupMember[]>((_, reject) => { rejectFirst = reject; });
    const next = deferred<readonly GroupMember[]>();
    const lookupPeople = vi.fn(() => lookupPeople.mock.calls.length === 1 ? first : next.promise);
    let notify = () => {};
    const session = testSession([], { user: { id: 'me' } });
    const adapter = testAdapter({ lookupPeople, session: () => session, subscribe: listener => { notify = listener; return () => {}; } });

    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Labels ids={['target']} /></PlatformProvider></I18nProvider>);
    expect(label('target')).toBe('…');

    rejectFirst(new Error('403 forbidden'));
    await flush();
    expect(label('target')).toBe('이름 확인 불가');

    act(() => notify());
    await flush();
    expect(label('target')).toBe('…');

    next.resolve([person('target', '복구된 사용자')]);
    await flush();
    expect(label('target')).toBe('복구된 사용자');
  });

  it.each([
    ['blank', '   '],
    ['exact id', 'a1b2c3d4-0000-4000-8000-000000000001'],
    ['uppercase UUID echo', 'A1B2C3D4-0000-4000-8000-000000000001'],
  ] as const)('keeps «나» for the session user when the directory returns a %s value', async (_case, returned) => {
    const meId = 'a1b2c3d4-0000-4000-8000-000000000001';
    const lookupPeople = vi.fn(async () => [person(meId, returned)]);
    const session = testSession([], { user: { id: meId } });
    const adapter = testAdapter({ lookupPeople, session: () => session });

    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Labels ids={[meId]} /></PlatformProvider></I18nProvider>);
    await flush();
    expect(label(meId)).toBe('나');
  });

  it('keeps an overlapping standalone lookup pending until the latest request settles, including when returning to an earlier id set', async () => {
    const first = deferred<readonly GroupMember[]>();
    const second = deferred<readonly GroupMember[]>();
    const third = deferred<readonly GroupMember[]>();
    const signals: AbortSignal[] = [];
    const lookupPeople = vi.fn((_ids: readonly string[], signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      if (lookupPeople.mock.calls.length === 1) return first.promise;
      if (lookupPeople.mock.calls.length === 2) return second.promise;
      return third.promise;
    });
    const session = testSession([], { user: { id: 'me' } });
    const adapter = testAdapter({ lookupPeople, session: () => session });
    const ui = (ids: readonly string[]) => (
      <I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Labels ids={ids} /></PlatformProvider></I18nProvider>
    );

    const view = render(ui(['target', 'missing']));
    first.resolve([person('target', '김개발')]);
    await flush();
    expect(label('target')).toBe('김개발');
    expect(label('missing')).toBe('이름 확인 불가');

    view.rerender(ui(['target', 'missing', 'new']));
    expect(lookupPeople).toHaveBeenCalledTimes(2);
    expect(label('target')).toBe('김개발');
    expect(label('missing')).toBe('…');
    expect(label('new')).toBe('…');

    view.rerender(ui(['target', 'missing']));
    expect(signals[1]?.aborted).toBe(true);
    expect(lookupPeople).toHaveBeenCalledTimes(3);
    expect(label('target')).toBe('김개발');
    expect(label('missing')).toBe('…');

    third.resolve([person('target', '김개발')]);
    await flush();
    expect(label('target')).toBe('김개발');
    expect(label('missing')).toBe('이름 확인 불가');

    view.rerender(ui(['missing', 'target']));
    await flush();
    expect(lookupPeople).toHaveBeenCalledTimes(3);
    expect(label('missing')).toBe('이름 확인 불가');
  });
});
