import { useState, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createBasePathLocation, createRegistry, useUnsavedGuard } from '../../index';
import { SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, type LeaveRequest, type PaneScreen } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { withPersonalSettings } from '../../links/detail-expansion';
import { useMainMetadata } from '../subscriptions';
import { historyStack } from './history-stack';
import { patched, tabHistoryModel, type At, type Attempt, type Content, type Menu, type Outcome, type Side, type TabHistoryModel } from './tab-history-model';

const entry = (id: Menu, pageKeys: string[], extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys, group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, ...extra,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'select' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [
    entry('select', ['pick', 'q', 't'], { primary: true, repeatedPageKeys: ['pick'], contextResetKeys: ['pick'], panels: [{ id: 'source', title: { ko: '추세', en: 'Trend' },
      queryInputs: {}, displayInputs: {}, grain: 'daily', endpoints: [], outputs: [{ key: 'pick', action: 'pick', selection: { shape: 'set', dimension: 'equipment' } }] }] }),
    entry('second', ['q', 't']),
    entry('hiding', ['q', 't'], { hiddenPageKeys: ['t'] }),
    entry('timed', ['q', 't'], { context: { ...noContext, time: 'apply' }, defaultPeriodHours: 1 }),
    entry('detail', ['q', 't', 'returnTo']),
  ],
});
const homes = { user: 'a', other: 'o' };
type Person = keyof typeof homes;
const sessions = Object.fromEntries(Object.keys(homes).map(id => [id, testSession(['platform:view'], { user: { id } })])) as Record<Person, ReturnType<typeof testSession>>;
const unavailable = async () => ({ ok: false, reason: 'unavailable' }) as const;
type Host = Partial<ComponentProps<typeof PlatformProvider>>;
const modes: Record<string, { base: string; host: () => Host }> = {
  'the site root': { base: '', host: () => ({}) },
  'a base path': { base: '/app', host: () => ({ location: createBasePathLocation('/app/') }) },
  'short addresses': { base: '', host: () => ({ addressMode: 'state', addressStates: { put: unavailable, open: unavailable } }) },
};

type Input = { value: string; watches: boolean };
const none: Input = { value: '', watches: false };
type Shown = { platform: ReturnType<typeof useHostPlatform>; draft: Input; setDraft: (value: Input) => void };
const shown: Partial<Record<At, Shown>> = {};
let tabs: ReturnType<typeof useMainTab> | null = null;
let leave: LeaveRequest | null = null;
let arrived: unknown = null;
let onDiscard: () => void = () => {};
const left = () => shown.left!.platform;
const right = () => shown.right!.platform;

function Probe({ at }: { at: At }) {
  const [draft, setDraft] = useState(none);
  useUnsavedGuard(draft.value !== '', { leaves: draft.watches ? 'address' : 'path', onDiscard: () => { flushSync(() => setDraft(none)); onDiscard(); } });
  shown[at] = { platform: useHostPlatform(), draft, setDraft };
  return null;
}
/** One screen per person, tab and menu, as a shell keys it. */
function Screen({ at, tab }: { at: At; tab: string }) {
  const { user, route } = useHostPlatform();
  return <Probe key={JSON.stringify([user.id, tab, route?.menu.id])} at={at} />;
}
function Tabs() {
  tabs = useMainTab();
  if (!tabs.side) delete shown.right;
  return <><Screen at="left" tab={tabs.screenKey} /><SideScreenProvider onLeave={() => {}}><Screen at="right" tab={tabs.screenKey} /></SideScreenProvider></>;
}
function Frame({ mainTabs }: { mainTabs: boolean }) {
  leave = useLeaveRequest();
  arrived = useMainMetadata(main => main?.traversal ?? null);
  return mainTabs ? <Tabs /> : <Screen at="left" tab="" />;
}

function hrefOf({ menu, pairs }: Content) {
  return menu === 'board' ? '/board' : `/mars/${menu}?v=1${pairs.map(([key, value]) => `&${key}=${encodeURIComponent(value)}`).join('')}`;
}
const screenOf = (side: Side): PaneScreen => ({ menuId: side.menu, params: {}, query: side.written ? hrefOf(side).slice(`/mars/${side.menu}`.length) : '' });

/** `refusedMark`: the browser refuses to take the mark from the window's entry that the move reaches. */
type Move = { name: string; refusedMark?: boolean; run: () => { expected: Outcome; made: boolean | undefined; written?: number } | void };
type Late = { name: string; attempt: Attempt; call: (onWritten: () => void) => boolean | void };
/** What a host callback does, in the model and through the API, and whether it lets the write go on. */
type Callback = { name: string; effect: () => boolean; call: () => boolean };

function play({ seed, steps, mode, mainTabs, only }: { seed: number; steps: number; mode: string; mainTabs: boolean; only?: 'first' }) {
  let random = seed;
  const below = (limit: number) => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return (random >>> 8) % limit;
  };
  const pick = <T,>(from: readonly T[]): T => from[below(from.length)]!;
  const { base, host } = modes[mode]!;
  for (const [id, tab] of Object.entries(homes)) sessionStorage.setItem(`platform:tab:${id}`, tab);
  const start: Content = { menu: 'select', pairs: [] }, old = below(3) === 0;
  const browser = historyStack(base + hrefOf(start), old ? { apIdx: 0, apSeg: 'old' } : null);
  const model: TabHistoryModel = tabHistoryModel({ start, person: 'user', homes, tabs: mainTabs, hides: mode !== 'short addresses', old });
  let session = sessions.user;
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ session: () => session, defaultRangeTo: () => '2026-10-02T05:00:00',
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  const load = () => {
    delete shown.left; delete shown.right;
    return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs={mainTabs} {...host()}><Frame mainTabs={mainTabs} /></PlatformProvider></I18nProvider>);
  };
  let view = load();
  let late: Late[] = [];
  let counter = 0;
  const played: string[] = [];

  // Few values, so that different moves end at the same address.
  const value = () => pick(['x', 'y', 'z']);
  const contentOf = (menu: Menu): Content => ({ menu, pairs: menu === 'board' ? []
    : menu === 'detail' ? [['returnTo', left().url]] : menu === 'hiding' ? [['q', value()], ['t', value()]] : [['q', value()]] });
  const sideFor = (menu: Menu): Side => {
    const written = below(2) === 0;
    return { menu, pairs: written ? [['q', value()]] : [], scope: null, written, settled: false };
  };
  const board = () => model.shown().first.menu === 'board';
  const tabOwner = () => { const { tab } = model.shown(), session = model.session(); return () => model.session() === session && model.shown().tab === tab; };
  const leftOwner = () => { const here = tabOwner(), { menu } = model.shown().first; return () => here() && model.shown().first.menu === menu; };
  const sideOwner = () => { const mount = model.mount(), { side } = model.shown(); return () => model.mount() === mount && model.shown().side?.menu === side?.menu; };

  /** What another tab shows at the address of `first`, which does not say a page key kept out of it. */
  const atAddress = ({ menu, pairs }: Content): Content => ({ menu, pairs: menu === 'hiding' && mode !== 'short addresses' ? pairs.filter(([key]) => key !== 't') : pairs });
  /** Who may bring `tab` forward: also the shown one while its address has no menu, since its screens are not there then. */
  const awayTab = (tab: string) => { const session = model.session(); return () => model.session() === session && (model.shown().tab !== tab || board()); };
  /** Who may open `tab`: never the shown one. */
  const otherTab = (tab: string) => { const session = model.session(); return () => model.session() === session && model.shown().tab !== tab; };

  /** One write through the public API, and what the model says it should do. `platform` and `tabs` are those of the render that made it. */
  const writes = {
    leftPage(key: string, next: string, how: 'push' | 'replace', { check, ...extra }: { select?: boolean; preserve?: boolean; check?: Callback } = {}): Late {
      const { setPage } = left();
      return { name: `left page ${how} ${key}=${next}${extra.preserve ? ' preserving undo' : ''}${check ? ` whose check ${check.name}` : ''}`,
        attempt: { owns: leftOwner(), guarded: true, amends: true, run: check?.effect, next: () => { const { menu, pairs } = model.shown().first; return { first: { menu, pairs: patched(pairs, key, next) }, how, ...extra }; } },
        call: onWritten => setPage({ [key]: next }, { replace: how === 'replace', onWritten, canWrite: check?.call, preserveSelectionUndo: extra.preserve }) };
    },
    leftGo(content: Content, run?: Callback, how: 'push' | 'replace' = 'push'): Late {
      const { navigate } = left(), linkedFrom = model.shown().first;
      return { name: `left go ${how === 'replace' ? 'in place ' : ''}${hrefOf(content)}${run ? ` whose host ${run.name}` : ''}`,
        attempt: { owns: tabOwner(), guarded: true, run: run?.effect, next: () => ({ first: content, linkedFrom, how }) },
        call: () => navigate(hrefOf(content), { run: run?.call, replace: how === 'replace' }) };
    },
    sidePage(key: string, next: string, how: 'push' | 'replace', check?: Callback): Late {
      const { setPage } = right();
      return { name: `side page ${how} ${key}=${next}${check ? ` whose check ${check.name}` : ''}`,
        attempt: { owns: sideOwner(), guarded: true, amends: true, run: check?.effect, next: () => { const side = model.shown().side!; return { side: { ...side, pairs: patched(side.pairs, key, next), written: true }, how }; } },
        call: onWritten => setPage({ [key]: next }, { replace: how === 'replace', canWrite: check?.call, onWritten }) };
    },
    sideScope(scope: string): Late {
      const { setGlobal } = right();
      return { name: `side scope ${scope}`, attempt: { owns: sideOwner(), next: () => ({ side: { ...model.shown().side!, scope, written: true }, how: 'push' }) },
        call: () => { setGlobal({ scopeId: scope }); } };
    },
    sideGo(content: Content, run?: Callback): Late {
      const { navigate } = right(), here = tabOwner(), { side } = model.shown();
      return { name: `side go ${hrefOf(content)}${run ? ` whose host ${run.name}` : ''}`,
        attempt: { owns: sideOwner(), stands: () => here() && model.shown().side?.menu === side?.menu, guarded: true, run: run?.effect, next: () => ({ side: { ...content, scope: null, written: true, settled: false }, how: 'push' }) },
        call: () => navigate(hrefOf(content), { run: run?.call }) };
    },
    host(side: Side | null, how: 'push' | 'replace'): Late {
      const { setSide } = tabs!, here = tabOwner();
      return { name: `host ${how} side ${side ? JSON.stringify(screenOf(side)) : 'closed'}`,
        attempt: { owns: () => here() && !board(), guarded: true, next: () => ({ side, opens: true, how }) },
        call: onWritten => setSide(side && screenOf(side), { replace: how === 'replace', onWritten }) };
    },
    activate(tab: string, content: Content | null, side: Side | null): Late {
      const { activate } = tabs!, href = content ? hrefOf(content) : left().url, here = model.shown().first;
      return { name: `activate ${tab} ${href} beside ${side?.menu ?? 'nothing'}`,
        attempt: { owns: awayTab(tab), guarded: true, next: () => ({ first: content ?? atAddress(here), linkedFrom: content ? here : undefined, tab, side, how: 'push' }) },
        call: onWritten => activate(tab, href, side ? [screenOf(side)] : [], { onWritten }) };
    },
    /** Closing the shown tab gives its entry to another one. */
    close(tab: string, content: Content, side: Side | null): Late {
      const { activate } = tabs!, linkedFrom = model.shown().first;
      return { name: `activate in place ${tab} ${hrefOf(content)} beside ${side?.menu ?? 'nothing'}`,
        attempt: { owns: awayTab(tab), guarded: true, closes: true, next: () => ({ first: content, linkedFrom, tab, side, how: 'replace' }) },
        call: onWritten => activate(tab, hrefOf(content), side ? [screenOf(side)] : [], { replace: true, onWritten }) };
    },
    open(tab: string, content: Content): Late {
      const { open } = tabs!, linkedFrom = model.shown().first;
      return { name: `activate anew ${tab} ${hrefOf(content)}`,
        attempt: { owns: otherTab(tab), guarded: true, next: () => ({ first: content, linkedFrom, tab, side: null, arrives: true, how: 'push' }) },
        call: onWritten => open(tab, hrefOf(content), { onWritten }) };
    },
  };
  /** Does the write in both. The model answers first, because the call may show the next screen. */
  function make({ attempt, call }: Late) {
    const onWritten = vi.fn();
    const expected = model.attempt(attempt);
    let made: boolean | void;
    act(() => { made = call(onWritten); });
    return { expected, made: made!, written: onWritten.mock.calls.length };
  }
  const moveOf = (late: Late): Move => ({ name: late.name, run: () => make(late) });
  const menusLeft = ['select', 'second', 'hiding', 'timed', 'board', 'detail'] as const;
  const menusSide = ['select', 'second', 'hiding', 'timed'] as const;
  const leftTarget = () => contentOf(pick(menusLeft.filter(menu => menu !== 'detail' || !['board', 'detail'].includes(model.shown().first.menu))));
  /** The first screen's address again. */
  const sameAgain = () => (board() ? contentOf('second') : null);
  const activation = () => writes.activate(pick(['a', 'b', 'c']), pick([sameAgain, sameAgain, () => contentOf(pick(['select', 'timed', 'board']))])(), below(2) ? null : sideFor(pick(menusSide)));

  type Effect = { name: string; effect: () => void; call: () => void };
  const effectOf = ({ name, attempt, call }: Late): Effect => ({ name, effect: () => { model.attempt(attempt); }, call: () => { call(() => {}); } });
  /** Closes the side screen in place and opens the same menu there again: another screen, though a stamp names the same menu. */
  function reopen(): Effect {
    const { menu } = model.shown().side!, steps = [null, sideFor(menu)].map(side => effectOf(writes.host(side, 'replace')));
    return { name: steps.map(({ name }) => name).join(', then '), effect: () => { for (const { effect } of steps) effect(); }, call: () => { for (const { call } of steps) flushSync(call); } };
  }

  /** What a host does between allowing a move and its write, or a page write in its last check. */
  function callbackOf(): Callback {
    const nested = pick<() => Effect | null>([
      () => null,
      () => effectOf(writes.activate('c', contentOf('second'), sideFor('second'))),
      () => (board() ? null : effectOf(writes.host(sideFor(pick(menusSide)), 'push'))),
      () => (board() ? null : effectOf(writes.leftPage('q', value(), pick(['push', 'replace'])))),
      () => effectOf(writes.leftGo(contentOf(pick(['second', 'hiding'])), undefined, 'replace')),
      () => (beside() ? effectOf(writes.sidePage('q', value(), pick(['push', 'replace']))) : null),
      () => (beside() ? reopen() : null),
    ])();
    if (!nested) return { name: 'refuses', effect: () => false, call: () => false };
    const { name, effect, call } = nested;
    return { name, effect: () => { effect(); return true; }, call: () => { call(); return true; } };
  }

  /** The jumps of two or three steps that end at an entry of the window or pass one. */
  const jumps = () => [-3, -2, 2, 3].filter(by => {
    const at = model.cursor(), to = at + by;
    return to >= 0 && to < model.size() && Array.from({ length: Math.abs(by) + 1 }, (_, i) => Math.min(at, to) + i).some(model.isWindowEntry);
  });
  const travel = (name: string, delta: number): Move => {
    const refusedMark = model.clearsMark(delta) && below(4) === 0;
    return { name: `${name} ${delta}${refusedMark ? ' (the browser refuses to clear the mark)' : ''}`, refusedMark, run: () => {
      if (refusedMark) { model.refuseMark(); browser.failNextReplace(); }
      const expected = model.pop(delta);
      browser.pop(delta);
      return { expected, made: undefined };
    } };
  };
  /** The steps that follow a jump, one by one. */
  let onward: number[] = [];
  type Choice = [weight: number, applies: () => unknown, move: () => Move];
  const pageLeft = () => !board();
  const tabbed = () => mainTabs && only !== 'first';
  const beside = () => tabbed() && model.shown().side !== null;
  const choices: Choice[] = [
    [3, pageLeft, () => moveOf(writes.leftPage(pick(['q', 't']), value(), 'push'))],
    [2, pageLeft, () => moveOf(writes.leftPage(pick(['q', 't']), value(), 'replace', { preserve: below(2) === 0 }))],
    [5, () => model.shown().first.menu === 'select', () => moveOf(writes.leftPage('pick', value(), 'push', { select: true }))],
    [4, () => true, () => moveOf(writes.leftGo(leftTarget()))],
    [1, () => tabbed() && !model.drafts().left && !model.drafts().right, () => moveOf(writes.leftGo(leftTarget(), callbackOf()))],
    [5, () => tabbed() && !board(), () => moveOf(writes.host(sideFor(pick(menusSide)), pick(['push', 'push', 'replace'])))],
    [2, beside, () => moveOf(writes.host(null, pick(['push', 'replace'])))],
    [3, beside, () => moveOf(writes.sidePage(pick(['q', 't']), value(), 'push'))],
    [3, beside, () => moveOf(writes.sidePage(pick(['q', 't']), value(), 'replace'))],
    [2, beside, () => moveOf(writes.sideScope(pick(['S1', 'S2'])))],
    [3, beside, () => moveOf(writes.sideGo(contentOf(pick(menusSide))))],
    [1, () => beside() && !model.drafts().left && !model.drafts().right, () => moveOf(writes.sideGo(contentOf(pick(menusSide)), callbackOf()))],
    [2, () => tabbed() && !board() && !model.drafts().left && !model.drafts().right, () => moveOf(writes.leftPage('q', value(), pick(['push', 'replace']), { check: callbackOf() }))],
    [2, () => beside() && !model.drafts().left && !model.drafts().right, () => moveOf(writes.sidePage('q', value(), pick(['push', 'replace']), callbackOf()))],
    [3, tabbed, () => moveOf(activation())],
    [2, tabbed, () => moveOf(writes.close(pick(['a', 'b', 'c']), contentOf(pick(['select', 'second', 'hiding', 'timed', 'board'])), below(2) ? null : sideFor(pick(menusSide))))],
    [3, tabbed, () => moveOf(writes.open(`n${++counter}`, leftTarget()))],
    [9, () => model.size() > 1, () => {
      const delta = pick([-1, -1, -1, 1, 1, -2, 2, -3, 3].filter(by => model.cursor() + by >= 0 && model.cursor() + by < model.size()));
      return travel('go', delta);
    }],
    // Over, onto and out of an entry of the window by a longer way.
    [3, () => jumps().length > 0, () => travel('jump', pick(jumps()))],
    // What another screen did to the entry behind, or the window's own wrote since, is seen only step by step.
    [2, () => model.entry().window && model.cursor() > 1, () => { onward = [1, 1]; return travel('jump out', -2); }],
    [3, () => !model.entry().window, () => ({ name: 'open the window', run: () => { const expected = model.openWindow(); act(() => { left().setSettingsOpen(true); }); return { expected, made: undefined }; } })],
    [3, () => model.entry().window, () => ({ name: 'close the window', run: () => { const expected = model.closeWindow(); act(() => { left().setSettingsOpen(false); }); return { expected, made: undefined }; } })],
    [6, () => model.shown().first.undo, () => ({ name: 'undo', run: () => {
      const expected = model.undo();
      act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })); });
      return { expected, made: undefined };
    } })],
    [1, () => true, () => ({ name: 'reload', run: () => { view.unmount(); view = load(); model.reload(); late = []; } })],
    // A short address shows another person's entry without its query, which the model does not follow.
    [1, () => only !== 'first' && mode !== 'short addresses', () => ({ name: 'another person', run: () => {
      const next = model.who() === 'user' ? 'other' : 'user';
      act(() => { session = sessions[next]; for (const listener of [...listeners]) listener(); });
      model.become(next);
    } })],
    [4, () => true, () => {
      const at = beside() ? pick(['left', 'right', 'right'] as const) : 'left', text = `draft ${++counter}`, watches = below(2) === 0;
      return { name: `${at} draft${watches ? ' watching the address' : ''}`, run: () => { act(() => shown[at]!.setDraft({ value: text, watches })); model.draft(at, text, watches); } };
    }],
    [2, () => !model.entry().fragment, () => ({ name: 'fragment', run: () => {
      const { href, state } = browser.stack[browser.cursor()]!;
      window.history.replaceState(state, '', `${href}#section`);
      model.fragment('#section');
    } })],
    [3, () => true, () => ({ name: 'keep a writer', run: () => {
      late.push(pick<() => Late>([
        ...(pageLeft() ? [() => writes.leftPage('q', value(), 'push')] : []),
        ...(tabbed() ? [() => writes.leftGo(contentOf('second')), () => writes.host(sideFor('second'), 'push')] : []),
        ...(beside() ? [() => writes.sidePage('q', value(), 'push'), () => writes.sideGo(contentOf('hiding'))] : []),
        ...(board() && !tabbed() ? [() => writes.leftGo(contentOf('second'))] : []),
      ])());
    } })],
    [4, () => late.length, () => { const kept = pick(late); return { name: `late ${kept.name}`, run: () => make(kept) }; }],
  ];

  /** What the last screen that is asked does as it drops its input. It only writes where nobody else would be asked. */
  function discardOf(): Effect | null {
    const asked = model.held()!.blockers;
    if ((['left', 'right'] as const).some(at => model.drafts()[at] && !asked.includes(at))) return null;
    return pick<() => Effect | null>([
      () => null,
      () => (board() ? null : effectOf(writes.leftPage('q', value(), pick(['push', 'replace'])))),
      () => effectOf(writes.leftGo(contentOf('hiding'), undefined, 'replace')),
      () => (beside() ? effectOf(writes.sidePage('q', value(), pick(['push', 'replace']))) : null),
      () => (beside() ? reopen() : null),
      () => (tabbed() ? effectOf(writes.activate('c', contentOf('second'), null)) : null),
    ])();
  }
  const answers: Choice[] = [
    [5, () => true, () => {
      const discard = discardOf(), asked = model.held()!.blockers.length;
      return { name: `confirm${discard ? `, and the discard does ${discard.name}` : ''}`, run: () => {
        let toDrop = asked;
        onDiscard = () => { if (--toDrop === 0) discard?.call(); };
        const expected = model.confirm(() => discard?.effect());
        const { confirm } = leave!;
        try { act(() => confirm()); } finally { onDiscard = () => {}; }
        return { expected, made: undefined };
      } };
    }],
    [3, () => true, () => ({ name: 'cancel', run: () => { act(() => leave!.cancel()); model.cancel(); } })],
    [1, beside, () => moveOf(writes.sidePage('t', value(), 'replace'))],
  ];

  const observe = () => ({
    url: left().url.split('?')[0], q: left().pageParam('q'), t: left().pageParam('t'), pick: left().pageParam('pick'), returns: left().pageParam('returnTo'),
    period: left().global.from !== null, recorded: left().returnOrigin().recorded === true,
    address: window.location.pathname, fragment: window.location.hash, position: browser.cursor(), length: browser.stack.length,
    tab: tabs?.screenKey ?? '', window: left().settingsOpen,
    side: shown.right ? { menu: right().route?.menu.id, q: right().pageParam('q'), t: right().pageParam('t'), scope: right().global.scopeId, period: right().global.from !== null } : null,
    drafts: { left: shown.left!.draft.value, right: shown.right?.draft.value ?? '' }, asks: leave !== null,
  });
  function expectation(): ReturnType<typeof observe> {
    const { first, side, tab } = model.shown();
    const of = ({ pairs }: Content, key: string) => pairs.find(([name]) => name === key)?.[1] ?? null;
    const path = first.menu === 'board' ? '/board' : `/mars/${first.menu}`;
    return {
      url: path, q: of(first, 'q'), t: of(first, 't'), pick: of(first, 'pick'), returns: of(first, 'returnTo'), period: first.menu === 'timed', recorded: model.recorded(),
      address: base + path, fragment: model.entry().fragment, position: model.cursor(), length: model.size(),
      tab: tab === model.home() ? '' : tab, window: model.entry().window !== undefined,
      side: side && { menu: side.menu, q: of(side, 'q'), t: of(side, 't'), scope: side.scope, period: side.menu === 'timed' },
      drafts: { left: model.drafts().left?.value ?? '', right: model.drafts().right?.value ?? '' }, asks: model.held() !== null,
    };
  }
  /** Entries that say the same step show the same first screen, whatever window is over it. Without tabs a position is one too, unless the entry names another. */
  function checkSteps() {
    const steps = new Map<string, unknown>();
    for (const { href, state } of browser.stack) {
      const { apTab: tab, apHidden, apAddr, apOver, apIdx, apSeg } = (state ?? {}) as { apIdx?: number; apSeg?: string; apOver?: { step: string }; apAddr?: { href: string }; apTab?: { owner: string; tab: string; step?: string }; apHidden?: unknown };
      const apTab = mainTabs || apIdx === undefined ? tab : { owner: '', tab: '', step: apOver?.step ?? `${apSeg ?? ''}:${apIdx}` };
      if (!apTab?.step) continue;
      const shows = { tab: apTab.tab, address: withPersonalSettings(apAddr ? apAddr.href : href.split('#')[0]!, false), hidden: apHidden };
      const key = JSON.stringify([apTab.owner, apTab.step]);
      if (steps.has(key)) expect(shows).toEqual(steps.get(key));
      steps.set(key, shows);
    }
  }

  const trace: unknown[] = [];
  /** A refused push leaves the page navigation at the address it did not reach, until the first screen moves again. */
  let ahead = false;
  for (let step = 0; step < steps; step++) {
    const next = model.held() ? undefined : onward.shift();
    if (model.held()) onward = [];
    const from = (model.held() ? answers : choices).filter(([, applies]) => applies());
    let at = below(from.reduce((sum, [weight]) => sum + weight, 0));
    const [, , choose] = from.find(([weight]) => (at -= weight) < 0)!;
    const move = next !== undefined && model.cursor() + next < model.size() ? travel('go', next) : choose();
    const refused = move.refusedMark ? null : move.name === 'close the window' && below(4) === 0 ? 'go' : below(12) === 0 && !move.name.includes('discard') && !/whose (host|check)/.test(move.name) ? pick(['push', 'go'] as const) : null;
    played.push(refused ? `${move.name} (the browser refuses the next ${refused})` : move.name);
    if (refused && move.name !== 'undo') { model.refuse(refused); if (refused === 'push') browser.failNextPush(); else browser.failNextGo(); }
    else if (refused === 'go') { model.refuse('go'); browser.failNextGo(); }
    const visited = left().visit, visitBefore = model.visit(), sided = /^(late )?(side|host)(?!.*(left page|left go|activate))/.test(move.name), arrivedBefore = arrived, arrivalBefore = model.arrival();
    model.begin();
    act(() => { left().pageNavigation.requestReturn(left().url); });
    let result: ReturnType<Move['run']> | undefined;
    let threw = false;
    try { result = move.run(); } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      threw = true;
    }
    browser.flush();
    const where = `seed ${seed} at ${mode}, tabs ${mainTabs ? 'on' : 'off'}:\n${played.map((name, i) => `${i + 1}. ${name}`).join('\n')}\n`;
    try {
      const seen = observe();
      expect(seen).toEqual(expectation());
      checkSteps();
      if (result && !threw) {
        const landed = result.expected === 'landed';
        if (typeof result.made === 'boolean') expect(result.made, 'returned').toBe(landed);
        if (result.written !== undefined && (/^activate/.test(move.name) || !/scope|go |activate/.test(move.name))) expect(result.written, 'onWritten').toBe(landed ? 1 : 0);
      }
      if (move.name !== 'reload' && move.name !== 'another person') expect(visited.isCurrent(), 'the visit goes on').toBe(model.visit() === visitBefore);
      if (move.name !== 'reload') expect(arrived !== null && arrived !== arrivedBefore, 'an ordinary arrival').toBe(model.arrival() !== arrivalBefore);
      const focus = left().pageNavigation.consume(left().pathname);
      ahead = model.firstStayed() && (ahead || threw);
      if (sided && !ahead && !refused && model.firstStayed()) expect(focus, 'the focus request').toBe('return');
      trace.push({ ...seen, address: null });
    } catch (error) {
      (error as Error).message = where + (error as Error).message;
      throw error;
    }
    model.endRefusal();
    browser.clearFailures();
  }
  view.unmount();
  vi.restoreAllMocks();
  return trace;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { cleanup(); tabs = null; leave = null; arrived = null; vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

/** More of them, for a change of the rules: raise the length for one local run. A failure prints its seed, mode and moves. */
const seeds = Array.from({ length: 24 }, (_, i) => 45230 + i);
it.each(seeds)('keeps both screens, their tabs and the way back as the model says, seed %i', seed => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const mode of Object.keys(modes)) play({ seed, steps: 40, mode, mainTabs: true });
});

it.each(seeds.slice(0, 3))('does the same with and without tabs where no side screen or other tab is used, seed %i', seed => {
  const [on, off] = [true, false].map(mainTabs => play({ seed, steps: 40, mode: 'the site root', mainTabs, only: 'first' }));
  expect(on).toEqual(off);
});
