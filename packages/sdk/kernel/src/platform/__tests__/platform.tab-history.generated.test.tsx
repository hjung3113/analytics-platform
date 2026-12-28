import { useContext, useState, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createBasePathLocation, createRegistry, useUnsavedGuard } from '../../index';
import { cellOf, SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, type LeaveRequest, type PaneScreen } from '../../host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { withPersonalSettings } from '../../links/detail-expansion';
import { MainTabContext, type MainTabs } from '../contexts';
import type { SideScreen, SideScreenInput } from '../tab-stamp';
import { useMainMetadata } from '../subscriptions';
import { historyStack } from './history-stack';
import { patched, tabHistoryModel, type At, type Attempt, type Content, type Menu, type Outcome, type Side, type SideInput, type SideSlot, type TabHistoryModel } from './tab-history-model';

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
const shown: Record<string, Shown> = {};
let tabs: ReturnType<typeof useMainTab> | null = null;
let mainTabsApi: MainTabs | null = null;
let leave: LeaveRequest | null = null;
let arrived: unknown = null;
let onDiscard: () => void = () => {};
let goneDrawn = false;
/** Whether the host names the id of the first side screen or leaves it out, as the shell does. */
let namesFirst = true;
const left = () => shown.left!.platform;
const clearShown = () => { for (const key of Object.keys(shown)) delete shown[key]; };

function Probe({ at }: { at: At }) {
  const [draft, setDraft] = useState(none);
  useUnsavedGuard(draft.value !== '', { leaves: draft.watches ? 'address' : 'path', onDiscard: () => { flushSync(() => setDraft(none)); onDiscard(); } });
  shown[at] = { platform: useHostPlatform(), draft, setDraft };
  return null;
}
/** Detects a provider whose side id is absent falling back to another screen. */
function GoneProbe() {
  goneDrawn = true;
  return null;
}
/** One screen per person, tab and menu, as a shell keys it. */
function Screen({ at, tab }: { at: At; tab: string }) {
  const { user, route } = useHostPlatform();
  return <Probe key={JSON.stringify([user.id, tab, route?.menu.id])} at={at} />;
}
function Tabs() {
  const current = useMainTab();
  tabs = current;
  mainTabsApi = useContext(MainTabContext);
  const active = new Set(current.sides.map(item => item.id));
  for (const id of Object.keys(shown)) {
    if (id !== 'left' && !active.has(id)) delete shown[id];
  }
  return (
    <>
      <Screen at="left" tab={current.screenKey} />
      {current.sides.map(({ id }, index) => (
        <SideScreenProvider key={id} side={index === 0 && !namesFirst ? undefined : id} onLeave={() => {}}>
          <Screen at={id} tab={current.screenKey} />
        </SideScreenProvider>
      ))}
      <SideScreenProvider side="__gone__" onLeave={() => {}}>
        <GoneProbe />
      </SideScreenProvider>
    </>
  );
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
type SideListPair = { model: readonly SideInput[]; kernel: readonly SideScreenInput[]; label: string };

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
    clearShown();
    goneDrawn = false;
    namesFirst = seed % 2 === 0;
    return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs={mainTabs} {...host()}><Frame mainTabs={mainTabs} /></PlatformProvider></I18nProvider>);
  };
  let view = load();
  let late: Late[] = [];
  let counter = 0;
  const played: string[] = [];
  const lastMultiByTab = new Map<string, { first: Content; modelSides: readonly SideSlot[]; kernelSides: readonly SideScreen[] }>();

  // Few values, so that different moves end at the same address.
  const value = () => pick(['x', 'y', 'z']);
  const contentOf = (menu: Menu): Content => ({ menu, pairs: menu === 'board' ? []
    : menu === 'detail' ? [['returnTo', left().url]] : menu === 'hiding' ? [['q', value()], ['t', value()]] : [['q', value()]] });
  const sideFor = (menu: Menu): Side => {
    const written = below(2) === 0;
    return { menu, pairs: written ? [['q', value()]] : [], scope: null, written, settled: false };
  };
  const menusLeft = ['select', 'second', 'hiding', 'timed', 'board', 'detail'] as const;
  const menusSide = ['select', 'second', 'hiding', 'timed'] as const;
  const explicitIds = ['side', 'p1', 'p2', 'p3'] as const;
  /** Zero to three side screens for a tab write; one side screen stays common when non-empty. */
  const sideListFor = (): SideListPair => {
    const count = pick([0, 0, 0, 1, 1, 1, 1, 2, 2, 3]);
    const modelItems: SideInput[] = [];
    const kernelItems: SideScreenInput[] = [];
    for (let i = 0; i < count; i++) {
      const side = sideFor(pick(menusSide));
      const screen = screenOf(side);
      if (below(2) === 0) {
        const id = pick(explicitIds);
        modelItems.push({ id, side });
        kernelItems.push({ id, screen });
      } else {
        modelItems.push({ side });
        kernelItems.push(screen);
      }
    }
    return {
      model: modelItems,
      kernel: kernelItems,
      label: count === 0 ? 'nothing' : modelItems.map(item => `${item.id ?? 'auto'}:${item.side.menu}`).join(','),
    };
  };

  const board = () => model.shown().first.menu === 'board';
  const currentSides = () => model.shown().sides;
  const pickSideId = () => pick(currentSides()).id;
  const dirtySideIds = () => currentSides().map(slot => slot.id).filter(id => model.drafts()[id] !== undefined);
  const pickSideTarget = () => {
    const dirty = dirtySideIds();
    return dirty.length > 0 && below(2) === 0 ? pick(dirty) : pickSideId();
  };
  const otherSides = (exclude?: string) => currentSides().filter(slot => slot.id !== exclude);
  const tabOwner = () => { const { tab } = model.shown(), session = model.session(); return () => model.session() === session && model.shown().tab === tab; };
  const leftOwner = () => { const here = tabOwner(), { menu } = model.shown().first; return () => here() && model.shown().first.menu === menu; };
  const sideOwner = (id: string) => {
    const mount = model.mount(id), menu = currentSides().find(slot => slot.id === id)?.side.menu;
    return () => mount !== undefined && model.mount(id) === mount && currentSides().find(slot => slot.id === id)?.side.menu === menu;
  };
  const hasAnyDraft = () => Object.values(model.drafts()).some(Boolean);

  /** What another tab shows at the address of `first`, which does not say a page key kept out of it. */
  const atAddress = ({ menu, pairs }: Content): Content => ({ menu, pairs: menu === 'hiding' && mode !== 'short addresses' ? pairs.filter(([key]) => key !== 't') : pairs });
  /** Who may bring `tab` forward: also the shown one while its address has no menu, since its screens are not there then. */
  const awayTab = (tab: string) => { const session = model.session(); return () => model.session() === session && (model.shown().tab !== tab || board()); };
  /** Who may open `tab`: never the shown one. */
  const otherTab = (tab: string) => { const session = model.session(); return () => model.session() === session && model.shown().tab !== tab; };

  /** One write through the public or host-context API, and what the model says it should do. */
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
    sidePage(id: string, key: string, next: string, how: 'push' | 'replace', check?: Callback): Late {
      const { setPage } = shown[id]!.platform;
      return { name: `side page ${id} ${how} ${key}=${next}${check ? ` whose check ${check.name}` : ''}`,
        attempt: { owns: sideOwner(id), guarded: true, amends: true, run: check?.effect, next: () => {
          const slot = currentSides().find(item => item.id === id)!;
          return { sideChange: { kind: 'update', id, side: { ...slot.side, pairs: patched(slot.side.pairs, key, next), written: true } }, how };
        } },
        call: onWritten => setPage({ [key]: next }, { replace: how === 'replace', canWrite: check?.call, onWritten }) };
    },
    sideScope(id: string, scope: string): Late {
      const { setGlobal } = shown[id]!.platform;
      return { name: `side scope ${id} ${scope}`,
        attempt: { owns: sideOwner(id), next: () => {
          const slot = currentSides().find(item => item.id === id)!;
          return { sideChange: { kind: 'update', id, side: { ...slot.side, scope, written: true } }, how: 'push' };
        } },
        call: () => { setGlobal({ scopeId: scope }); } };
    },
    sideGo(id: string, content: Content, run?: Callback): Late {
      const { navigate } = shown[id]!.platform, here = tabOwner(), menu = currentSides().find(item => item.id === id)?.side.menu;
      return { name: `side go ${id} ${hrefOf(content)}${run ? ` whose host ${run.name}` : ''}`,
        attempt: { owns: sideOwner(id), stands: () => here() && currentSides().find(item => item.id === id)?.side.menu === menu, guarded: true, run: run?.effect,
          next: () => ({ sideChange: { kind: 'update', id, side: { ...content, scope: null, written: true, settled: false } }, how: 'push' }) },
        call: () => navigate(hrefOf(content), { run: run?.call }) };
    },
    /** Public `setSide` reaches only the first side screen. */
    host(side: Side | null, how: 'push' | 'replace'): Late {
      const { setSide } = tabs!, here = tabOwner();
      return { name: `host ${how} side ${side ? JSON.stringify(screenOf(side)) : 'closed'}`,
        attempt: { owns: () => here() && !board() && (side !== null || currentSides().length > 0), guarded: true, next: () => {
          const firstId = currentSides()[0]?.id ?? null;
          if (side === null) return { sideChange: { kind: 'remove', id: firstId ?? '' }, how };
          return { sideChange: { kind: 'insert', over: firstId, side, fallbackId: model.nextRandomId() }, opens: how === 'push', how };
        } },
        call: onWritten => setSide(side && screenOf(side), { replace: how === 'replace', onWritten }) };
    },
    /** Context-level close of any side id. */
    closeSide(id: string, how: 'push' | 'replace'): Late {
      const api = mainTabsApi!, key = tabs!.screenKey, here = tabOwner();
      return { name: `close side ${how} ${id}`,
        attempt: { owns: () => here() && !board(), guarded: true, next: () => ({ sideChange: { kind: 'remove', id }, how }) },
        call: onWritten => api.writeSide(key, { do: 'close', id }, { kind: 'navigate', replace: how === 'replace', onWritten, opens: false }) };
    },
    /** Context-level open at the end (`over: null`) or over a named id. */
    openSide(over: string | null, side: Side, how: 'push' | 'replace'): Late {
      const api = mainTabsApi!, key = tabs!.screenKey, here = tabOwner();
      return { name: `open side ${how} ${over ? `over ${over}` : 'at end'} ${JSON.stringify(screenOf(side))}`,
        attempt: { owns: () => here() && !board(), guarded: true, next: () => ({
          sideChange: { kind: 'insert', over, side, fallbackId: model.nextRandomId() },
          opens: how === 'push', how,
        }) },
        call: onWritten => api.writeSide(key, { do: 'open', over, screen: screenOf(side) }, { kind: 'navigate', replace: how === 'replace', onWritten, opens: how === 'push' }) };
    },
    activate(tab: string, content: Content | null, sideList: SideListPair, tag = ''): Late {
      const { activate } = tabs!, href = content ? hrefOf(content) : left().url, here = model.shown().first;
      return { name: `activate${tag ? ` ${tag}` : ''} ${tab} ${href} beside ${sideList.label}`,
        attempt: { owns: awayTab(tab), guarded: true, next: () => ({ first: content ?? atAddress(here), linkedFrom: content ? here : undefined, tab, sides: sideList.model, how: 'push' }) },
        call: onWritten => activate(tab, href, sideList.kernel, { onWritten }) };
    },
    /** Closing the shown tab gives its entry to another one. */
    close(tab: string, content: Content, sideList: SideListPair): Late {
      const { activate } = tabs!, linkedFrom = model.shown().first;
      return { name: `activate in place ${tab} ${hrefOf(content)} beside ${sideList.label}`,
        attempt: { owns: awayTab(tab), guarded: true, closes: true, next: () => ({ first: content, linkedFrom, tab, sides: sideList.model, how: 'replace' }) },
        call: onWritten => activate(tab, hrefOf(content), sideList.kernel, { replace: true, onWritten }) };
    },
    open(tab: string, content: Content): Late {
      const { open } = tabs!, linkedFrom = model.shown().first;
      return { name: `activate anew ${tab} ${hrefOf(content)}`,
        attempt: { owns: otherTab(tab), guarded: true, next: () => ({ first: content, linkedFrom, tab, sides: [], arrives: true, how: 'push' }) },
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
  const leftTarget = () => contentOf(pick(menusLeft.filter(menu => menu !== 'detail' || !['board', 'detail'].includes(model.shown().first.menu))));
  /** The first screen's address again. */
  const sameAgain = () => (board() ? contentOf('second') : null);
  const activation = () => writes.activate(pick(['a', 'b', 'c']), pick([sameAgain, sameAgain, () => contentOf(pick(['select', 'timed', 'board']))])(), sideListFor());
  const reorderTargets = () => [...lastMultiByTab.entries()].filter(([tab]) => tab !== model.shown().tab || board());
  const reorderActivation = () => {
    const [tab, saved] = pick(reorderTargets());
    const rotatedModel = [...saved.modelSides.slice(1), saved.modelSides[0]!];
    const rotatedKernel = [...saved.kernelSides.slice(1), saved.kernelSides[0]!];
    return writes.activate(tab, saved.first, {
      model: rotatedModel,
      kernel: rotatedKernel,
      label: rotatedModel.map(slot => `${slot.id}:${slot.side.menu}`).join(','),
    }, 'reorder');
  };

  type Effect = { name: string; effect: () => void; call: () => void };
  const effectOf = ({ name, attempt, call }: Late): Effect => ({ name, effect: () => { model.attempt(attempt); }, call: () => { call(() => {}); } });
  /** Closes a side screen in place and opens the same menu again: another screen, though a stamp may name the same menu and id. */
  function reopen(id: string): Effect {
    const { menu } = currentSides().find(slot => slot.id === id)!.side;
    const steps = [writes.closeSide(id, 'replace'), writes.openSide(null, sideFor(menu), 'replace')].map(effectOf);
    return { name: steps.map(({ name }) => name).join(', then '), effect: () => { for (const { effect } of steps) effect(); }, call: () => { for (const { call } of steps) flushSync(call); } };
  }

  /** What a host does between allowing a move and its write, or a page write in its last check. */
  function callbackOf(subjectId?: string): Callback {
    const neighbours = otherSides(subjectId);
    const nested = pick<() => Effect | null>([
      () => null,
      () => { const s = sideFor('second'); return effectOf(writes.activate('c', contentOf('second'), { model: [{ side: s }], kernel: [screenOf(s)], label: 'auto:second' })); },
      () => (board() ? null : effectOf(writes.host(sideFor(pick(menusSide)), 'push'))),
      () => (board() ? null : effectOf(writes.leftPage('q', value(), pick(['push', 'replace'])))),
      () => effectOf(writes.leftGo(contentOf(pick(['second', 'hiding'])), undefined, 'replace')),
      () => (beside() ? effectOf(writes.sidePage(pickSideId(), 'q', value(), pick(['push', 'replace']))) : null),
      () => (beside() ? reopen(subjectId ?? pickSideId()) : null),
      () => (neighbours.length > 0 ? effectOf(writes.closeSide(pick(neighbours).id, pick(['push', 'replace']))) : null),
      () => (!board() && currentSides().length < 3 ? effectOf(writes.openSide(null, sideFor(pick(menusSide)), pick(['push', 'replace']))) : null),
      () => (neighbours.length > 0 ? effectOf(writes.sidePage(pick(neighbours).id, 'q', value(), pick(['push', 'replace']))) : null),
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
  const beside = () => tabbed() && currentSides().length > 0;
  const choices: Choice[] = [
    [3, pageLeft, () => moveOf(writes.leftPage(pick(['q', 't']), value(), 'push'))],
    [2, pageLeft, () => moveOf(writes.leftPage(pick(['q', 't']), value(), 'replace', { preserve: below(2) === 0 }))],
    [5, () => model.shown().first.menu === 'select', () => moveOf(writes.leftPage('pick', value(), 'push', { select: true }))],
    [4, () => true, () => moveOf(writes.leftGo(leftTarget()))],
    [1, () => tabbed() && !hasAnyDraft(), () => moveOf(writes.leftGo(leftTarget(), callbackOf()))],
    // Keep one side screen common through the public first-slot `setSide`, alongside multi-side open/close.
    [4, () => tabbed() && !board(), () => moveOf(writes.host(sideFor(pick(menusSide)), pick(['push', 'push', 'replace'])))],
    [2, beside, () => moveOf(writes.host(null, pick(['push', 'replace'])))],
    [3, () => tabbed() && !board() && currentSides().length < 3, () => moveOf(writes.openSide(null, sideFor(pick(menusSide)), pick(['push', 'push', 'replace'])))],
    [2, beside, () => moveOf(writes.openSide(pickSideTarget(), sideFor(pick(menusSide)), pick(['push', 'replace'])))],
    [3, beside, () => moveOf(writes.closeSide(pickSideId(), pick(['push', 'replace'])))],
    [4, () => tabbed() && !board() && dirtySideIds().length > 0, () => moveOf(writes.closeSide(pick(dirtySideIds()), 'push'))],
    [4, beside, () => moveOf(writes.sidePage(pickSideId(), pick(['q', 't']), value(), 'push'))],
    [3, beside, () => moveOf(writes.sidePage(pickSideId(), pick(['q', 't']), value(), 'replace'))],
    [2, beside, () => moveOf(writes.sideScope(pickSideId(), pick(['S1', 'S2'])))],
    [3, beside, () => moveOf(writes.sideGo(pickSideId(), contentOf(pick(menusSide))))],
    [1, () => beside() && !hasAnyDraft(), () => { const id = pickSideId(); return moveOf(writes.sideGo(id, contentOf(pick(menusSide)), callbackOf(id))); }],
    [2, () => tabbed() && !board() && !hasAnyDraft(), () => moveOf(writes.leftPage('q', value(), pick(['push', 'replace']), { check: callbackOf() }))],
    [2, () => beside() && !hasAnyDraft(), () => { const id = pickSideId(); return moveOf(writes.sidePage(id, 'q', value(), pick(['push', 'replace']), callbackOf(id))); }],
    [3, tabbed, () => moveOf(activation())],
    [2, () => tabbed() && reorderTargets().length > 0, () => moveOf(reorderActivation())],
    [2, tabbed, () => moveOf(writes.close(pick(['a', 'b', 'c']), contentOf(pick(['select', 'second', 'hiding', 'timed', 'board'])), sideListFor()))],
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
      lastMultiByTab.clear();
    } })],
    [5, () => true, () => {
      const sideIds = currentSides().map(slot => slot.id);
      const at = sideIds.length > 0 ? pick(['left', ...sideIds, ...sideIds]) : 'left';
      const text = `draft ${++counter}`, watches = below(2) === 0;
      return { name: `${at} draft${watches ? ' watching the address' : ''}`, run: () => { act(() => shown[at]!.setDraft({ value: text, watches })); model.draft(at, text, watches); } };
    }],
    [2, () => !model.entry().fragment, () => ({ name: 'fragment', run: () => {
      const { href, state } = browser.stack[browser.cursor()]!;
      window.history.replaceState(state, '', `${href}#section`);
      model.fragment('#section');
    } })],
    [4, () => true, () => ({ name: 'keep a writer', run: () => {
      const id = beside() ? pickSideId() : null;
      late.push(pick<() => Late>([
        ...(pageLeft() ? [() => writes.leftPage('q', value(), 'push')] : []),
        ...(tabbed() ? [() => writes.leftGo(contentOf('second')), () => writes.host(sideFor('second'), 'push'), () => writes.openSide(null, sideFor(pick(menusSide)), 'push')] : []),
        ...(id ? [
          () => writes.sidePage(id, 'q', value(), 'push'),
          () => writes.sideGo(id, contentOf('hiding')),
          () => writes.sideScope(id, pick(['S1', 'S2'])),
          () => writes.closeSide(id, 'push'),
          () => writes.openSide(id, sideFor(pick(menusSide)), 'push'),
        ] : []),
        ...(board() && !tabbed() ? [() => writes.leftGo(contentOf('second'))] : []),
      ])());
    } })],
    [5, () => late.length, () => { const kept = pick(late); return { name: `late ${kept.name}`, run: () => make(kept) }; }],
  ];

  /** What the last screen that is asked does as it drops its input. It only writes where nobody else would be asked. */
  function discardOf(): Effect | null {
    const asked = model.held()!.blockers;
    const askedSide = asked.find(at => at !== 'left');
    const cleanNeighbours = otherSides(askedSide).filter(slot => !model.drafts()[slot.id]);
    const unaskedDraft = Object.keys(model.drafts()).some(at => model.drafts()[at] && !asked.includes(at));
    const options: (() => Effect | null)[] = [
      () => null,
      ...(cleanNeighbours.length > 0 ? [
        () => effectOf(writes.closeSide(pick(cleanNeighbours).id, 'replace')),
        () => effectOf(writes.sidePage(pick(cleanNeighbours).id, 'q', value(), 'replace')),
      ] : []),
      ...(!board() && tabbed() && currentSides().length < 3 ? [
        () => effectOf(writes.openSide(null, sideFor(pick(menusSide)), 'replace')),
      ] : []),
      ...(unaskedDraft ? [] : [
        ...(!board() ? [() => effectOf(writes.leftPage('q', value(), pick(['push', 'replace'])))] : []),
        () => effectOf(writes.leftGo(contentOf('hiding'), undefined, 'replace')),
        ...(beside() ? [
          () => effectOf(writes.sidePage(pickSideId(), 'q', value(), pick(['push', 'replace']))),
          () => reopen(askedSide && currentSides().some(slot => slot.id === askedSide) ? askedSide : pickSideId()),
        ] : []),
        ...(askedSide && currentSides().some(slot => slot.id === askedSide) ? [
          () => effectOf(writes.closeSide(askedSide, pick(['push', 'replace']))),
        ] : []),
        ...(tabbed() ? [() => effectOf(writes.activate('c', contentOf('second'), { model: [], kernel: [], label: 'nothing' }))] : []),
      ]),
    ];
    return pick(options)();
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
    [1, beside, () => moveOf(writes.sidePage(pickSideId(), 't', value(), 'replace'))],
  ];

  /** Binds any placeholder id the model minted for a Kernel-chosen random id, checking it is non-empty and new to the entry. */
  function bindNewSideIds() {
    const modelSides = model.shown().sides;
    const kernelSides = tabs?.sides ?? [];
    if (modelSides.length !== kernelSides.length) return;
    expect(new Set(kernelSides.map(({ id }) => cellOf(id))).size, 'No two side screens stand in one cell').toBe(kernelSides.length);
    const taken = new Set(modelSides.filter(slot => !model.isPendingId(slot.id)).map(slot => slot.id));
    for (let i = 0; i < modelSides.length; i++) {
      const mId = modelSides[i]!.id;
      const kId = kernelSides[i]!.id;
      if (!model.isPendingId(mId)) continue;
      expect(kId, 'Kernel-minted side id is distinct from legacy positional ids').toMatch(/^([^~]+~)?s[a-z0-9]+$/);
      expect(taken.has(kId), `Kernel-minted side id ${kId} is not already in the entry`).toBe(false);
      taken.add(kId);
      model.bindSideId(mId, kId);
    }
  }

  const observe = () => {
    const sideList = tabs?.sides ?? [];
    return {
      url: left().url.split('?')[0], q: left().pageParam('q'), t: left().pageParam('t'), pick: left().pageParam('pick'), returns: left().pageParam('returnTo'),
      period: left().global.from !== null, recorded: left().returnOrigin().recorded === true,
      address: window.location.pathname, fragment: window.location.hash, position: browser.cursor(), length: browser.stack.length,
      tab: tabs?.screenKey ?? '', window: left().settingsOpen,
      sides: sideList.map(({ id }) => {
        const p = shown[id]!.platform;
        return { id, menu: p.route?.menu.id, q: p.pageParam('q'), t: p.pageParam('t'), scope: p.global.scopeId, period: p.global.from !== null };
      }),
      drafts: Object.fromEntries([
        ['left', shown.left!.draft.value],
        ...sideList.map(({ id }) => [id, shown[id]?.draft.value ?? ''] as const),
      ]),
      asks: leave !== null,
      goneDrawn,
      firstSide: tabs === null || tabs.side === (sideList[0]?.screen ?? null),
    };
  };
  function expectation(): ReturnType<typeof observe> {
    const { first, sides, tab } = model.shown();
    const of = ({ pairs }: Content, key: string) => pairs.find(([name]) => name === key)?.[1] ?? null;
    const path = first.menu === 'board' ? '/board' : `/mars/${first.menu}`;
    return {
      url: path, q: of(first, 'q'), t: of(first, 't'), pick: of(first, 'pick'), returns: of(first, 'returnTo'), period: first.menu === 'timed', recorded: model.recorded(),
      address: base + path, fragment: model.entry().fragment, position: model.cursor(), length: model.size(),
      tab: tab === model.home() ? '' : tab, window: model.entry().window !== undefined,
      sides: sides.map(({ id, side }) => ({ id, menu: side.menu, q: of(side, 'q'), t: of(side, 't'), scope: side.scope, period: side.menu === 'timed' })),
      drafts: Object.fromEntries([
        ['left', model.drafts().left?.value ?? ''],
        ...sides.map(({ id }) => [id, model.drafts()[id]?.value ?? ''] as const),
      ]),
      asks: model.held() !== null,
      goneDrawn: false,
      firstSide: true,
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
    const visited = left().visit, visitBefore = model.visit(), sided = /^(late )?(side|host|close side|open side)(?!.*(left page|left go|activate))/.test(move.name), arrivedBefore = arrived, arrivalBefore = model.arrival();
    const prevTab = model.shown().tab, prevWho = model.who(), prevKernelSides = new Map((tabs?.sides ?? []).map(item => [item.id, item]));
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
      bindNewSideIds();
      const seen = observe();
      expect(seen).toEqual(expectation());
      if (mainTabs && move.name !== 'reload' && model.who() === prevWho && model.shown().tab === prevTab) {
        for (const item of tabs!.sides) {
          if (model.sideStayed(item.id)) {
            expect(item.screen, `unchanged side ${item.id} keeps its screen object`).toBe(prevKernelSides.get(item.id)!.screen);
          }
        }
      }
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
      if (mainTabs && !board() && model.shown().sides.length >= 2) {
        lastMultiByTab.set(model.shown().tab, { first: atAddress(model.shown().first), modelSides: model.shown().sides, kernelSides: tabs!.sides });
      }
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
afterEach(() => { cleanup(); clearShown(); tabs = null; mainTabsApi = null; leave = null; arrived = null; goneDrawn = false; vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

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
