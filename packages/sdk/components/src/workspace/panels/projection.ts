import { panelOutputRef, PANEL_INSTANCES_MAX, type AnalysisSelection, type AnalysisSelectionUse, type MenuViewPanels, type PanelInstance, type PanelInstanceInput, type PanelInstanceOutput } from '@ap/contracts';
import { followInput, resolveHeldInputs, type HeldAnalysisSelection } from '@ap/kernel';
import { heldConfirmAction, heldConfirmationProblem, shownEntries, type HeldConfirmAction, type HeldConfirmProblem } from './heldConfirmation';
import {
  apply, atDepth, atRole, bare, byUser, connected, declOf, familyOf, freeId, graphOf, isAway, isRecord, isReserved, isRole, itemOf, listFollows, modeOf, notReady, pinOwner, pinsOf,
  problemOf, provides, publish, publishing, roleSlot, ruleOf, slotOf, standIn, storedPanel, withSource, without,
  type Declared, type Entries, type PanelEntry, type PanelNow, type PanelRefusal, type PanelSlotRules, type PanelState, type PanelWrite, type RevealOptions,
} from './model';

/** What a screen draws and a save writes, read from the state of `model.ts` (#4493). Pure, and it changes nothing. */

export interface OpenPanel {
  readonly slot: string;
  /** The declared key; the stored name when it is not declared; `null` for a made chart. */
  readonly panel: string | null;
  readonly instance: PanelInstance;
  readonly by: PanelEntry['by'] | 'role';
  /** What it reads now, with a follow of the reserved record pointed at the panel that publishes, else at the page value. Absent: the declared inputs. `[]`: nothing. */
  readonly reads?: readonly PanelInstanceInput[];
  readonly mode: 'follow' | 'hold' | null;
  readonly held: Readonly<Record<string, HeldAnalysisSelection>>;
  readonly item: string | null;
  readonly problem: 'unreadable' | 'missing' | 'overflow' | 'checking' | 'unconfirmed' | 'checkFailed' | null;
  /** The way out of a confirmation problem that would change something now. */
  readonly confirmAction: HeldConfirmAction | null;
  readonly index: number;
  /** The second of two in one mode. */
  readonly numbered: boolean;
  readonly pin: { readonly pinned: boolean } | null;
  readonly closable: boolean;
  /** Following does something here: it holds, or stands in for an unreadable graph. */
  readonly followable: boolean;
  readonly hideable: boolean;
  readonly reason: 'heldSource' | null;
}
/** What a connection can be set to: how the panel receives the selection, and whether it follows or holds it. */
export type ConnectionChoice = AnalysisSelectionUse | 'ignore' | 'follow' | 'hold';
/** One input of a panel as its settings show it, with what every choice stores. */
export interface PanelConnection {
  readonly key: string;
  /** What it reads. `null`: a stored input whose source is not known. */
  readonly output: Omit<PanelInstanceOutput, 'key'> | null;
  /** The slot of the panel it reads now, or would read once connected. `null`: none it can name. */
  readonly publisher: string | null;
  readonly use: AnalysisSelectionUse | 'ignore';
  readonly mode: 'follow' | 'hold';
  readonly held: AnalysisSelection | null;
  /** The exact input each choice stores, `null` to remove it. A choice that is absent cannot be made. */
  readonly to: Readonly<Partial<Record<ConnectionChoice, PanelInstanceInput | null>>>;
}
/** The panel a settings drawer edits. A fixed role reads its declaration, so it has no connections. */
export interface PanelSettings { readonly panel: PanelInstance; readonly connections: readonly PanelConnection[] }
/** What the rules do not say: how the Registry declares each input of a panel, and what the page holds for an output now. */
export interface SettingsFacts {
  readonly uses: (panel: string) => Readonly<Record<string, AnalysisSelectionUse | undefined>>;
  readonly read: (output: PanelInstanceOutput) => AnalysisSelection | null;
}
export interface PanelOffer { readonly add: PanelRefusal | null; readonly hold: boolean; readonly follow: boolean }
/** For `AnalysisSelectionInstances`: the saved instances with the panel that publishes now, and its instance id by output key. */
export interface PanelSelection {
  readonly instances: readonly PanelInstance[];
  readonly publishers: ReadonlyMap<string, string | null>;
  /** The slot of the panel that publishes what holds name. */
  readonly slot: string | null;
  /** Whether the user's panels list the fixed role of `source` too. */
  readonly stored: boolean;
}
export interface PanelProjection {
  readonly open: readonly OpenPanel[];
  /** The slots of `PanelNow.away`. */
  readonly away: readonly string[];
  readonly selection: PanelSelection;
  readonly graph: MenuViewPanels | null;
  /** Raw graph before withholding unconfirmed holds; only for saving and comparison. Same object as `graph` when nothing is withheld. */
  readonly stored: MenuViewPanels | null;
  /** Why what these panels hold cannot be saved now, over all of them. `hidden`: only panels this step does not show hold it. `action`: the way out a panel it shows offers. */
  readonly unconfirmed: { readonly problem: HeldConfirmProblem; readonly hidden: boolean; readonly action: HeldConfirmAction | null } | null;
  readonly offers: { readonly chart: PanelRefusal | null; readonly panels: Readonly<Record<string, PanelOffer>> };
  readonly reveal: { readonly panelId: string; readonly seq: number } & RevealOptions | null;
  /** Pins of panels the opened view lists as missing, and the one replace that removes them. */
  readonly pins: { readonly missing: readonly string[]; readonly write: PanelWrite | null };
}

/** The record of the role that publishes, under its own id or a free one. */
const isPublishingRole = (rules: PanelSlotRules, entry: PanelEntry) => entry.role === true || (entry.instance.id === rules.record.role?.id && isRecord(rules, entry));
/** Every input that follows a panel, with the panel that publishes it. */
const followed = (rules: PanelSlotRules) => connected(rules.panels).map(([key, { dimension, shape, from }]) => ({ output: { key, dimension, shape }, panel: from ?? rules.record.panel }));
/** Where the value of `key` is read now: from the instance that publishes it, else the page's own value, the output of no instance. A graph never holds that name. */
const sourceOf = (key: string, { publishers }: Pick<PanelSelection, 'publishers'>) => panelOutputRef(publishers.get(key) ?? '', key);
/** Whether the panel reads what the Registry declares. An empty list is «Ignore» only on a stored panel that has something to follow. */
const readsDeclared = (rules: PanelSlotRules, { instance, by, draft }: PanelEntry) => by === 'address' || (!instance.inputs.length && (draft || !byUser(rules, instance).draft));
/** What a panel with connections of its own still reads from the page: inputs the Registry declares and its rule does not connect. */
function pageReads(rules: PanelSlotRules, { instance }: PanelEntry, now: PanelNow, selection: PanelSelection): PanelInstanceInput[] {
  const panel = declOf(rules, instance);
  return Object.keys(panel && now.uses?.[panel.source] || {}).flatMap(key => {
    const rule = panel?.inputs[key];
    return (rule && rule.none !== 'page') || instance.inputs.some(input => input.key === key) ? [] : [{ key, from: sourceOf(key, selection), mode: 'follow' as const }];
  });
}
/** For a menu that only declares, whose provider lists made charts alone: what every other instance offers of an input's own key is the page value. */
export const readsPage = (open: readonly OpenPanel[]): OpenPanel[] => open.map(panel => !panel.reads ? panel : { ...panel, reads: panel.reads.map(input => {
  const dot = input.from.indexOf('.'), id = input.from.slice(0, dot), chart = open.some(({ instance }) => instance.id === id && instance.source.kind === 'chart');
  return chart || input.from.slice(dot + 1) !== input.key ? input : { ...input, from: input.from.slice(dot) };
}) });

/** `live`: an input as its reader reads it now. `hosts`: the slot that publishes each output key. */
function selectionOf(rules: PanelSlotRules, entries: Entries, now: PanelNow): PanelSelection & { readonly live: (input: PanelInstanceInput) => PanelInstanceInput; readonly hosts: ReadonlyMap<string, string | null> } {
  let list = entries.filter(({ by }) => by === 'user');
  const publishers = new Map<string, string | null>(), hosts = new Map<string, string | null>();
  for (const { output, panel } of followed(rules)) {
    const { charts: [chart], fixed, deep, slot: host } = publishing(rules, entries, panel, now);
    const found = chart ?? (fixed === undefined ? deep : list.find(({ instance }) => instance.id === fixed)?.instance ?? bare(fixed, panel));
    // A drawn chart publishes its declared output also when the one it was saved with is stale.
    const live = found && !provides(found, output) ? bare(freeId(rules, entries, found.id), panel) : found;
    if (live && !list.some(({ instance }) => instance.id === live.id)) list = [...list, { instance: live, by: 'user' }];
    if (live) list = [...publish(list, live.id, [output])];
    publishers.set(output.key, live?.id ?? null);
    hosts.set(output.key, host);
  }
  const { slot } = publishing(rules, entries, rules.record.panel, now);
  // A follow of its own key stored on the reserved record reads whichever panel publishes now. One of another key keeps the name it has.
  const records = list.filter(entry => isRecord(rules, entry) && isReserved(rules, entry.instance.id));
  const alias = (input: PanelInstanceInput) => records.some(({ instance }) => followed(rules).some(({ output }) =>
    output.key === input.key && input.from === panelOutputRef(instance.id, output.key) && instance.outputs.some(({ key }) => key === output.key) && provides(instance, output)));
  const live = (input: PanelInstanceInput): PanelInstanceInput => input.mode === 'follow' && alias(input) ? { ...input, from: sourceOf(input.key, { publishers }) } : input;
  return { instances: list.map(({ instance }) => ({ ...instance, inputs: instance.inputs.map(live) })), publishers, slot,
    stored: entries.some(entry => isPublishingRole(rules, entry)), live, hosts };
}

/** The slot that draws the panel `input` reads now (`null`: nobody), and whether the page value is what it reads. */
function publisherOf(rules: PanelSlotRules, open: readonly OpenPanel[], { live, hosts, publishers, instances }: ReturnType<typeof selectionOf>, input: PanelInstanceInput) {
  const { from } = live(input), id = from.slice(0, from.indexOf('.')), reserved = isReserved(rules, id), publishes = publishers.get(input.key) === id;
  const read = instances.find(instance => instance.id === id), fixed = !reserved && read !== undefined && declOf(rules, read)?.role === true;
  const slot = open.find(({ instance }) => instance.id === id)?.slot ?? (publishes ? hosts.get(input.key) : fixed ? declOf(rules, read)?.key : null) ?? null;
  // The output of no instance is the page's own value.
  return { slot, live: publishes || fixed || !id };
}

/** The panel of a fixed role drawn in `slot`: it reads its declaration, whatever the user's own copy of it stores. */
function fixedIn(rules: PanelSlotRules, entries: Entries, now: PanelNow, slot: string, own: PanelEntry | undefined) {
  const { panel: source, role } = rules.record;
  if (slot === role?.id) return publishing(rules, entries, source, now).fixed === undefined ? undefined : source;
  return rules.panels.find(panel => isRole(panel, now.depth)
    && (roleSlot(panel) === slot || (own?.instance.id === panel.key && declOf(rules, own.instance) === panel)))?.source;
}
/** What a settings drawer shows of the panel in `slot`, and what each of its choices stores. `null`: the rules keep no such panel. */
export function settingsOf(rules: PanelSlotRules, state: PanelState, now: PanelNow, slot: string, { uses, read }: SettingsFacts): PanelSettings | null {
  const entries = shownEntries(rules, state.entries, now.confirm);
  const target = entries.find(entry => !isRecord(rules, entry) && slotOf(rules, entry.instance) === slot);
  const fixed = fixedIn(rules, entries, now, slot, target);
  if (fixed !== undefined) return { panel: bare(slot, fixed), connections: [] };
  if (!target) return null;
  const own = declOf(rules, target.instance), name = storedPanel(target.instance), declared = name === null ? {} : uses(name);
  const list = target.draft ? listFollows(rules, entries, entries, target, now) : entries;
  const panel = list.find(({ instance }) => instance.id === target.instance.id)?.instance ?? target.instance;
  const { inputs } = panel;
  const { open } = openOf(rules, state, now);
  // An input that reads the page without a connection has a row only while it holds.
  const connectable = Object.entries(own?.inputs ?? {}).flatMap(([key, { none }]) => none === 'page' ? [] : [key]);
  const connections = [...new Set([...connectable, ...inputs.map(({ key }) => key)])].map((key): PanelConnection => {
    const input = inputs.find(other => other.key === key), rule = ruleOf(rules, own, key), usual = declared[key] ?? 'filter';
    const stored = input && list.flatMap(({ instance }) => instance.outputs.filter(output => panelOutputRef(instance.id, output.key) === input.from))[0];
    const shown = { key, use: input ? input.use ?? usual : 'ignore' as const, mode: input?.mode ?? 'follow' as const, held: input?.mode === 'hold' ? input.value : null };
    // What its rule cannot read can only go.
    if (!rule || (stored && (stored.dimension !== rule.dimension || stored.shape !== rule.shape)))
      return { ...shown, output: stored ?? null, publisher: null, to: { ignore: null } };
    const { dimension, shape, none, from } = rule, output = { key, dimension, shape };
    const [listed, id] = input ? [list, ''] : withSource(rules, list, entries, output, from ?? rules.record.panel, now);
    const next = input ?? followInput(id, key), { slot: publisher, live } = publisherOf(rules, open, selectionOf(rules, listed, now), next);
    const value = input && live ? read(output) : null;
    /** A graph counts an absent `use` as a filter, so a hold leaves it out only when that is also what the panel declares. */
    const holding = (hold: Extract<PanelInstanceInput, { mode: 'hold' }>): PanelInstanceInput => {
      const { use = usual, ...plain } = hold;
      return use === 'filter' && usual === 'filter' ? plain : { ...plain, use };
    };
    const receive = (use: AnalysisSelectionUse) => next.mode === 'hold' ? holding({ ...next, use }) : { ...next, use };
    const base = { key, from: next.from, ...(next.use && { use: next.use }) };
    return { ...shown, output: { dimension, shape }, publisher, to: {
      filter: receive('filter'), highlight: receive('highlight'),
      // Without a connection it would read the page, so nothing ignores it and following is having none.
      ...(none !== 'page' && { ignore: null }),
      ...(input && { follow: none === 'page' ? null : { ...base, mode: 'follow' as const } }),
      ...(input?.mode === 'hold' ? { hold: input } : value && { hold: holding({ ...base, mode: 'hold', value }) }),
    } };
  });
  return { panel, connections };
}

/** The panels a screen draws and where, with the graph and the selection they read. */
function openOf(rules: PanelSlotRules, state: PanelState, now: PanelNow) {
  // The only place that withholds: everything below but `stored` and the problem reads the shown entries.
  const entries = shownEntries(rules, state.entries, now.confirm);
  const { declaration } = rules;
  const { page, depth, confirm } = now;
  const stored = graphOf(rules, state, now), graph = entries === state.entries ? stored : graphOf(rules, { ...state, entries }, now);
  const raw = state.entries.map(({ instance }) => instance);
  const { live, hosts: _hosts, ...selection } = selectionOf(rules, entries, now);
  const instances = entries.map(({ instance }) => instance);
  const pins = pinsOf(rules, page);
  const open = entries.flatMap((entry, at): OpenPanel[] => {
    const { instance, by } = entry;
    const panel = declOf(rules, instance);
    const item = panel ? itemOf(panel, page) : null;
    const problem = problemOf(rules, entries, instance);
    const hidden = panel && instance.id === panel.key && (isRole(panel, depth) || (panel.address?.inherits !== undefined && item === null && !problem));
    if (isRecord(rules, entry) || hidden || isAway(panel, now)) return [];
    const family = panel ? familyOf(rules, entries, panel) : [entry];
    const index = family.indexOf(entry), modes = family.map(other => modeOf(rules, entries, other)), mode = modes[index] ?? null;
    const slot = slotOf(rules, instance);
    const named = declaration.closeSource === false && (entries.some(({ from, instance: other }) => from && other.inputs.some(({ key, mode: how }) => how === 'hold' && from[key] === slot))
      || instances.some(({ inputs }) => inputs.some(input => input.mode === 'hold' && input.from.startsWith(`${instance.id}.`))));
    const pinned = panel !== undefined && pins.includes(panel.key);
    const written = graph?.instances.find(({ id }) => id === instance.id) ?? instance;
    const baseProblem = panel?.beside !== undefined && index > 1 ? 'overflow' : problem;
    const own = raw[at];
    const unconfirmed = !baseProblem && confirm && own ? heldConfirmationProblem(rules, raw, own, confirm) : null;
    return [{
      slot, panel: panel?.key ?? storedPanel(instance), by, mode, item, index,
      instance: written, ...(!readsDeclared(rules, entry) && { reads: [...written.inputs.map(live), ...pageReads(rules, entry, now, selection)] }),
      held: resolveHeldInputs(written, instances).held,
      problem: baseProblem ?? unconfirmed,
      confirmAction: unconfirmed && confirm && own ? heldConfirmAction(rules, raw, own, confirm) : null,
      numbered: index === 1 && mode !== null && mode === modes[0],
      pin: declaration.pins !== undefined && panel && !atRole(panel, depth) && pinOwner(panel, family) === entry ? { pinned } : null,
      closable: !named && !(declaration.closePinned === false && by === 'address' && pinned && item === null), followable: mode === 'hold',
      hideable: !named, reason: named ? 'heldSource' : null,
    }];
  });
  for (const panel of rules.panels) {
    const { key, role } = panel, instance = atDepth(rules, entries, panel, now);
    if (!instance || typeof role !== 'object') continue;
    open.unshift({
      slot: role.slot, panel: key, instance,
      by: 'role', mode: 'follow', held: {}, item: itemOf(panel, page), problem: null, confirmAction: null, index: 0, numbered: false,
      pin: declaration.pins === undefined ? null : { pinned: pins.includes(key) }, closable: false, followable: false, hideable: true, reason: null,
    });
  }
  for (const panel of rules.panels) {
    const { beside } = panel;
    if (beside === undefined || !standIn(rules, state, beside)) continue;
    open.push({
      slot: beside, panel: panel.key, instance: bare(beside, panel.source), by: 'user', mode: null, held: {}, item: itemOf(panel, page), problem: 'unreadable', confirmAction: null,
      index: 1, numbered: false, pin: null, closable: true, followable: true, hideable: true, reason: null,
    });
  }
  return { open, graph, stored, selection, pins };
}

export function project(rules: PanelSlotRules, state: PanelState, now: PanelNow): PanelProjection {
  const { entries, reveal } = state;
  const { declaration } = rules;
  const { page, confirm } = now;
  const { open, graph, stored, selection, pins } = openOf(rules, state, now);
  const offer = (panel: Declared): PanelOffer => {
    const added = apply(rules, state, now, { kind: 'add', panel: panel.key });
    const family = familyOf(rules, entries, panel), modes = family.slice(0, panel.room).map(entry => modeOf(rules, entries, entry));
    const room = modes.length < panel.room, keys = Object.keys(panel.inputs), again = panel.again !== false;
    const linked = family.some(({ instance }) => instance.id === panel.key) && family.every(entry => modeOf(rules, entries, entry) === 'follow')
      && (panel.beside === undefined || !standIn(rules, state, panel.beside));
    const usable = keys.length > 0 && (panel.address?.inherits === undefined || itemOf(panel, page) !== null);
    const something = !now.hold || keys.some(key => now.hold?.[key]);
    return {
      add: 'refused' in added ? added.refused : null,
      hold: usable && something && !notReady(now, panel.key) && (again ? room || modes.some(mode => mode !== null) : linked),
      follow: usable && again && !modes.includes('follow') && (room || modes.includes('hold')),
    };
  };
  const raw = entries.map(({ instance }) => instance);
  const problems = confirm ? entries.flatMap(({ instance }) => {
    const problem = heldConfirmationProblem(rules, raw, instance, confirm);
    return problem ? [{ problem, hidden: !open.some(panel => panel.problem && panel.instance.id === instance.id) }] : [];
  }) : [];
  const unconfirmed = (['unconfirmed', 'checkFailed', 'checking'] as const).flatMap(problem => {
    const same = problems.filter(other => other.problem === problem);
    return same.length ? [{ problem, hidden: same.every(({ hidden }) => hidden), action: open.find(panel => panel.problem === problem && panel.confirmAction)?.confirmAction ?? null }] : [];
  })[0] ?? null;
  const missing = pins.filter(pin => !declaration.toleratedPins?.includes(pin) && open.some(({ panel, problem }) => problem === 'missing' && panel === pin));
  const [first] = reveal.queue;
  return {
    open, graph, stored, selection, unconfirmed,
    away: [...entries.filter(entry => !isRecord(rules, entry) && isAway(declOf(rules, entry.instance), now)).map(({ instance }) => slotOf(rules, instance)),
      ...rules.panels.filter(panel => isAway(panel, now) && atRole(panel, now.depth)).map(roleSlot)],
    offers: {
      chart: (graph?.instances.length ?? 0) >= PANEL_INSTANCES_MAX ? 'instances' : null,
      panels: Object.fromEntries(rules.panels.filter(panel => panel.role !== true).map(panel => [panel.key, offer(panel)])),
    },
    reveal: first && first.waits === undefined ? { panelId: first.slot, seq: reveal.seq, ...(first.restoreHidden && { restoreHidden: true }), ...(first.focus && { focus: true }), ...(first.exitMaximize && { exitMaximize: true }) } : null,
    pins: { missing, write: declaration.pins !== undefined && missing.length ? { patch: { [declaration.pins]: without(pins, pin => missing.includes(pin)) }, replace: true } : null },
  };
}
