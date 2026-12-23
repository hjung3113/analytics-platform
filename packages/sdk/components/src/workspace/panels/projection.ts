import { panelOutputRef, PANEL_INSTANCES_MAX, type MenuViewPanels, type PanelInstance, type PanelInstanceInput } from '@ap/contracts';
import { resolveHeldInputs, type HeldAnalysisSelection } from '@ap/kernel';
import {
  apply, atRole, bare, byUser, declOf, familyOf, freeId, graphOf, isRecord, isReserved, isRole, itemOf, listFollows, modeOf, notReady, pinOwner, pinsOf,
  place, problemOf, provides, publish, publishing, put, roleId, roleSlot, slotOf, standIn, storedPanel, withSource, without,
  type Declared, type Entries, type PanelEntry, type PanelNow, type PanelRefusal, type PanelSlotRules, type PanelState, type PanelWrite, type RevealOptions,
} from './model';

/** What a screen draws and a save writes, read from the state of `model.ts` (#4493). Pure, and it changes nothing. */

export interface OpenPanel {
  readonly slot: string;
  /** The declared key; the stored name when it is not declared; `null` for a made chart. */
  readonly panel: string | null;
  readonly instance: PanelInstance;
  readonly by: PanelEntry['by'] | 'role';
  /** What it reads now, with a follow of the reserved record pointed at the panel that publishes. Absent: the declared inputs. `[]`: nothing. */
  readonly reads?: readonly PanelInstanceInput[];
  readonly mode: 'follow' | 'hold' | null;
  readonly held: Readonly<Record<string, HeldAnalysisSelection>>;
  readonly item: string | null;
  readonly problem: 'unreadable' | 'missing' | 'overflow' | null;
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
export interface PanelSettings {
  readonly panel: PanelInstance;
  readonly value: MenuViewPanels;
  /** What a new connection of each input names, as `<instance id>.<output key>`. */
  readonly sources: Readonly<Record<string, string>>;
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
  readonly offers: { readonly chart: PanelRefusal | null; readonly panels: Readonly<Record<string, PanelOffer>> };
  readonly reveal: { readonly panelId: string; readonly seq: number } & RevealOptions | null;
  /** Pins of panels the opened view lists as missing, and the one replace that removes them. */
  readonly pins: { readonly missing: readonly string[]; readonly write: PanelWrite | null };
}

/** The record of the role that publishes, under its own id or a free one. */
const isPublishingRole = (rules: PanelSlotRules, entry: PanelEntry) => entry.role === true || (entry.instance.id === rules.record.role?.id && isRecord(rules, entry));
/** Every input a panel follows without a page value, with the panel that publishes it. */
const followed = (rules: PanelSlotRules) => rules.panels.flatMap(({ inputs }) => Object.entries(inputs).flatMap(([key, { dimension, shape, none, from }]) =>
  none === 'page' ? [] : [{ output: { key, dimension, shape }, panel: from ?? rules.record.panel }]));

function selectionOf(rules: PanelSlotRules, entries: Entries, now: PanelNow): PanelSelection & { readonly live: (input: PanelInstanceInput) => PanelInstanceInput } {
  let list = entries.filter(({ by }) => by === 'user');
  const publishers = new Map<string, string | null>();
  for (const { output, panel } of followed(rules)) {
    const { charts: [chart], fixed } = publishing(rules, entries, panel, now);
    const found = chart ?? (fixed === undefined ? undefined : list.find(({ instance }) => instance.id === fixed)?.instance ?? bare(fixed, panel));
    // A drawn chart publishes its declared output also when the one it was saved with is stale.
    const live = found && !provides(found, output) ? bare(freeId(rules, entries, found.id), panel) : found;
    if (live && !list.some(({ instance }) => instance.id === live.id)) list = [...list, { instance: live, by: 'user' }];
    if (live) list = [...publish(list, live.id, [output])];
    publishers.set(output.key, live?.id ?? null);
  }
  const { slot } = publishing(rules, entries, rules.record.panel, now);
  // A follow stored on the reserved record reads whichever panel publishes now.
  const records = list.filter(entry => isRecord(rules, entry) && isReserved(rules, entry.instance.id));
  const alias = (input: PanelInstanceInput) => records.some(({ instance }) => followed(rules).some(({ output }) =>
    input.from === panelOutputRef(instance.id, output.key) && instance.outputs.some(({ key }) => key === output.key) && provides(instance, output)));
  const live = (input: PanelInstanceInput): PanelInstanceInput => {
    const id = publishers.get(input.key);
    return input.mode === 'follow' && id && alias(input) ? { ...input, from: panelOutputRef(id, input.key) } : input;
  };
  return { instances: list.map(({ instance }) => ({ ...instance, inputs: instance.inputs.map(live) })), publishers, slot,
    stored: entries.some(entry => isPublishingRole(rules, entry)), live };
}

/** What a settings drawer edits: the panel in `slot`, with every source it can name. One the address opened has no connection of its own yet. `null`: no such panel. */
export function settingsOf(rules: PanelSlotRules, { entries }: PanelState, now: PanelNow, slot: string): PanelSettings | null {
  const role = rules.panels.find(panel => atRole(panel, now.depth) && roleSlot(panel) === slot), id = role?.key ?? slot;
  const target = entries.find(entry => slotOf(rules, entry.instance) === id || (id === rules.record.role?.id && isPublishingRole(rules, entry)));
  let list = target ? target.by === 'address' ? put(rules, entries, target, { instance: target.instance, by: 'user' }) : entries : role ? place(rules, entries, byUser(rules, bare(role.key, role.source))) : entries;
  list = list.filter(({ by }) => by === 'user');
  const sources: Record<string, string> = {};
  for (const { output, panel } of followed(rules)) {
    const [listed, source] = withSource(rules, list, entries, output, panel, now);
    list = listed;
    sources[output.key] = panelOutputRef(source, output.key);
  }
  for (const entry of list) if (entry.draft) list = listFollows(rules, list, entries, entry, now);
  const instances = list.map(({ instance }) => instance);
  const own = target?.instance.id ?? (id === rules.record.role?.id ? roleId(rules, entries, id, rules.record.panel) : id);
  const panel = instances.find(instance => instance.id === own);
  return panel ? { panel, value: { version: 1, instances }, sources } : null;
}

export function project(rules: PanelSlotRules, state: PanelState, now: PanelNow): PanelProjection {
  const { entries, reveal } = state;
  const { declaration } = rules;
  const { page, depth } = now;
  const graph = graphOf(rules, state, now);
  const { live, ...selection } = selectionOf(rules, entries, now);
  const isAway = (panel: Declared | undefined) => panel !== undefined && now.away?.includes(panel.key) === true;
  const instances = entries.map(({ instance }) => instance);
  const pins = pinsOf(rules, page);
  const open = entries.flatMap((entry): OpenPanel[] => {
    const { instance, by } = entry;
    const panel = declOf(rules, instance);
    const item = panel ? itemOf(panel, page) : null;
    const problem = problemOf(rules, entries, instance);
    const hidden = panel && instance.id === panel.key && (isRole(panel, depth) || (panel.address?.inherits !== undefined && item === null && !problem));
    if (isRecord(rules, entry) || hidden || isAway(panel)) return [];
    const family = panel ? familyOf(rules, entries, panel) : [entry];
    const index = family.indexOf(entry), modes = family.map(other => modeOf(rules, entries, other)), mode = modes[index] ?? null;
    const slot = slotOf(rules, instance);
    const named = declaration.closeSource === false && (entries.some(({ from, instance: other }) => from && other.inputs.some(({ key, mode: how }) => how === 'hold' && from[key] === slot))
      || instances.some(({ inputs }) => inputs.some(input => input.mode === 'hold' && input.from.startsWith(`${instance.id}.`))));
    const pinned = panel !== undefined && pins.includes(panel.key);
    const written = graph?.instances.find(({ id }) => id === instance.id) ?? instance;
    // An empty list is «Ignore» only on a stored panel that has something to follow.
    const declared = by === 'address' || (!instance.inputs.length && (entry.draft || !byUser(rules, instance).draft));
    return [{
      slot, panel: panel?.key ?? storedPanel(instance), by, mode, item, index,
      instance: written, ...(!declared && { reads: written.inputs.map(live) }),
      held: resolveHeldInputs(instance, instances).held,
      problem: panel?.beside !== undefined && index > 1 ? 'overflow' : problem,
      numbered: index === 1 && mode !== null && mode === modes[0],
      pin: declaration.pins !== undefined && panel && !atRole(panel, depth) && pinOwner(panel, family) === entry ? { pinned } : null,
      closable: !named && !(declaration.closePinned === false && by === 'address' && pinned && item === null), followable: mode === 'hold',
      hideable: !named, reason: named ? 'heldSource' : null,
    }];
  });
  for (const panel of rules.panels) {
    const { key, role } = panel;
    if (!atRole(panel, depth) || typeof role !== 'object' || role.slot === undefined) continue;
    open.unshift({
      slot: role.slot, panel: key, instance: entries.find(({ instance }) => instance.id === key && declOf(rules, instance) === panel)?.instance ?? bare(key, panel.source),
      by: 'role', mode: 'follow', held: {}, item: itemOf(panel, page), problem: null, index: 0, numbered: false,
      pin: declaration.pins === undefined ? null : { pinned: pins.includes(key) }, closable: false, followable: false, hideable: true, reason: null,
    });
  }
  for (const panel of rules.panels) {
    const { beside } = panel;
    if (beside === undefined || !standIn(rules, state, beside)) continue;
    open.push({
      slot: beside, panel: panel.key, instance: bare(beside, panel.source), by: 'user', mode: null, held: {}, item: itemOf(panel, page), problem: 'unreadable',
      index: 1, numbered: false, pin: null, closable: true, followable: true, hideable: true, reason: null,
    });
  }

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
  const missing = pins.filter(pin => !declaration.toleratedPins?.includes(pin) && open.some(({ panel, problem }) => problem === 'missing' && panel === pin));
  const [first] = reveal.queue;
  return {
    open, graph, selection,
    away: entries.filter(entry => !isRecord(rules, entry) && isAway(declOf(rules, entry.instance))).map(({ instance }) => slotOf(rules, instance)),
    offers: {
      chart: (graph?.instances.length ?? 0) >= PANEL_INSTANCES_MAX ? 'instances' : null,
      panels: Object.fromEntries(rules.panels.filter(panel => panel.role !== true).map(panel => [panel.key, offer(panel)])),
    },
    reveal: first ? { panelId: first.slot, seq: reveal.seq, ...(first.restoreHidden && { restoreHidden: true }), ...(first.focus && { focus: true }), ...(first.exitMaximize && { exitMaximize: true }) } : null,
    pins: { missing, write: declaration.pins !== undefined && missing.length ? { patch: { [declaration.pins]: without(pins, pin => missing.includes(pin)) }, replace: true } : null },
  };
}
