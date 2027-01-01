/*
 * Orders of Apply and Undo that a person can make, against the rules below (#4523). A new fault becomes an event or a rule here.
 * `AP_CONDITIONS_RUNS` sets the sequences per layout and seed, `AP_CONDITIONS_RULE` checks one rule alone.
 * State       Two tabs with sides, parked bodies, two Scopes, membership filters, unsaved work and settings.
 * Menus       Reference time + applied filters; live time; Apply-mode time with/without the entry
 *             default; metric initializer; timed menu that rejects an unversioned metric.
 * Events      Apply, Undo any live notice, edit/clear one condition, Back, Forward, jump back,
 *             reveal, close or open a side, switch tabs, open/close settings, answer a held write.
 *             The published metrics are read once when the app opens, so they are a state and no event.
 *             Each action has its own React event boundary. The next action can follow in the
 *             same turn or after asynchronous settling.
 * R1 Apply    Exactly one write if the modeled recipients change, otherwise a refusal and no write.
 *             A held action has no write or callback. Settings turns a write into a replace.
 *             Compare each recipient with a second tab using its own setGlobal. Compare
 *             a parked recipient's display when its body is first revealed.
 * R2 Receipt  The accepted after equals the settled address. No later default rewrite for that
 *             applied address, including on reveal.
 * R3 Undo     Same tab and all receipt places equal after by value => one write restoring before.
 *             Any mismatch => refusal and no write. A consumed notice goes away; an older
 *             unconsumed notice may work again when its after is shown again.
 * R4 History  Traversal restores the recorded addresses. A published version can initialize
 *             an independent ID-only arrival. Undo uses R3 at the destination.
 * R5 Edits    An event may change only its named places and values, plus contract-owned effects
 *             (declared resets, navigation, a version filled in by a screen's own arrival).
 */
import fc from 'fast-check';
import { act } from '@testing-library/react';
import { House } from 'lucide-react';
import { isDeepStrictEqual } from 'node:util';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { buildQuery, contextCapabilities, emptyGlobal, groupId, parseQuery, spaceId, type GlobalContext, type Pair, sameGlobal } from '@ap/contracts';
import { createRegistry, pathFor, type PlatformLocation } from '../../index';
import { applyConditions, conditionsPatch, restoreConditions, type ConditionsSource, type LeaveRequest, type PaneScreen, type Place, type WrittenCondition } from '../../host';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';
import type { MenuEntry, PlatformMenuEntry } from '../../registry/registry';
import { mountConditions } from './conditions-test-harness';
import { historyStack } from './history-stack';

const places = ['main', 'side:left', 'side:right'] as const satisfies readonly Place[];
const label = (name: string) => ({ en: name, ko: name });
const menu = (id: string, overrides: Partial<PlatformMenuEntry> = {}): PlatformMenuEntry => ({
  id, path: `/mars/${id}`, label: label(id), description: label(''), group: groupId('g'), icon: House,
  permission: 'platform:view', requiresScope: false, pageType: 'overview',
  context: contextCapabilities({ time: 'apply', lot: 'apply', metric: 'apply' }),
  defaultPeriodHours: 1, pageKeys: ['page', 'kept', 'secret'], hiddenPageKeys: ['secret'], contextResetKeys: ['page'],
  features: { board: true, export: false, compare: false, annotate: false, savedView: false },
  ...overrides,
});
const reference = menu('reference', {
  primary: true, defaultPeriodHours: undefined, context: contextCapabilities({ time: 'reference', lot: 'apply' }),
});
const live = menu('live');
const draft = menu('draft', { query: { mode: 'apply' } });
const legacy = menu('legacy', { query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true } });
const bare = menu('bare', { query: { mode: 'apply', autoApplyDefault: true } });
const metric = menu('metric', {
  context: contextCapabilities({ time: 'reference', metric: 'apply', lot: 'apply' }),
  initializesMetric: true, defaultPeriodHours: undefined,
});
const timedMetric = menu('timed-metric', { initializesMetric: true });
const groups = menu('groups', { path: '/mars/groups/:id', context: contextCapabilities({ time: 'apply', prcGroup: 'reference' }) });
const conditions = menu('conditions', { context: contextCapabilities({ time: 'apply', condition: 'apply' }) });
const equipmentAxes = [{ id: 'team', label: label('Team'), membershipHistory: true }];
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: reference.id })],
  groups: [{ id: groupId('g'), space: spaceId('mars'), label: label('G'), icon: House }],
  menus: [reference, live, draft, legacy, bare, metric, timedMetric, groups, conditions],
});

const firstPeriod = { from: '2026-09-01T00:00:00', to: '2026-09-10T00:00:00' };
const secondPeriod = { from: '2026-09-11T00:00:00', to: '2026-09-20T00:00:00' };
const anchor = '2026-09-26T09:00:00';
const defaultPeriod = { from: '2026-09-26T08:00:00', to: anchor };
const session = testSession(['platform:view']);
const oracleSession = testSession(['platform:view'], { user: { id: 'oracle' } });
const publishedMetric = { metricId: 'cycle', publishedVersion: '3' };

function screen(menu: MenuEntry, patch: Partial<GlobalContext>, page = false): PaneScreen {
  return {
    menuId: menu.id, params: menu.id === 'groups' ? { id: 'first' } : {},
    query: buildQuery({ ...emptyGlobal, scopeId: 'S1', ...patch }, page ? [['kept', '1'], ['page', '2'], ['secret', 'hidden']] : []),
  };
}

const referenceScreen = screen(reference, { lotIds: ['L1'] });
const liveScreen = screen(live, firstPeriod, true);
const unpublished = screen(metric, { metricId: 'cycle' });
const membershipScreen = screen(conditions, { ...firstPeriod, condition: { team: ['T'] } });
const groupScreen = screen(groups, { ...secondPeriod, prcGroups: ['G'], membershipBasis: 'asOf' }, true);
const fixtures = [
  { name: 'live time beside source', main: referenceScreen, left: liveScreen, right: screen(live, secondPeriod, true) },
  { name: 'live time first', main: liveScreen, left: referenceScreen, right: screen(live, secondPeriod, true) },
  { name: 'apply time', main: screen(legacy, firstPeriod), left: referenceScreen, right: screen(draft, secondPeriod) },
  { name: 'apply time on bare entry', main: screen(reference, {}), left: screen(bare, firstPeriod), right: screen(legacy, secondPeriod) },
  { name: 'unpublished metric', main: unpublished, left: liveScreen, right: screen(timedMetric, secondPeriod), parkRight: false },
  { name: 'published metric', main: unpublished, left: liveScreen, right: screen(timedMetric, secondPeriod), published: true },
  { name: 'membership conflict', main: membershipScreen, left: groupScreen, right: { ...liveScreen, carried: { menuId: live.id, before: secondPeriod } } },
  { name: 'parked unpublished metric', main: unpublished, left: liveScreen, right: screen(timedMetric, secondPeriod), parkRight: true },
];

const href = ({ menuId, params, query }: PaneScreen) => pathFor(registry.menuById(menuId), params) + query;
type Sides = ReturnType<ReturnType<typeof mountConditions>['tabs']>['sides'];
type Scene = { tab: string; main: PaneScreen; sides: Sides };
type Mounted = ReturnType<typeof mountConditions>;
function scene(view: Mounted): Scene {
  const main = view.hosts.get('main')!;
  const query = main.appliedUrl.slice(main.pathname.length);
  const { tab, sides } = view.tabs();
  for (const { id, screen } of sides) {
    const side = view.hosts.get(`side:${id}`);
    if (!side) continue;
    expect(side.route?.menu.id, `shown menu at ${id}`).toBe(screen.menuId);
    expect(side.route?.params).toEqual(screen.params);
    const shown = side.appliedUrl.slice(side.pathname.length);
    expect(identity({ ...screen, query: shown }), `shown address at ${id}`).toEqual(identity(screen));
  }
  return { tab, main: { menuId: main.route!.menu.id, params: main.route!.params, query }, sides };
}
function at({ main, sides }: Scene, place: Place) {
  return place === 'main' ? main : sides.find(({ id }) => place === `side:${id}`)?.screen;
}
const read = (pane: PaneScreen) => parseQuery(pane.query, registry.menuById(pane.menuId).pageKeys);

function keyed(pairs: readonly Pair[]) {
  return [...pairs].sort(([a], [b]) => a.localeCompare(b));
}

function identity(pane: PaneScreen) {
  const parsed = read(pane);
  const hidden = registry.menuById(pane.menuId).hiddenPageKeys ?? [];
  return {
    menu: pane.menuId, params: pane.params, global: parsed.global,
    page: keyed(parsed.page.filter(([key]) => !hidden.includes(key))),
    hidden: keyed(parsed.page.filter(([key]) => hidden.includes(key))),
    extras: keyed(parsed.extras), carried: pane.carried,
  };
}

function sameScreen(a: PaneScreen | undefined, b: PaneScreen | undefined) {
  return a && b ? isDeepStrictEqual(identity(a), identity(b)) : a === b;
}

function receiptScreen(item: WrittenCondition, when: 'before' | 'after'): PaneScreen {
  if (item.place !== 'main') return item[when];
  const { pathname, query, hidden } = item[when];
  const route = registry.matchRoute(pathname)!;
  const pairs = new URLSearchParams(query);
  for (const [key, value] of hidden) pairs.append(key, value);
  return { menuId: route.menu.id, params: route.params, query: '?' + pairs.toString() };
}

function copySource(view: Mounted, place: Place): ConditionsSource {
  if (place === 'main') return { place, url: view.hosts.get('main')!.appliedUrl, first: view.tabs().first };
  return { place, screen: view.tabs().sides.find(side => `side:${side.id}` === place)!.screen };
}

function memoryLocation(start: string): PlatformLocation {
  let url = start;
  let state: unknown;
  return {
    read: () => url, readState: () => state,
    push: (next, nextState) => { url = next; state = nextState; },
    replace: (next, options) => { url = next; state = options?.state; },
    href: next => next, absoluteUrl: next => new URL(next, 'https://example.test').href,
  };
}

type Rule = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';
const patches = {
  'first period': firstPeriod,
  'second period': secondPeriod,
  'default period': defaultPeriod,
  lot: { lotIds: ['L2'] },
  'clear lot': { lotIds: null },
  'Scope S1': { scopeId: 'S1' },
  'Scope S2': { scopeId: 'S2' },
  'current group': { prcGroups: ['G2'], membershipBasis: null },
  'historical group': { prcGroups: ['G2'], membershipBasis: 'asOf' },
  'current condition': { condition: { team: ['T2'] }, membershipBasis: null },
  'historical condition': { condition: { team: ['T2'] }, membershipBasis: 'asOf' },
} satisfies Record<string, Partial<GlobalContext>>;
type Edit = keyof typeof patches;

const placeArb = fc.constantFrom(...places);
const parkedArb = fc.constantFrom(null, places[1], places[2]);
const chooses = fc.nat({ max: 17 });
const events = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('Apply' as const), place: placeArb }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('Undo' as const), notice: chooses }) },
  { weight: 4, arbitrary: fc.record({
    kind: fc.constant('edit' as const), place: placeArb,
    edit: fc.constantFrom(...Object.keys(patches) as Edit[]),
  }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constantFrom('Back', 'Forward', 'jump' as const), distance: fc.integer({ min: 2, max: 4 }) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('reveal' as const), place: fc.constantFrom(places[1], places[2]) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('close' as const), place: fc.constantFrom(places[1], places[2]) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('switch' as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constantFrom('page', 'dirty' as const), place: placeArb }) },
  { weight: 2, arbitrary: fc.constantFrom({ kind: 'confirm' } as const, { kind: 'cancel' } as const, { kind: 'settings' } as const, { kind: 'open' } as const) },
);
type Generated<A> = A extends fc.Arbitrary<infer Value> ? Value : never;
type Event = Generated<typeof events>;
const sequence = fc.array(fc.tuple(events, fc.boolean()), { minLength: 1, maxLength: 18 });

type Notice = {
  tab: string;
  written: readonly WrittenCondition[];
  expected: readonly { place: Place; before: PaneScreen; after: PaneScreen }[];
  act: ReturnType<Mounted['tabs']>['act'];
};
type ModelScene = Scene & { mainStep: symbol; window: boolean; paired: boolean; marked?: boolean };

/* The source's fixture capabilities, expressed in terms of fields supplied to another screen. */
const always = {
  reference: ['lotIds'], live: ['lotIds'], draft: ['lotIds'], legacy: ['lotIds'],
  bare: ['lotIds'], metric: ['lotIds'], 'timed-metric': ['lotIds'],
  groups: [], conditions: ['condition'],
} as const satisfies Record<string, readonly (keyof GlobalContext)[]>;
const metricMenus = ['live', 'draft', 'legacy', 'bare', 'metric', 'timed-metric'];

function given(source: PaneScreen): Partial<GlobalContext> {
  const g = read(source).global;
  const fields: (keyof GlobalContext)[] = [...always[source.menuId as keyof typeof always]];
  if (g.scopeId) fields.push('scopeId');
  if (g.from && g.to) fields.push('from', 'to');
  if (g.metricId && g.metricVersion && metricMenus.includes(source.menuId)) fields.push('metricId', 'metricVersion');
  if (source.menuId === 'groups' && g.prcGroups !== null) fields.push('prcGroups');
  if ((fields.includes('condition') && g.condition) || (fields.includes('prcGroups') && g.prcGroups)) fields.push('membershipBasis');
  return Object.fromEntries(fields.map(field => [field, g[field]]));
}

function replacement(before: PaneScreen, patch: Partial<GlobalContext>, transfer = false) {
  const { global, page, extras } = read(before);
  const siteReset = patch.scopeId && patch.scopeId !== global.scopeId ? {
    roomNames: null, lineNames: null, prcGroups: null, condition: null, selection: null,
    lotIds: null, recipeIds: null, ppid: null, membershipBasis: null,
  } : {};
  const kept = { ...global, ...siteReset };
  const next = { ...kept, ...patch };
  if (transfer) {
    const incoming = !!patch.prcGroups?.length || !!patch.condition;
    const holding = (!!kept.prcGroups?.length && patch.prcGroups === undefined)
      || (!!kept.condition && patch.condition === undefined);
    if (incoming && holding && (patch.membershipBasis ?? null) !== kept.membershipBasis) return before;
    next.membershipBasis = incoming ? patch.membershipBasis ?? null : holding ? kept.membershipBasis : null;
  } else if (next.prcGroups === null && next.condition === null) next.membershipBasis = null;
  if (sameGlobal(next, global)) return before;
  const result = { ...before, query: buildQuery(next, page.filter(([key]) => key !== 'page'), extras) };
  if (next.from !== global.from || next.to !== global.to) delete result.carried;
  return result;
}

function pageEdit(before: PaneScreen, key: string, value: string) {
  const { global, page, extras } = read(before);
  return { ...before, query: buildQuery(global, [...page.filter(([name]) => name !== key), [key, value]], extras) };
}

function amended<T extends Scene>(before: T, place: Place, screen: PaneScreen): T {
  return place === 'main' ? { ...before, main: screen }
    : { ...before, sides: before.sides.map(side => place === `side:${side.id}` ? { ...side, screen } : side) };
}

function withPlainScreens(before: Scene, parked: ReadonlySet<Place>, adapter: ReturnType<typeof testAdapter>, compare: (plain: Mounted) => void) {
  const plain = mountConditions({
    adapter: testAdapter({ ...adapter, session: () => oracleSession }),
    registry, equipmentAxes, parked, location: memoryLocation(href(before.main)),
  });
  try {
    act(() => {
      const tabs = plain.tabs();
      tabs.open(tabs.tab === 'plain' ? 'plain-next' : 'plain', href(before.main), { side: before.sides });
    });
    compare(plain);
  } finally {
    plain.unmount();
  }
}

async function play(fixture: typeof fixtures[number], initiallyParked: Generated<typeof parkedArb>, steps: Generated<typeof sequence>) {
  const hidden = fixture.parkRight === true ? 'side:right' : fixture.parkRight === false ? null : initiallyParked;
  const parked = new Set<Place>(hidden ? [hidden] : []);
  const mainStart = href(fixture.main);
  const history = historyStack(mainStart, null);
  const adapter = testAdapter({
    session: () => session, defaultRangeTo: () => anchor,
    publishedMetrics: () => fixture.published ? [publishedMetric] : [],
  });
  const view = mountConditions({ adapter, registry, parked, equipmentAxes });
  const notices: Notice[] = [];
  const lastShown = new Map<string, ModelScene>();
  const initialize = (pane: PaneScreen): PaneScreen => {
    const { global, page, extras } = read(pane);
    return fixture.published && pane.menuId === 'metric' && global.metricId === 'cycle' && !global.metricVersion
      ? { ...pane, query: buildQuery({ ...global, metricVersion: '3' }, page, extras) }
      : pane;
  };
  const only = process.env.AP_CONDITIONS_RULE;
  const check = (rule: Rule, holds: boolean, detail: string) => {
    if (!holds && (!only || only === rule)) throw new Error(`${rule} ${detail}`);
  };
  const compare = (rule: Rule, expected: ModelScene, event: string) => {
    const shown = scene(view);
    check(rule, shown.tab === expected.tab && view.hosts.get('main')!.settingsOpen === expected.window,
      `${event}: expected tab ${expected.tab} window=${expected.window}, got tab ${shown.tab} window=${view.hosts.get('main')!.settingsOpen}`);
    check(rule, isDeepStrictEqual(shown.sides.map(side => side.id), expected.sides.map(side => side.id)), `${event}: side identities changed`);
    for (const place of ['main', ...expected.sides.map(({ id }) => `side:${id}` as const)] as const) {
      check(rule, sameScreen(at(shown, place), at(expected, place)), `${event} at ${place}: expected ${at(expected, place)?.query}, got ${at(shown, place)?.query}`);
    }
  };

  try {
    const first: ModelScene = {
      tab: 'under-test', main: initialize(fixture.main),
      sides: [{ id: 'left', screen: fixture.left }, { id: 'right', screen: fixture.right }],
      mainStep: Symbol(), window: false, paired: false,
    };
    act(() => { view.tabs().open(first.tab, mainStart, { side: first.sides }); });
    compare('R4', first, 'layout entry');
    const firstEntry = history.cursor();
    const entries = new Map([[firstEntry, first]]);
    let cursor = firstEntry;
    lastShown.set(first.tab, first);
    let guard: Place | undefined;
    let discard: (() => void) | undefined;
    let held: {
      request: LeaveRequest;
      resolve: () => { next: ModelScene; materialized?: ModelScene };
      checkCancel: () => void;
    } | undefined;

    function step(event: Event) {
      const before = entries.get(cursor)!;
      const tabs = view.tabs();
      const firstCall = history.calls.length;
      let expected = before;
      let rule: Rule = 'R5';
      let writes: ('push' | 'replace' | 'go')[] = [];
      let destination = cursor;
      const write = (next: ModelScene, how: 'push' | 'replace' = before.window ? 'replace' : 'push') => {
        expected = {
          ...next,
          mainStep: next.tab !== before.tab || !sameScreen(next.main, before.main) ? Symbol() : next.mainStep,
          paired: how === 'push' && !next.window ? false : next.paired,
        };
        writes.push(how);
        if (how === 'push') destination++;
      };
      const allPlaces: Place[] = ['main', ...before.sides.map(({ id }) => `side:${id}` as const)];
      if (held && event.kind !== 'confirm' && event.kind !== 'cancel') return;
      if (guard && !held && !['Apply', 'Undo', 'dirty'].includes(event.kind)) return;

      const sameAddresses = (a: Scene, b: Scene) => a.tab === b.tab
        && isDeepStrictEqual(a.sides.map(side => side.id), b.sides.map(side => side.id))
        && ['main' as const, ...a.sides.map(({ id }) => `side:${id}` as const)].every(place => sameScreen(at(a, place), at(b, place)));
      const traverse = (delta: number) => {
        const entry = entries.get(cursor + delta)!;
        destination = cursor + delta;
        const paired = before.paired && delta === (before.window ? -1 : 1);
        if (paired ? before.mainStep !== entry.mainStep || !sameAddresses(before, entry) : entry.marked) writes.push('replace');
        expected = paired ? { ...before, window: entry.window, marked: entry.window } : { ...entry, paired: false, marked: false };
      };

      function doConditions(kind: 'Apply' | 'Undo', apply: () => boolean, plan: (live: ModelScene) => Notice['expected'], owns: boolean, result: () => { written: number; refused: number }, receive: (expected: Notice['expected']) => void) {
        rule = kind === 'Apply' ? 'R1' : 'R3';
        const changes = plan(before);
        const changesScope = changes.some(change => read(change.before).global.scopeId !== read(change.after).global.scopeId);
        const waits = !!guard && !changesScope && changes.some(change => change.place === guard);
        const accepted = apply();
        const finish = (live: ModelScene, edits: Notice['expected'], immediate: boolean) => {
          const { written, refused } = result();
          check(rule, (immediate ? accepted === (edits.length > 0) : !accepted)
            && written === edits.length && (owns ? refused === Number(edits.length === 0) : refused <= 1),
            `${kind} accepted=${accepted}, receipt places=${written}, refusals=${refused}, expected edits=${edits.length}`);
          if (edits.length) {
            write(edits.reduce((scene, edit) => amended(scene, edit.place, edit.after), live));
            receive(edits);
          }
        };
        if (!waits) {
          finish(before, changes, true);
          return;
        }
        const request = view.leave();
        check(rule, !accepted && !!request && result().written === 0 && result().refused === 0, `${kind} was not held without callbacks`);
        if (!request) return;
        const materializing = kind === 'Apply' ? changes.find(change => change.place.startsWith('side:') && !parked.has(change.place)) : undefined;
        let live = before;
        if (materializing) {
          const { place } = materializing;
          const revised = pageEdit(materializing.before, 'kept', 'materialized');
          if (!sameScreen(revised, materializing.before)) {
            discard = () => {
              view.tabPort().writeSide(tabs.screenKey, { do: 'edit', id: place.slice(5), screen: revised }, { kind: 'materialize', replace: true });
            };
            live = amended(before, place, revised);
          }
        }
        held = { request, checkCancel: () => {
          check(rule, result().written === 0 && result().refused === 0, `${kind} called back after cancel`);
        }, resolve: () => {
          const edits = plan(live);
          const { written, refused } = result();
          check(rule, written === edits.length && refused === Number(!edits.length), `held ${kind} completed with ${written} receipt places and ${refused} refusals`);
          if (edits.length) receive(edits);
          return {
            next: edits.reduce((scene, edit) => amended(scene, edit.place, edit.after), live),
            ...(live !== before && { materialized: live }),
          };
        } };
      }

      switch (event.kind) {
        case 'Apply': {
          const source = view.hosts.get(event.place);
          const sourceBefore = at(before, event.place);
          if (!source?.route || source.contractError || !sourceBefore) return;
          const recipients = allPlaces.filter(place => place !== event.place);
          if (!recipients.length) return;
          const patch = given(sourceBefore);
          const plan = (live: ModelScene) => recipients.flatMap(place => {
            const prior = at(live, place)!;
            const after = replacement(prior, patch, true);
            return sameScreen(prior, after) ? [] : [{ place, before: prior, after }];
          });
          let refused = 0;
          let written: readonly WrittenCondition[] = [];
          const run = () => {
            let accepted = false;
            act(() => { accepted = tabs.act(applyConditions({
              from: copySource(view, event.place), to: recipients, global: conditionsPatch(source.route!.menu, source.global),
            }, { onWritten: result => { written = result; }, onRefused: () => { refused++; } })); });
            return accepted;
          };
          doConditions('Apply', run, plan, true, () => ({ written: written.length, refused }), edits => {
            check('R2', written.length === edits.length && edits.every((edit, i) =>
              written[i]?.place === edit.place && sameScreen(receiptScreen(written[i], 'before'), edit.before)
              && sameScreen(receiptScreen(written[i], 'after'), edit.after)), 'receipt differs from the predicted before or after');
            const mounted = edits.filter(({ place }) => !parked.has(place));
            if (mounted.length) withPlainScreens(edits.reduce((scene, edit) => amended(scene, edit.place, edit.before), before), parked, adapter, plain => {
              for (const { place, after } of mounted) {
                act(() => { plain.hosts.get(place)!.setGlobal({ ...patch, membershipBasis: read(after).global.membershipBasis }); });
                check('R1', sameScreen(at(scene(plain), place), after), `plain setGlobal at ${place} differs from the model`);
              }
            });
            notices.push({ tab: before.tab, written, expected: edits, act: tabs.act });
          });
          break;
        }
        case 'Undo': {
          if (!notices.length) return;
          const [notice] = notices.splice(event.notice % notices.length, 1);
          if (!notice) return;
          const owns = before.tab === notice.tab;
          const plan = (live: ModelScene) => owns && notice.expected.every(edit => sameScreen(at(live, edit.place), edit.after))
            ? notice.expected.map(edit => ({ place: edit.place, before: edit.after, after: edit.before })) : [];
          let written = 0;
          let refused = 0;
          doConditions('Undo', () => {
            let accepted = false;
            act(() => {
              accepted = notice.act(restoreConditions(notice.written, { onWritten: () => { written = notice.written.length; }, onRefused: () => { refused++; } }));
            });
            return accepted;
          }, plan, owns, () => ({ written, refused }), () => {});
          break;
        }
        case 'confirm':
        case 'cancel': {
          if (!held) return;
          const pending = held;
          held = undefined;
          act(() => { pending.request[event.kind](); });
          if (event.kind === 'confirm') {
            const resolved = pending.resolve();
            if (resolved.materialized) {
              writes.push('replace');
              entries.set(cursor, resolved.materialized);
            }
            if (resolved.next !== (resolved.materialized ?? before)) write(resolved.next);
            else expected = resolved.next;
            guard = undefined;
            view.draw(parked);
          } else pending.checkCancel();
          discard = undefined;
          break;
        }
        case 'dirty':
          if (!view.hosts.has(event.place)) return;
          guard = guard === event.place ? undefined : event.place;
          view.draw(parked, guard && { place: guard, onDiscard: () => discard?.() });
          break;
        case 'edit':
        case 'page': {
          const host = view.hosts.get(event.place);
          const prior = at(before, event.place);
          if (!host?.route || host.contractError || !prior) return;
          const patch = event.kind === 'edit' ? patches[event.edit] : null;
          if (patch && (('from' in patch && host.route.menu.context.time !== 'apply')
            || ('lotIds' in patch && host.route.menu.context.lot !== 'apply'))) return;
          const next = patch ? replacement(prior, patch) : pageEdit(prior, 'kept', 'edited');
          act(() => { if (patch) host.setGlobal(patch); else host.setPage({ kept: 'edited' }); });
          if (!sameScreen(prior, next)) write(amended(before, event.place, next));
          break;
        }
        case 'Back':
        case 'Forward':
        case 'jump': {
          const delta = event.kind === 'Back' ? -1 : event.kind === 'Forward' ? 1 : -event.distance;
          const entry = entries.get(cursor + delta);
          if (!entry) return;
          rule = 'R4';
          traverse(delta);
          history.pop(delta);
          break;
        }
        case 'settings':
          act(() => { view.hosts.get('main')!.setSettingsOpen(!before.window); });
          if (!before.window) write({ ...before, window: true, paired: true, marked: true }, 'push');
          else if (before.paired) {
            writes.push('go');
            traverse(-1);
            history.flush();
          } else write({ ...before, window: false, paired: false, marked: false }, 'replace');
          break;
        case 'close':
          if (!at(before, event.place)) return;
          act(() => { tabs.closeSide(event.place.slice(5)); });
          write({ ...before, sides: before.sides.filter(side => `side:${side.id}` !== event.place) });
          break;
        case 'open': {
          if (before.sides.length >= 2) return;
          const opened = { ...groupScreen, params: { id: 'reopened' } };
          act(() => { view.tabPort().writeSide(tabs.screenKey, { do: 'open', over: null, screen: opened }, { kind: 'navigate', opens: true }); });
          const ids = new Set(before.sides.map(side => side.id));
          const created = view.tabs().sides.find(side => !ids.has(side.id));
          check('R5', !!created, 'opening a side did not allocate a new screen ID');
          if (created) write({ ...before, sides: [...before.sides, { id: created.id, screen: opened }] });
          break;
        }
        case 'switch': {
          const tab = before.tab === 'under-test' ? 'other' : 'under-test';
          const prior = lastShown.get(tab);
          const next = prior ?? { ...first, tab, main: referenceScreen };
          act(() => {
            if (prior) tabs.activate(tab, href(next.main), next.sides);
            else tabs.open(tab, href(next.main), { side: next.sides });
          });
          write({ ...next, window: false, paired: false, marked: false }, 'push');
          break;
        }
        case 'reveal': {
          if (!at(before, event.place) || !parked.has(event.place)) return;
          withPlainScreens(before, parked, adapter, plain => {
            parked.delete(event.place);
            view.draw();
            plain.draw();
            check('R2', plain.hosts.has(event.place) && view.hosts.has(event.place)
              && sameScreen(at(scene(view), event.place), at(scene(plain), event.place)), `first draw changed ${event.place}`);
          });
          rule = 'R2';
          break;
        }
      }

      const verify = () => {
        check(rule, isDeepStrictEqual(history.calls.slice(firstCall).map(([kind]) => kind), writes)
          && history.cursor() === destination, `${event.kind}: expected history ${writes}, got ${history.calls.slice(firstCall).map(([kind]) => kind)}`);
        compare(rule, expected, event.kind);
        if (writes.includes('push')) for (const id of entries.keys()) if (id >= destination) entries.delete(id);
        entries.set(destination, expected);
        cursor = destination;
        lastShown.set(expected.tab, expected);
      };
      return verify;
    }

    for (const [event, wait] of steps) {
      const verify = step(event);
      if (wait) await act(async () => {});
      verify?.();
    }
  } finally {
    view.unmount();
    vi.restoreAllMocks();
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const seeds = [4523, 190, 63];
const numRuns = Number(process.env.AP_CONDITIONS_RUNS ?? 12);
const cases = fixtures.flatMap(fixture => seeds.map(seed => ({ fixture, name: fixture.name, seed })));
const orders: Event[][] = [
  [{ kind: 'Apply', place: 'main' }, { kind: 'page', place: 'side:left' }, { kind: 'Undo', notice: 0 }],
  [{ kind: 'dirty', place: 'side:left' }, { kind: 'Apply', place: 'main' }, { kind: 'confirm' }],
  [{ kind: 'Apply', place: 'main' }, { kind: 'dirty', place: 'side:left' }, { kind: 'Undo', notice: 0 }, { kind: 'cancel' }],
  [{ kind: 'Apply', place: 'main' }, { kind: 'dirty', place: 'side:left' }, { kind: 'Undo', notice: 0 }, { kind: 'confirm' }],
  [{ kind: 'settings' }, { kind: 'Apply', place: 'main' }, { kind: 'Undo', notice: 0 }, { kind: 'settings' }],
  [{ kind: 'close', place: 'side:left' }, { kind: 'open' }, { kind: 'switch' }, { kind: 'Back', distance: 2 }],
];
it.each(cases)('Apply/Undo history sequences with $name (seed $seed)', async ({ fixture, seed }) => {
  const examples: [Generated<typeof parkedArb>, Generated<typeof sequence>][] = [];
  if (seed === 4523 && fixture.name === 'live time beside source') {
    examples.push(...orders.map((order): typeof examples[number] => [null, order.map(event => [event, false])]));
    examples.push(['side:left', [
      [{ kind: 'Apply', place: 'main' }, false],
      [{ kind: 'reveal', place: 'side:left' }, false],
      [{ kind: 'Undo', notice: 0 }, false],
    ]]);
  }
  if (seed === 4523 && fixture.name === 'membership conflict') {
    examples.push([null, [
      [{ kind: 'Apply', place: 'main' }, false],
      [{ kind: 'Apply', place: 'side:left' }, false],
      [{ kind: 'edit', place: 'side:left', edit: 'Scope S2' }, false],
      [{ kind: 'edit', place: 'side:left', edit: 'historical group' }, false],
      [{ kind: 'Apply', place: 'main' }, false],
    ]]);
  }
  await fc.assert(fc.asyncProperty(parkedArb, sequence, async (parked, steps) => {
    localStorage.clear();
    sessionStorage.clear();
    sessionStorage.setItem(`platform:tab:${session.user.id}`, 'setup');
    await play(fixture, parked, steps);
  }), { seed, numRuns, examples, includeErrorInReport: true });
}, 120_000);
