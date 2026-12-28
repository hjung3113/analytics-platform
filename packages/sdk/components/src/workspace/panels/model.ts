import {
  heldSelectionProblem, invalidMenuViewPanels, panelOutputRef, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX, sameChartConfig,
  type AnalysisSelection, type MenuViewPanels, type PanelInstance, type PanelInstanceInput, type PanelInstanceOutput,
} from '@ap/contracts';
import { followInput, followInstead, freePanelId, holdInput, holdsSelection, resolveHeldInputs, type HeldAnalysisSelection, type SavedViewPanelsOutcome, type UnsavedPanels } from '@ap/kernel';
import type { SelectionConfirmation } from '@ap/kernel/host';
import type { CapturedLayout } from '../layoutHandover';

/**
 * Which panels of a workspace are open and what each one reads (#4493). Pure: no React, DOM or storage.
 * Three laws cover most gestures. L1: a page key opens a panel unless a listed one already answers it. L2: closing clears every key
 * that would open the panel again. L3: a save writes the user's panels, and an address panel only if reopening would rename it.
 */

export interface PanelInputRule {
  readonly dimension: string;
  readonly shape: PanelInstanceOutput['shape'];
  /** The panel that publishes this input; the declaration's `source` when omitted. The page keeps one value of a key, so all inputs of a key name one panel. */
  readonly from?: string;
  /** No connection means «read the page», so a following panel stores no input. */
  readonly none?: 'page';
}
export interface PanelRule {
  /** The stored panel name when it is not the key (a lent panel). */
  readonly source?: string;
  /** The id of the second panel of a pair. Without it there is one, changed in place. */
  readonly beside?: string;
  readonly inputs?: Readonly<Record<string, PanelInputRule>>;
  /** A fixed role: always open, or open at one depth, where `open` lists it in `slot`; a save never writes it. */
  readonly role?: true | { readonly depth: number; readonly slot: string };
  readonly address?: { readonly item: string; readonly inherits?: string; readonly closed?: string };
  /** Page keys this panel owns, cleared with it. */
  readonly clears?: readonly string[];
  /** Marks that open the panel; `of` says whether a mark belongs to the panel in `slot`. */
  readonly marks?: { readonly key: string; readonly of?: (raw: string, slot: string) => boolean };
  /** Opening it takes focus and leaves a maximized panel. */
  readonly forward?: true;
  /** `false`: «새 패널» offers a hold only while the panel under the declared key is open, every open panel of the family follows and no stand-in for an unreadable graph shows in `beside`; it does not offer to follow, unless every one it counts is hidden: then a panel offered at all is offered in both modes. Left out, a hold is offered again beside a held panel, and following only while no open panel of the family follows; with the menu's own `add.items`, no mode an open panel of the family already stores. */
  readonly again?: false;
}
type Keep = 'all' | 'held' | 'pinned';
export type PanelRules = Readonly<Record<string, PanelRule>>;
export interface PanelSlotDeclaration<P extends PanelRules = PanelRules> {
  /** What held inputs name: a fixed role that is always saved first, or a reserved record of a panel. */
  readonly source: { readonly role: string; readonly saved: 'always' }
    | { readonly panel: string; readonly role?: { readonly id: string; readonly depth: number }; readonly reserved: string };
  readonly keep: { readonly depth?: Keep; readonly query: Keep };
  readonly order?: 'declared' | 'opened';
  readonly pins?: string;
  /** Pins of a newer build: they open nothing and are not reported as missing. */
  readonly toleratedPins?: readonly string[];
  readonly layoutPerView?: boolean;
  /** `'panel'`: an unreadable graph shows its reason in the `beside` slot, where it can be closed or followed, and the hook gives no `notice`. */
  readonly unreadable?: 'panel';
  /** `false`: a pinned panel the user did not open cannot be closed until it is unpinned, unless its item opens it too. */
  readonly closePinned?: false;
  /** `false`: a panel a hold names can be neither closed nor hidden, and `reason` says why. */
  readonly closeSource?: false;
  readonly panels: P;
}
/** One declared panel, with what its rule leaves out filled in. */
export interface Declared extends PanelRule {
  readonly key: string;
  readonly source: string;
  readonly inputs: Readonly<Record<string, PanelInputRule>>;
  /** How many open at once: a pair with `beside`, else one. */
  readonly room: number;
}
export interface PanelSlotRules<P extends PanelRules = PanelRules> {
  readonly declaration: PanelSlotDeclaration<P>;
  readonly panels: readonly Declared[];
  /** The record held inputs name: its id, its panel, and the role that publishes instead of it at one depth. */
  readonly record: { readonly id: string; readonly panel: string; readonly role?: { readonly id: string; readonly depth: number }; readonly always: boolean };
}

type Held = Readonly<Record<string, AnalysisSelection>>;
export interface PanelNow {
  /** User, session revision and Scope. */
  readonly owner: string;
  readonly depth?: number;
  readonly query: string;
  /** An Open's own address has not arrived yet: these conditions are still the ones before it. */
  readonly arriving?: boolean;
  readonly page: Readonly<Record<string, readonly string[] | undefined>>;
  readonly status?: Readonly<Record<string, 'ready' | 'pending' | 'denied' | undefined>>;
  /** Declared panels kept in the graph and the dock, but not drawn now. */
  readonly away?: readonly string[];
  /** What a hold would take now, by input key; `null` is nothing to hold. Omitted: not known here. */
  readonly hold?: Readonly<Record<string, AnalysisSelection | null>>;
  /** By stored panel name and input key, how the panel receives an input that does not say so itself. Left out: it filters. */
  readonly uses?: Readonly<Record<string, Readonly<Record<string, PanelInstanceInput['use']>>>>;
  /** Whether the current session has confirmed a held equipment ID set. Absent: nobody asked and held values pass through. */
  readonly confirm?: (ids: readonly string[]) => SelectionConfirmation;
}
interface InView { readonly panel: PanelInstance; readonly place: number }
export interface PanelEntry {
  readonly instance: PanelInstance;
  readonly by: 'user' | 'address';
  /** Inputs it does not list follow whichever panel publishes now. */
  readonly draft?: true;
  /** A made chart the user pinned as it was added: it stays through drill and query. One a view holds stays too, by `inView` alone; see `keepEntries`. Never saved. */
  readonly pinned?: true;
  /** Which made chart it is: another one can take its id once it is closed. An opened one has none. Never saved. */
  readonly made?: object;
  /** By input key, the slot this session's hold took its value from, for `closeSource: false`; see `takenFrom`. Never saved. */
  readonly from?: Readonly<Record<string, string>>;
  /** Stands for the role that publishes, whose own id another panel of the user has. Not drawn until a view opens it. Never saved. */
  readonly role?: true;
  /** The panel as the view that was opened or saved holds it, and its `place` in that graph; without it no view holds the panel. Never saved, and never compared for «수정됨»; see `levelOf`. */
  readonly inView?: InView;
  /** The strongest gesture since the panel was last as `inView`: how hard its change is to make again. Never saved; see `levelOf`. */
  readonly unsaved?: UnsavedPanels;
}
export interface RevealOptions { readonly restoreHidden?: true; readonly focus?: true; readonly exitMaximize?: true }
interface Reveal extends RevealOptions { readonly slot: string; /** Comes forward once its panel is ready with this item. */ readonly waits?: string }
export interface PanelState {
  readonly owner: string;
  /** `null` right after an Open: the next conditions are taken as they are. */
  readonly settled: { readonly query: string; readonly depth: number | undefined } | null;
  readonly entries: readonly PanelEntry[];
  /** A connection was edited, so drill and query keep every panel. */
  readonly kept: boolean;
  readonly viewId: string | null;
  /** What a new save hands to the layout of `viewId`, until a workspace has opened it (#4680). */
  readonly handover?: CapturedLayout | undefined;
  /** The view whose panels `inView` are. It stays when only the selection goes, so it can differ from `viewId` (#4638). */
  readonly heldBy: string | null;
  /** The panels the person closed. One with `inView` is missing from what the view holds, and counts as a change (#4523); one without can be in the graph a save took before. Never saved. */
  readonly closed: Entries;
  /** Ties a save answer to this arrangement; an edit keeps it. */
  readonly lifetime: object;
  /** `unreadable`: the graph of `viewId` could not be read. `replaced`: the user changed panels since, and no save has confirmed it. */
  readonly notice: 'unreadable' | 'replaced' | null;
  readonly reveal: { readonly seq: number; readonly queue: readonly Reveal[]; readonly items: Readonly<Record<string, string | null>> };
  /** The user's panels a drill or a query closed, whose place in the layout on screen goes. Empty once another layout is on screen. */
  readonly dropped: { readonly ids: readonly string[]; readonly seq: number };
}
export type KeptPanelWork = Omit<PanelState, 'reveal'> & { readonly awaits?: readonly string[] };

export type PanelEvent =
  /** `pin` also writes the panel's pin, in the same address change. */
  | { readonly kind: 'add'; readonly panel: string; readonly mode?: 'follow'; readonly pin?: boolean }
  | { readonly kind: 'add'; readonly panel: string; readonly mode: 'hold'; readonly held: Held }
  | { readonly kind: 'hold'; readonly slot: string; readonly held: Held }
  /** Leaves fewer values in what the panel holds, and changes nothing else of it: not where the value came from, nor whether the panel can draw now. */
  | { readonly kind: 'narrow'; readonly slot: string; readonly held: Held }
  | { readonly kind: 'follow' | 'close' | 'pin' | 'unpin' | 'retain'; readonly slot: string }
  | { readonly kind: 'openItem'; readonly panel: string; readonly item: string; readonly linked?: boolean }
  | { readonly kind: 'select'; readonly panel: string; readonly item: string; readonly linked: boolean }
  | { readonly kind: 'edit'; readonly instance: PanelInstance; readonly connections?: boolean }
  | { readonly kind: 'chart'; readonly instance: PanelInstance; readonly pinned?: boolean }
  | { readonly kind: 'open'; readonly outcome: SavedViewPanelsOutcome; readonly viewId: string | null }
  /** `viewId` is the selected view. `stored` is the graph a save wrote, as it was at the press, or `null` when nothing holds the panels any more. Left out, what holds them stays. `handover`: the save made this view, and this was the layout then. `taken`: the entries `stored` was read from; left out, they are the ones here. */
  | { readonly kind: 'bound'; readonly viewId: string | null; readonly stored?: MenuViewPanels | null; readonly taken?: Entries | undefined; readonly handover?: CapturedLayout | undefined }
  /** A workspace has opened the layout of the new view with this value. */
  | { readonly kind: 'taken'; readonly handover: CapturedLayout }
  | { readonly kind: 'show'; readonly slot: string; readonly options?: RevealOptions }
  | { readonly kind: 'revealed' };
export type PanelRefusal = 'unknown' | 'unchanged' | 'unreadable' | 'notReady' | 'value' | 'pair' | 'instances' | 'inputs' | 'cycle' | 'invalid';
type Patch = Readonly<Record<string, string | readonly string[] | null>>;
export interface PanelWrite { readonly patch: Patch; readonly replace?: true }
export type PanelApplied = { readonly state: PanelState; readonly write?: PanelWrite } | { readonly refused: PanelRefusal };
export type Entries = readonly PanelEntry[];
interface Opener { readonly panel: Declared; readonly kind: 'pin' | 'item' | 'mark'; readonly slot?: (slot: string) => boolean }

export function panelSlots<const P extends PanelRules>(declaration: PanelSlotDeclaration<P>): PanelSlotRules<P> {
  const { source } = declaration;
  const panels = Object.entries(declaration.panels).map(([key, rule]): Declared => ({ source: key, inputs: {}, ...rule, key, room: rule.beside === undefined ? 1 : 2 }));
  const record = 'saved' in source ? { id: source.role, panel: source.role, always: true } : { id: source.reserved, panel: source.panel, role: source.role, always: false };
  const rules: PanelSlotRules<P> = { declaration, panels, record };
  const declared = (id: string) => panels.some(({ key }) => key === id);
  const check = (valid: boolean, id: string, reason: string) => { if (!valid) throw new Error(`panelSlots: "${id}" ${reason}`); };
  for (const { key, beside, address, inputs } of panels) {
    check(!key.includes('.'), key, 'must not contain "."');
    if (beside !== undefined) check(!beside.includes('.') && !declared(beside) && panels.filter(other => other.beside === beside).length === 1, beside, 'must be an id no other panel uses');
    for (const id of [key, beside ?? key]) check(id !== record.id && id !== record.role?.id && (record.always || !isReserved(rules, id)), id, 'is a reserved name');
    if (address?.inherits !== undefined) check(panels.some(other => other.address?.item === address.inherits), address.inherits, 'must be the item key of a panel');
    for (const { from } of Object.values(inputs)) if (from !== undefined) check(declared(from), from, 'must be a declared panel');
  }
  check(record.always || declared(record.panel), record.panel, 'must be a declared panel');
  const named = new Map<string, string>();
  for (const [key, { from = record.panel }] of connected(panels)) {
    check((named.get(key) ?? from) === from, key, 'is read from two panels: every input of one key must name the same publisher');
    named.set(key, from);
  }
  return rules;
}

/** Every input that follows a panel, not the page. */
export const connected = (panels: readonly Declared[]) => panels.flatMap(({ inputs }) => Object.entries(inputs).filter(([, { none }]) => none !== 'page'));

// ---- what one instance is

const byKey = (rules: PanelSlotRules, key: string) => rules.panels.find(panel => panel.key === key);
export const storedPanel = (instance: PanelInstance) => instance.source.kind === 'declared' ? instance.source.panel : null;
/** The declaration an instance belongs to, by its source, or by the id only a second panel has. */
export const declOf = (rules: PanelSlotRules, instance: PanelInstance): Declared | undefined => storedPanel(instance) === null ? undefined
  : rules.panels.find(panel => panel.source === storedPanel(instance)) ?? rules.panels.find(panel => panel.beside === instance.id);
export const isReserved = (rules: PanelSlotRules, id: string) => id === rules.record.id || id.startsWith(`${rules.record.id}-`);
/** An instance other panels name and nothing draws: the reserved record, or a fixed role. Without an output an input can name, it is a panel. */
export function isRecord(rules: PanelSlotRules, { instance, role }: PanelEntry): boolean {
  if (role || declOf(rules, instance)?.role === true) return true;
  return storedPanel(instance) === rules.record.panel
    && (instance.id === rules.record.role?.id || (isReserved(rules, instance.id) && instance.inputs.length === 0
      && (rules.record.always || instance.outputs.some(({ key }) => rules.panels.some(({ inputs }) => inputs[key])))));
}
/** The slot a panel is mounted in. Stored layouts and trend marks name it, so the rule must not change. */
export function slotOf(rules: PanelSlotRules, instance: PanelInstance): string {
  const { id } = instance;
  const panel = declOf(rules, instance);
  if (panel && (id === panel.key || (panel.source !== panel.key && id === panel.beside))) return id;
  return `saved-instance-${id.replace(/[^a-z0-9-]/g, char => `_${char.charCodeAt(0).toString(16).padStart(4, '0')}`)}`;
}
export const atRole = ({ role }: Declared, depth: number | undefined) => typeof role === 'object' && role.depth === depth;
export const isRole = (panel: Declared, depth: number | undefined) => panel.role === true || atRole(panel, depth);
export const roleSlot = ({ key, role }: Declared) => typeof role === 'object' ? role.slot : key;
export const familyOf = (rules: PanelSlotRules, entries: Entries, panel: Declared) =>
  entries.filter(entry => declOf(rules, entry.instance) === panel && !isRecord(rules, entry));

/** The rule of one input: the panel's own, or for a panel without a declaration the first that has the key. */
export const ruleOf = (rules: PanelSlotRules, own: Declared | undefined, key: string): PanelInputRule | undefined =>
  own ? own.inputs[key] : rules.panels.map(({ inputs }) => inputs[key]).find(rule => rule !== undefined);
export function problemOf(rules: PanelSlotRules, entries: Entries, instance: PanelInstance): 'missing' | 'unreadable' | null {
  if (instance.source.kind === 'chart') return null;
  const panel = declOf(rules, instance);
  if (!panel) return 'missing';
  const readable = panel.source === storedPanel(instance) && instance.inputs.every(input => {
    const rule = panel.inputs[input.key];
    const output = entries.flatMap(entry => entry.instance.outputs.filter(({ key }) => panelOutputRef(entry.instance.id, key) === input.from))[0];
    return rule !== undefined && output?.dimension === rule.dimension && output.shape === rule.shape && (input.mode === 'hold' || rule.none !== 'page');
  });
  return readable ? null : 'unreadable';
}
export const modeOf = (rules: PanelSlotRules, entries: Entries, { instance }: PanelEntry) =>
  problemOf(rules, entries, instance) ? null : holdsSelection(instance) ? 'hold' : 'follow';
export function itemOf({ address }: Declared, page: PanelNow['page']): string | null {
  if (!address) return null;
  const own = page[address.item]?.[0];
  if (own !== undefined && own === address.closed) return null;
  return own || (address.inherits !== undefined && page[address.inherits]?.[0]) || null;
}
export const pinsOf = (rules: PanelSlotRules, page: PanelNow['page']) => (rules.declaration.pins !== undefined && page[rules.declaration.pins]) || [];
/** What a gesture writes back: a pin of a panel this build does not know goes. */
const knownPins = (rules: PanelSlotRules, page: PanelNow['page']) => pinsOf(rules, page).filter(pin => byKey(rules, pin));
/** A pin is answered by a panel that holds nothing, also one whose connection cannot be read. */
const takesPin = ({ instance }: PanelEntry) => !holdsSelection(instance);
/** The panel of a family that carries its pin: the one under the declared key when it can, else the first that can. */
export function pinOwner({ key }: Declared, family: Entries): PanelEntry | undefined {
  const takes = family.filter(takesPin);
  return takes.find(({ instance }) => instance.id === key) ?? takes[0];
}

// ---- the list

export const bare = (id: string, panel: string): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs: [], outputs: [] });
const withInputs = (entry: PanelEntry, inputs: PanelInstance['inputs']): PanelEntry => ({ ...entry, instance: { ...entry.instance, inputs } });
export const freeId = (rules: PanelSlotRules, entries: Entries, base: string) => freePanelId(base, [
  ...entries.map(({ instance }) => instance.id),
  ...[rules.record.role?.id, ...rules.panels.map(({ key, role }) => role === true ? key : undefined)].filter(id => id !== undefined),
]);
/** A panel the user opened. It stays a draft while it has inputs to follow that it does not list. */
export function byUser(rules: PanelSlotRules, instance: PanelInstance): PanelEntry {
  const follows = Object.values(declOf(rules, instance)?.inputs ?? {}).some(input => input.none !== 'page');
  return { instance, by: 'user', ...(follows && { draft: true as const }) };
}
function rank(rules: PanelSlotRules, entry: PanelEntry): number {
  if (isRecord(rules, entry)) return -1;
  const { instance } = entry;
  const panel = declOf(rules, instance);
  return panel ? rules.panels.indexOf(panel) * 2 + (instance.id === panel.key ? 0 : 1) : Infinity;
}
/** Inserts without moving what is there: in declaration order, or after the user's panels with the reserved record last. */
export function place(rules: PanelSlotRules, entries: Entries, entry: PanelEntry): Entries {
  const reserved = (other: PanelEntry) => isRecord(rules, other) && isReserved(rules, other.instance.id);
  const before = (at: number) => at < 0 ? [...entries, entry] : [...entries.slice(0, at), entry, ...entries.slice(at)];
  if (rules.declaration.order === 'declared') return before(entries.findIndex(other => rank(rules, other) > rank(rules, entry)));
  if (reserved(entry)) return before(entries.findIndex(other => other.by === 'address'));
  const last = entries.filter(other => other.by === 'user' && !reserved(other)).at(-1);
  return before(last ? entries.indexOf(last) + 1 : 0);
}
/** Changes a panel in its place; one the address opened becomes the user's first. */
export const put = (rules: PanelSlotRules, entries: Entries, entry: PanelEntry, next: PanelEntry = { ...byUser(rules, entry.instance), ...(entry.from && { from: entry.from }), ...(entry.inView && { inView: entry.inView }), ...(entry.unsaved && { unsaved: entry.unsaved }) }) =>
  entry.by === 'user' ? entries.map(other => other === entry ? next : other) : place(rules, entries.filter(other => other !== entry), next);
/** The panels the address opened become the user's, where they are. */
const keepOpen = (rules: PanelSlotRules, entries: Entries, family: Entries) =>
  family.filter(entry => entry.by === 'address').reduce<Entries>((list, entry) => put(rules, list, entry), entries);

export const provides = (instance: PanelInstance, output: PanelInstanceOutput) =>
  instance.outputs.every(own => own.key !== output.key || (own.dimension === output.dimension && own.shape === output.shape));
export const publish = (entries: Entries, id: string, outputs: readonly PanelInstanceOutput[]): Entries => entries.map(entry => {
  const added = entry.instance.id === id ? outputs.filter(output => !entry.instance.outputs.some(own => own.key === output.key)) : [];
  return added.length ? { ...entry, instance: { ...entry.instance, outputs: [...entry.instance.outputs, ...added] } } : entry;
});
/** The reserved record that offers `outputs`, made or widened as needed. */
function withRecord(rules: PanelSlotRules, entries: Entries, outputs: readonly PanelInstanceOutput[]): readonly [Entries, string] {
  const found = entries.find(entry => isRecord(rules, entry) && isReserved(rules, entry.instance.id) && outputs.every(output => provides(entry.instance, output)));
  const id = found?.instance.id ?? freeId(rules, entries, rules.record.id);
  return [found ? publish(entries, id, outputs) : place(rules, entries, { instance: { ...bare(id, rules.record.panel), outputs: [...outputs] }, by: 'user' }), id];
}
/** Lists panel `id` of `publisher` with `output`: an open panel, the `fixed` role or the reserved record. `null` when it cannot offer it. */
function withPublisher(rules: PanelSlotRules, entries: Entries, open: Entries, id: string, output: PanelInstanceOutput, publisher: string, fixed?: string): Entries | null {
  const panel = isReserved(rules, id) ? rules.record.panel : publisher;
  const offers = (instance: PanelInstance) => storedPanel(instance) === panel && provides(instance, output);
  const own = entries.find(({ instance }) => instance.id === id);
  if (own) return offers(own.instance) ? publish(entries, id, [output]) : null;
  const instance = open.find(entry => entry.instance.id === id)?.instance ?? (id === fixed || isReserved(rules, id) ? bare(id, panel) : null);
  if (!instance || !offers(instance)) return null;
  const added: PanelEntry = { instance, by: 'user' };
  return publish([id === fixed && !isRecord(rules, added) ? { ...added, role: true } : added], id, [output]).reduce<Entries>((list, entry) => place(rules, list, entry), entries);
}
/** Drops records nothing names. A reserved record of a panel stays whole while any output is named; a fixed role keeps the named ones. */
function prune(rules: PanelSlotRules, entries: Entries): Entries {
  const named = new Set(entries.flatMap(({ instance }) => instance.inputs.map(input => input.from)));
  return entries.flatMap(entry => {
    const { id, outputs } = entry.instance;
    const isNamed = (output: PanelInstanceOutput) => named.has(panelOutputRef(id, output.key));
    const whole = !rules.record.always && isReserved(rules, id) && outputs.some(isNamed);
    const kept = isRecord(rules, entry) ? outputs.filter(output => whole || isNamed(output)) : null;
    if (!kept || (kept.length && kept.length === outputs.length)) return [entry];
    return kept.length ? [{ ...entry, instance: { ...entry.instance, outputs: kept } }] : [];
  });
}
/**
 * Panels left the list: a hold that named one keeps its values under the reserved record; a follow has nothing left to read.
 * An unreadable panel keeps its follow under the record too, or losing the input would make it readable.
 */
function rehome(rules: PanelSlotRules, entries: Entries, gone: Entries): Entries {
  let next = entries;
  const before = [...entries, ...gone];
  const broken = new Set(entries.filter(({ instance }) => problemOf(rules, before, instance)).map(({ instance }) => instance.id));
  const keeps = (id: string, { mode }: PanelInstance['inputs'][number]) => mode === 'hold' || broken.has(id);
  // A record of an output no input declares would be drawn as a panel, so nothing is kept for one.
  const kept = ({ key }: PanelInstanceOutput) => rules.record.always || rules.panels.some(({ inputs }) => inputs[key]);
  for (const { instance } of gone) for (const output of instance.outputs) {
    const from = panelOutputRef(instance.id, output.key);
    const named = next.flatMap(entry => entry.instance.inputs.filter(input => input.from === from).map(input => kept(output) && keeps(entry.instance.id, input)));
    if (!named.length) continue;
    const [listed, record] = named.includes(true) ? withRecord(rules, next, [output]) : [next, ''];
    next = listed.map(entry => entry.instance.inputs.some(input => input.from === from) ? withInputs(entry, entry.instance.inputs.flatMap(input =>
      input.from !== from ? [input] : kept(output) && keeps(entry.instance.id, input) ? [{ ...input, from: panelOutputRef(record, output.key) }] : [])) : entry);
  }
  return next;
}
/**
 * The sources of an entry whose inputs `keys` take a held value now: each names the slot that hosts its live selection. With two charts
 * open neither is the one, and a fixed role is none: nobody can close it. Every other hold keeps its source, and a hold of an opened view has
 * none: there the stored name decides.
 */
function takenFrom(rules: PanelSlotRules, open: Entries, { from }: PanelEntry, inputs: Declared['inputs'], keys: readonly string[], live: Live): PanelEntry['from'] {
  const next = Object.entries(from ?? {}).filter(([key]) => !keys.includes(key));
  for (const key of keys) {
    const [chart, another] = inputs[key] ? publishing(rules, open, inputs[key].from ?? rules.record.panel, live).charts : [];
    if (chart && !another) next.push([key, slotOf(rules, chart)]);
  }
  return next.length ? Object.fromEntries(next) : undefined;
}
/** Holds `held` in panel `id`; its other inputs stay. A hold changed in place (`keepUse`) keeps how the panel receives it, a new one filters. */
function holdIn(rules: PanelSlotRules, entries: Entries, id: string, inputs: Declared['inputs'], held: Held, live: Live, keepUse = false): Entries {
  const [next, record] = withRecord(rules, entries, Object.keys(held).flatMap(key => inputs[key] ? [{ key, dimension: inputs[key].dimension, shape: inputs[key].shape }] : []));
  return next.map(entry => {
    if (entry.instance.id !== id) return entry;
    const kept = entry.instance.inputs.map(input => {
      const value = held[input.key];
      return value ? holdInput(record, input.key, value, keepUse ? input.use : undefined) : input;
    });
    const added = Object.entries(held).filter(([key]) => !kept.some(input => input.key === key)).map(([key, value]) => holdInput(record, key, value));
    return { ...withInputs(entry, [...kept, ...added]), from: takenFrom(rules, entries, entry, inputs, Object.keys(held), live) };
  });
}
/** Every hold follows its source again; where no connection means the page, the input goes. */
function followIn(rules: PanelSlotRules, entries: Entries, entry: PanelEntry): Entries {
  const inputs = declOf(rules, entry.instance)?.inputs;
  const { instance } = withInputs(entry, entry.instance.inputs.filter(input => inputs?.[input.key]?.none !== 'page'));
  const { from: _from, ...own } = entry;
  return put(rules, entries, entry, { ...own, instance: followInstead(instance) });
}

// ---- L1

/** The keys that open panels now. A key of a panel this step draws itself belongs to that role. */
function openersOf(rules: PanelSlotRules, { page, depth }: PanelNow): Opener[] {
  const openers: Opener[] = [
    ...pinsOf(rules, page).flatMap((pin): Opener[] => { const panel = byKey(rules, pin); return panel ? [{ panel, kind: 'pin' }] : []; }),
    ...rules.panels.filter(panel => itemOf(panel, page) !== null).map((panel): Opener => ({ panel, kind: 'item' })),
    ...rules.panels.flatMap((panel): Opener[] => {
      // A mark on an item panel is drawn in it, and does not say which item to open.
      const { key, of } = panel.address ? {} as Partial<NonNullable<PanelRule['marks']>> : panel.marks ?? {};
      const raws = (key !== undefined && page[key]) || [];
      return of ? raws.map(raw => ({ panel, kind: 'mark', slot: slot => of(raw, slot) })) : raws.slice(0, 1).map(() => ({ panel, kind: 'mark' }));
    }),
  ];
  return openers.filter(({ panel }) => !atRole(panel, depth));
}
function answered(rules: PanelSlotRules, entries: Entries, { panel, kind, slot }: Opener): boolean {
  const family = familyOf(rules, entries, panel);
  if (kind === 'pin') return family.length >= panel.room || family.some(takesPin);
  // Q3: a listed panel answers the item under any id. For two trends instead of one: `family.some(({ instance }) => instance.id === panel.key)`.
  if (kind === 'item') return family.length > 0;
  return slot ? family.some(({ instance }) => slot(slotOf(rules, instance))) : family.length > 0;
}
/** An address panel stays while a key opens it, so its id does not change when a sibling closes. */
function byAddress(rules: PanelSlotRules, entries: Entries, now: PanelNow): Entries {
  const users = entries.filter(entry => entry.by === 'user');
  const placed: PanelEntry[] = [];
  for (const opener of openersOf(rules, now)) {
    const { panel, slot = () => true } = opener;
    const open = entries.find(entry => entry.by === 'address' && !placed.includes(entry) && declOf(rules, entry.instance) === panel && slot(slotOf(rules, entry.instance)));
    if (open) { placed.push(open); continue; }
    if (answered(rules, [...users, ...placed], opener)) continue;
    // A mark may name a slot of another arrangement: it opens no numbered copy of a single panel that is open under its own name.
    if (panel.room === 1 && familyOf(rules, [...users, ...placed], panel).some(({ instance }) => instance.id === panel.key)) continue;
    const instance = bare(freeId(rules, [...entries, ...placed], panel.key), panel.source);
    if (slot(slotOf(rules, instance))) placed.push({ instance, by: 'address' });
  }
  const next = rules.declaration.order === 'declared'
    ? placed.filter(entry => !entries.includes(entry)).reduce<Entries>((list, entry) => place(rules, list, entry), entries.filter(entry => entry.by === 'user' || placed.includes(entry)))
    : [...users, ...placed];
  return sameEntries(next, entries) ? entries : next;
}
const sameEntries = (left: Entries, right: Entries) => left.length === right.length && left.every((entry, index) => entry === right[index]);

// ---- settle: R3–R5, R7, W1–W5

const fresh = (now: PanelNow, last: PanelState | null): PanelState => ({
  owner: now.owner, settled: null, entries: [], kept: false, viewId: null, heldBy: null, closed: [], lifetime: {}, notice: null,
  reveal: { seq: last?.reveal.seq ?? 0, queue: [], items: {} }, dropped: { ids: [], seq: last?.dropped.seq ?? 0 },
});
/**
 * What a drill or a query change leaves open. A made chart that a view holds stays until the user closes it or the view is gone (#4733): no graph
 * stores a chart's pin, so a step that closed it would leave it out of the next save over the view. A list panel's pin is in the address, which
 * the view keeps too.
 */
function keepEntries(rules: PanelSlotRules, entries: Entries, keep: Keep, now: PanelNow): Entries {
  const stays = entries.filter(entry => {
    if (entry.by === 'address' || entry.pinned || (entry.inView && entry.instance.source.kind === 'chart') || isRecord(rules, entry)) return true;
    const panel = declOf(rules, entry.instance);
    return keep === 'held' && holdsSelection(entry.instance) && (!panel || familyOf(rules, entries, panel).indexOf(entry) < 2);
  });
  let next: Entries = stays;
  // A following panel its key would open again stays as the address's, under the same id: of two, the one that carries the pin.
  for (const opener of openersOf(rules, now)) {
    if (answered(rules, next, opener)) continue;
    const { panel, slot = () => true } = opener;
    const entry = pinOwner(panel, familyOf(rules, entries, panel).filter(other => !next.includes(other) && modeOf(rules, entries, other) === 'follow' && slot(slotOf(rules, other.instance))));
    if (entry) next = [...next, { instance: bare(entry.instance.id, panel.source), by: 'address' }];
  }
  // Compared as entries: a panel that stays only by its key keeps its id, but not the output a hold may name.
  return prune(rules, rehome(rules, next, entries.filter(entry => !next.includes(entry)))).map(({ from: _from, ...entry }) => entry);
}
const slotsOf = (rules: PanelSlotRules, entries: Entries) => entries.filter(entry => !isRecord(rules, entry)).map(({ instance }) => slotOf(rules, instance));

const ownAddressPanels = (rules: PanelSlotRules) => rules.panels.filter(({ address }) => address && address.inherits === undefined);
const addressItems = (panels: PanelSlotRules['panels'], now: PanelNow) =>
  Object.fromEntries(panels.map(panel => [panel.key, itemOf(panel, now.page)]));

/** A remount already shows its address. Only subsequent changes ask to bring a panel forward. */
export function resumePanelWork(rules: PanelSlotRules, work: KeptPanelWork, now: PanelNow): PanelState {
  const { awaits, ...state } = work;
  const queue = (awaits ?? []).flatMap(slot => {
    const panel = byKey(rules, slot);
    const waits = panel && itemOf(panel, now.page);
    return waits ? [{ slot, waits }] : [];
  });
  return { ...state, reveal: { seq: 0, queue, items: addressItems(ownAddressPanels(rules), now) } };
}

function settleReveal(rules: PanelSlotRules, { reveal, entries }: PanelState, now: PanelNow): PanelState['reveal'] {
  const own = ownAddressPanels(rules);
  const items = addressItems(own, now);
  const moved = own.filter(({ key }) => items[key] !== (reveal.items[key] ?? null));
  const arrived = moved.find(panel => items[panel.key] !== null && !isRole(panel, now.depth));
  if (arrived) return { seq: reveal.seq + 1, queue: slotsOf(rules, familyOf(rules, entries, arrived)).slice(0, 1).map(slot => ({ slot })), items };
  const next = moved.length ? { ...reveal, items } : reveal;
  const waiting = next.queue.find(entry => entry.waits !== undefined);
  if (!waiting) return next;
  const panel = byKey(rules, waiting.slot);
  const status = now.status?.[waiting.slot];
  if (!panel || itemOf(panel, now.page) !== waiting.waits || status === 'denied' || !slotsOf(rules, entries).includes(waiting.slot)) return { ...next, queue: next.queue.filter(entry => entry !== waiting) };
  return status === 'ready' ? { ...next, seq: next.seq + 1, queue: [{ slot: waiting.slot, restoreHidden: true }] } : next;
}

export function settle(rules: PanelSlotRules, state: PanelState | null, now: PanelNow): PanelState {
  const before = state?.owner === now.owner ? state : fresh(now, state);
  const { query, depth } = now, { settled } = before;
  const queried = settled !== null && settled.query !== query, drilled = settled !== null && settled.depth !== depth;
  let next = (settled ? !queried && !drilled : now.arriving) ? before : { ...before, settled: { query, depth } };
  // A new save handed its layout over under the conditions it was made with, whichever panels stay.
  if (queried && next.handover) next = { ...next, handover: undefined };
  const keep = before.kept || !(queried || drilled) ? 'all' : rules.declaration.keep[queried ? 'query' : 'depth'] ?? 'all';
  if (keep !== 'all') next = { ...next, entries: keepEntries(rules, next.entries, keep, now), lifetime: {}, reveal: { ...next.reveal, queue: [] } };
  const entries = byAddress(rules, next.entries, now);
  if (entries !== next.entries) next = { ...next, entries };
  next = returned(rules, next, now);
  if (keep !== 'all' && queried && rules.declaration.layoutPerView && next.viewId !== null) {
    // Other conditions leave the layout of the opened view, so what they close keeps its place there.
    next = { ...next, viewId: null, dropped: { ...next.dropped, ids: [] } };
  } else if (keep !== 'all' || next.dropped.ids.length) {
    // A place waits to be taken out until a workspace is mounted, and a panel that is open again has a new one.
    const open = slotsOf(rules, entries), { ids, seq } = next.dropped;
    const waiting = ids.filter(slot => !open.includes(slot));
    const gone = keep === 'all' ? [] : slotsOf(rules, before.entries.filter(({ by }) => by === 'user')).filter(slot => !open.includes(slot));
    if (gone.length || waiting.length < ids.length) next = { ...next, dropped: { ids: [...new Set([...waiting, ...gone])], seq: gone.length ? seq + 1 : seq } };
  }
  const reveal = settleReveal(rules, next, now);
  return reveal === next.reveal ? next : { ...next, reveal };
}

// ---- L3

/** The step, and what cannot draw at it, that decide which panel publishes, and how a panel receives what a draft follows. */
type Live = Pick<PanelNow, 'depth' | 'status' | 'away' | 'uses'>;
export const isAway = (panel: Declared | undefined, { away }: Live) => panel !== undefined && away?.includes(panel.key) === true;
/** Whether the depth draws `panel` in its own slot now. Away, it is a panel like any other. */
export const drawnByDepth = (panel: Declared, now: Live) => atRole(panel, now.depth) && !isAway(panel, now);
/** What the depth of `panel` draws in its own slot: the user's copy, else one nobody added, which no graph lists, under an id no entry and no other panel has. */
export const atDepth = (rules: PanelSlotRules, entries: Entries, panel: Declared, now: Live): PanelInstance | undefined => !drawnByDepth(panel, now) ? undefined
  : entries.find(({ instance }) => instance.id === panel.key && declOf(rules, instance) === panel)?.instance
  ?? bare(freePanelId(panel.key, [...entries.map(entry => entry.instance.id), rules.record.id, rules.record.role?.id ?? '',
    ...rules.panels.flatMap(({ key, beside = '' }) => key === panel.key ? [beside] : [key, beside])]), panel.source);
/** The id a fixed role is listed under: its own, or a free one while another panel of the user has that. */
export function roleId(rules: PanelSlotRules, entries: Entries, id: string, panel: string): string {
  const own = entries.find(({ instance }) => instance.id === id);
  return !own || storedPanel(own.instance) === panel ? id : entries.find(({ role }) => role)?.instance.id ?? freeId(rules, entries, id);
}
/**
 * Who publishes what `panel` offers now: the open panels that can draw, the first one publishing, else its fixed role, else what its depth draws.
 * `slot` is where.
 */
export function publishing(rules: PanelSlotRules, open: Entries, panel: string, now: Live) {
  const { role } = rules.record, { depth, status, away } = now, own = byKey(rules, panel);
  const denied = status?.[panel] === 'denied', deep = own && !denied ? atDepth(rules, open, own, now) : undefined;
  const charts = denied || away?.includes(panel) ? [] : open.filter(entry => storedPanel(entry.instance) === panel && !isRecord(rules, entry)).map(({ instance }) => instance);
  const always = own?.role === true || (rules.record.always && panel === rules.record.panel);
  const drawn = always ? panel : panel === rules.record.panel && role !== undefined && role.depth === depth ? role.id : undefined;
  const [chart] = charts, inDepth = own && deep && (chart ?? deep) === deep;
  return { charts, deep, fixed: chart || drawn === undefined ? undefined : roleId(rules, open, drawn, panel), slot: chart && !inDepth ? slotOf(rules, chart) : drawn ?? (inDepth ? roleSlot(own) : null) };
}
/** Lists the publisher of one output and names it: the panel that publishes, else the reserved record. */
export function withSource(rules: PanelSlotRules, list: Entries, open: Entries, output: PanelInstanceOutput, panel: string, live: Live): readonly [Entries, string] {
  const { charts: [chart], fixed } = publishing(rules, open, panel, live);
  // A chart under a reserved-looking id would turn into the hidden record with this output, and one with a stale output would be rewritten.
  const id = chart ? !isReserved(rules, chart.id) && provides(chart, output) ? chart.id : undefined : fixed;
  const listed = id === undefined ? null : withPublisher(rules, list, open, id, output, panel, fixed);
  return listed && id !== undefined ? [listed, id] : withRecord(rules, list, [output]);
}
/** Lists what a draft follows now. An input that says no use filters in a graph, so one the panel declares as a highlight says so. */
export function listFollows(rules: PanelSlotRules, list: Entries, open: Entries, { instance }: PanelEntry, live: Live): Entries {
  let next = list;
  const uses = live.uses?.[storedPanel(instance) ?? ''];
  for (const [key, { dimension, shape, none, from }] of Object.entries(declOf(rules, instance)?.inputs ?? {})) {
    if (none === 'page' || instance.inputs.some(input => input.key === key)) continue;
    const [published, source] = withSource(rules, next, open, { key, dimension, shape }, from ?? rules.record.panel, live);
    next = published.map(entry => entry.instance.id === instance.id ? withInputs(entry, [...entry.instance.inputs, followInput(source, key, uses?.[key] === 'highlight' ? 'highlight' : undefined)]) : entry);
  }
  return next;
}
export function graphOf(rules: PanelSlotRules, { entries, notice }: PanelState, live: Live): MenuViewPanels | null {
  if (notice === 'unreadable') return null;
  const { record } = rules;
  const users = entries.filter(entry => entry.by === 'user');
  const written = entries.flatMap(entry => {
    if (entry.by === 'user') return [entry];
    const panel = declOf(rules, entry.instance);
    const renamed = panel && entry.instance.id !== freeId(rules, users, panel.key);
    return renamed || (notice === 'replaced' && record.always && panel?.beside !== undefined) ? [byUser(rules, entry.instance)] : [];
  });
  if (!written.length && notice !== 'replaced') return null;
  const list = written.filter(entry => entry.draft).reduce<Entries>((next, entry) => listFollows(rules, next, entries, entry, live), written);
  const instances = list.map(({ instance }) => instance);
  return { version: 1, instances: record.always && !instances.some(({ id }) => id === record.id) ? [bare(record.id, record.panel), ...instances] : instances };
}
/** A held list can be long and is asked about several times a render. A stored value never changes in place, so each is read once. */
const readable = new WeakMap<AnalysisSelection, boolean>();
export function heldReads(value: AnalysisSelection): boolean {
  const known = readable.get(value) ?? heldSelectionProblem(value) === null;
  readable.set(value, known);
  return known;
}
/** The wire check looks only at the shape of a list that reads, so it gets a short one for it. */
const ANY_HELD_SET: AnalysisSelection = { shape: 'set', values: ['held'] };
const withShortHolds = (graph: MenuViewPanels): MenuViewPanels => ({ ...graph, instances: graph.instances.map(instance => ({ ...instance,
  inputs: instance.inputs.map(input => input.mode === 'hold' && input.value.shape === 'set' && heldReads(input.value) ? { ...input, value: ANY_HELD_SET } : input) })) });
/** Why a graph cannot be saved. The only place that reads what the wire check says. */
export function graphRefusal(graph: MenuViewPanels): 'instances' | 'inputs' | 'cycle' | 'invalid' | null {
  if (graph.instances.length > PANEL_INSTANCES_MAX) return 'instances';
  if (graph.instances.some(({ inputs }) => inputs.length > PANEL_INSTANCE_INPUTS_MAX)) return 'inputs';
  const problem = invalidMenuViewPanels(withShortHolds(graph));
  return !problem ? null : problem === 'panels connections must not contain a filter cycle' ? 'cycle' : 'invalid';
}
/** A kept arrangement is checked at the role's depth too, where a following panel names the role itself. */
function limitOf(rules: PanelSlotRules, state: PanelState, now: PanelNow): PanelRefusal | null {
  for (const depth of state.kept && rules.record.role ? [now.depth, rules.record.role.depth] : [now.depth]) {
    const graph = graphOf(rules, state, depth === now.depth ? now : { depth, uses: now.uses });
    const refused = graph && graphRefusal(graph);
    if (refused) return refused;
  }
  return null;
}

// ---- what goes away unsaved

/**
 * What each gesture leaves on the panel it adds or changes (#4638), the only list of them: `costly` is hard to make again, `easy` takes one gesture.
 * The other gestures leave nothing: the address keeps what they did, or nothing is lost.
 */
const UNSAVED: { readonly [kind in PanelEvent['kind']]?: UnsavedPanels } = { chart: 'costly', edit: 'costly', add: 'easy', hold: 'easy', narrow: 'easy', follow: 'easy' };
/** The level goes up only: a value held in a changed panel does not make the change easy. */
const marked = (entry: PanelEntry, unsaved: UnsavedPanels | undefined): PanelEntry =>
  !unsaved || entry.unsaved === unsaved || entry.unsaved === 'costly' ? entry : { ...entry, unsaved };
/** What a panel reads, as one text. Only this decides whether two instances are the same panel (#4638): key order, a name for the source that publishes anyway, a declared `use` and the source of a held value make no difference. */
function readsOf(rules: PanelSlotRules, open: Entries, entry: PanelEntry, now: PanelNow): string {
  // Whether the source can draw now is no difference of the panel that names it.
  const live: Live = { depth: now.depth };
  const { id } = entry.instance;
  const { inputs } = (entry.draft && listFollows(rules, open.map(other => other.instance.id === id ? entry : other), open, entry, live).find(({ instance }) => instance.id === id)?.instance) || entry.instance;
  const panel = declOf(rules, entry.instance);
  const sourceOf = ({ key, from }: PanelInstanceInput) => {
    const source = open.find(other => !isRecord(rules, other) && other.instance.id === from.slice(0, from.indexOf('.')))?.instance.id;
    const { charts: [chart] } = publishing(rules, open, panel?.inputs[key]?.from ?? rules.record.panel, live);
    return source === undefined || source === chart?.id ? null : source;
  };
  return JSON.stringify(inputs.map(input => [
    input.key, input.use ?? now.uses?.[storedPanel(entry.instance) ?? '']?.[input.key] ?? 'filter',
    input.mode === 'follow' ? ['follow', sourceOf(input)] : input.value.shape === 'set' ? ['set', [...input.value.values].sort()] : ['range', input.value.from, input.value.to],
  ] as const).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
}
function samePanel(rules: PanelSlotRules, open: Entries, left: PanelEntry, right: PanelEntry, now: PanelNow): boolean {
  const a = left.instance.source, b = right.instance.source;
  const source = a.kind === 'chart' ? b.kind === 'chart' && sameChartConfig(a.config, b.config) : b.kind === 'declared' && a.panel === b.panel;
  return source && readsOf(rules, open, left, now) === readsOf(rules, open, right, now);
}
/**
 * How hard the panel's unsaved work is to make again, or nothing (#4638). A panel a view holds counts while it differs from what is held. One no view
 * holds counts by itself: a made chart is `costly`, and a list panel is `easy` again once an edit is undone to what the list adds.
 */
function levelOf(rules: PanelSlotRules, open: Entries, entry: PanelEntry, now: PanelNow): UnsavedPanels | undefined {
  const { instance, inView, unsaved } = entry;
  if (isRecord(rules, entry)) return undefined;
  if (inView) return unsaved && !samePanel(rules, open, entry, { instance: inView.panel, by: 'user' }, now) ? unsaved : undefined;
  if (instance.source.kind === 'chart') return UNSAVED.chart;
  return unsaved === 'costly' && samePanel(rules, open, entry, byUser(rules, bare(instance.id, instance.source.panel)), now) ? 'easy' : unsaved;
}
/** Leaves on the entry only the level that still counts, so a later gesture starts from there. */
function rated(rules: PanelSlotRules, open: Entries, entry: PanelEntry, now: PanelNow): PanelEntry {
  const { unsaved, ...rest } = entry, level = levelOf(rules, open, entry, now);
  return level === unsaved ? entry : { ...rest, ...(level && { unsaved: level }) };
}
/** A view let go of the panel. What it held is not made by one gesture, unless it is what the list adds. */
function released(entry: PanelEntry): PanelEntry {
  const { inView, ...rest } = entry;
  return inView ? { ...rest, unsaved: entry.unsaved ?? 'costly' } : entry;
}
/** The panels once no view holds them. */
export const unheld = (state: PanelState): PanelState => ({ ...state, entries: state.entries.map(released), closed: [] });
function inGraph(stored: MenuViewPanels | null, id: string): InView | undefined {
  const place = stored?.instances.findIndex(instance => instance.id === id) ?? -1, panel = stored?.instances[place];
  return panel && { panel, place };
}
/**
 * The panels as the graph `stored` holds them; one it does not list was made after it was taken. A user's panel that differs from it was changed after
 * it was taken, also when that change led back to what was held before and so left no mark. A chart made since under the id of a closed one is not in it.
 */
const heldAs = (rules: PanelSlotRules, entries: Entries, stored: MenuViewPanels | null, now: PanelNow, taken: Entries = entries): Entries => entries.map(entry => {
  const { id } = entry.instance, was = taken.find(other => other.instance.id === id);
  const inView = was && was.made !== entry.made ? undefined : inGraph(stored, id);
  return inView ? rated(rules, entries, { ...entry, inView, ...(entry.by === 'user' && { unsaved: entry.unsaved ?? 'costly' }) }, now) : released(entry);
});
const sameEntry = (left: PanelEntry, right: PanelEntry) => left.instance.id === right.instance.id && left.made === right.made;
/** The closed panels once `target` is one of them. A second one of the same name still misses what the view holds of the first. */
function closing({ closed }: PanelState, target: PanelEntry): Entries {
  const before = closed.find(gone => sameEntry(gone, target));
  return [...closed.filter(other => other !== before), target.inView || !before ? target : before];
}
/** A closed panel that is back as the view holds it, among the open ones in the order of the view, is the view's again. Where the address puts the one it opens is no difference. */
function returned(rules: PanelSlotRules, state: PanelState, now: PanelNow): PanelState {
  let { entries, closed } = state;
  for (const gone of state.closed) {
    const { inView } = gone, at = entries.findIndex(entry => !entry.inView && sameEntry(entry, gone)), back = entries[at];
    if (!inView || !back || !samePanel(rules, entries, back, { instance: inView.panel, by: 'user' }, now)) continue;
    if (back.by === 'user' && entries.some((entry, index) => entry.inView && index < at !== entry.inView.place < inView.place)) continue;
    const { unsaved: _unsaved, ...rest } = back;
    entries = entries.map(entry => entry === back ? { ...rest, inView } : entry);
    closed = closed.filter(other => other !== gone);
  }
  return entries === state.entries ? state : { ...state, entries, closed };
}
/** The closed panels after a save took `taken` and stored it: one it lists was closed afterwards, and one it does not list is over. */
const closedSince = ({ entries, closed }: PanelState, stored: MenuViewPanels | null, taken: Entries | undefined): Entries => closed.flatMap(gone => {
  const inView = inGraph(stored, gone.instance.id);
  return inView && !entries.some(entry => sameEntry(entry, gone)) && (!taken || taken.some(entry => sameEntry(entry, gone))) ? [{ ...gone, inView }] : [];
});
/**
 * The hardest to make again of what the user made, no view holds and the address alone would not open again. A panel of the view the person closed is as
 * easy as adding it. `refused`: a settings edit that could not be applied.
 */
export function unsavedOf(rules: PanelSlotRules, { entries, closed }: PanelState, now: PanelNow, refused: boolean): UnsavedPanels | null {
  if (refused) return UNSAVED.edit ?? null;
  const counted = entries.flatMap(entry => { const level = levelOf(rules, entries, entry, now); return level ? [{ entry, level }] : []; });
  if (counted.some(({ level }) => level === 'costly')) return 'costly';
  if (closed.some(({ inView }) => inView)) return 'easy';
  if (!counted.length) return null;
  const again = new Set<PanelEntry>();
  for (const { instance } of settle(rules, null, now).entries) {
    const panel = declOf(rules, instance);
    const entry = panel && pinOwner(panel, familyOf(rules, entries, panel).filter(other => !again.has(other)));
    if (entry) again.add(entry);
  }
  return counted.some(({ entry }) => entry.inView || !again.has(entry)) ? 'easy' : null;
}

// ---- L2

export const without = (values: readonly string[], gone: (value: string) => boolean) => {
  const rest = values.filter(value => !gone(value));
  return rest.length ? rest : null;
};
/** The pin goes when no following panel is left to answer it. */
function pinPatch(rules: PanelSlotRules, entries: Entries, panel: Declared, page: PanelNow['page']): Patch {
  const { pins } = rules.declaration;
  if (pins === undefined || !pinsOf(rules, page).includes(panel.key) || familyOf(rules, entries, panel).some(takesPin)) return {};
  return { [pins]: without(knownPins(rules, page), pin => pin === panel.key) };
}
/** Every key that would open the closed panel again, and the keys it owns. */
function closePatch(rules: PanelSlotRules, before: Entries, after: Entries, closed: PanelEntry, panel: Declared, { page, depth, status }: PanelNow): Patch {
  const { address, clears = [], marks } = panel;
  const patch: Record<string, string | readonly string[] | null> = {};
  if (marks) {
    const slot = slotOf(rules, closed.instance), first = familyOf(rules, before, panel)[0] === closed;
    patch[marks.key] = without(page[marks.key] ?? [], raw => marks.of ? marks.of(raw, slot) : first);
  }
  if (isRole(panel, depth)) return patch;
  Object.assign(patch, pinPatch(rules, after, panel, page));
  if (familyOf(rules, after, panel).length) return patch;
  for (const owned of clears) patch[owned] = null;
  if (!address) return patch;
  patch[address.item] = address.inherits !== undefined && page[address.inherits]?.length ? address.closed ?? null : null;
  // A panel that inherited this item and is in use keeps it under its own key.
  for (const heir of rules.panels) {
    if (!heir.address || heir.address.inherits !== address.item) continue;
    const inUse = status?.[heir.key] === 'ready' || familyOf(rules, after, heir).some(entry => entry.by === 'user');
    patch[heir.address.item] = inUse ? itemOf(heir, page) : null;
  }
  return patch;
}

// ---- apply

/** Only the keys that change; nothing left is no write. */
function writeOf(page: PanelNow['page'], patch: Patch, replace?: true): PanelWrite | undefined {
  const changed = Object.entries(patch).filter(([key, value]) => {
    const now = page[key] ?? [], next = value === null ? [] : typeof value === 'string' ? [value] : value;
    return now.length !== next.length || now.some((item, index) => item !== next[index]);
  });
  return changed.length ? { patch: Object.fromEntries(changed), ...(replace && { replace }) } : undefined;
}
const heldProblem = (inputs: Declared['inputs'] | undefined, held: Held) => Object.keys(held).length === 0
  || Object.entries(held).some(([key, value]) => inputs?.[key]?.shape !== value.shape || !heldReads(value));
export const notReady = (now: PanelNow, key: string) => now.status?.[key] === 'pending' || now.status?.[key] === 'denied';
/** The declaration whose `beside` slot stands in for an unreadable graph (`unreadable: 'panel'`). */
export const standIn = (rules: PanelSlotRules, { notice, entries }: PanelState, slot: string) =>
  rules.declaration.unreadable === 'panel' && notice === 'unreadable' && !slotsOf(rules, entries).includes(slot) ? rules.panels.find(({ beside }) => beside === slot) : undefined;

interface Outcome { readonly patch?: Patch; readonly replace?: true; readonly reveal?: readonly Reveal[]; readonly change?: Partial<PanelState>; readonly unlimited?: true; /** The panel this gesture added or changed. */ readonly made?: string }

export function apply(rules: PanelSlotRules, given: PanelState | null, now: PanelNow, event: PanelEvent): PanelApplied {
  const state = settle(rules, given, now);
  const { entries, reveal } = state;
  const { page } = now;
  const { pins } = rules.declaration;
  const mode = (entry: PanelEntry) => modeOf(rules, entries, entry);
  const slot = (entry: PanelEntry) => slotOf(rules, entry.instance);
  const show = (...slots: string[]) => slots.map((name): Reveal => ({ slot: name, restoreHidden: true }));
  const bring = (panel: Declared, ...slots: string[]) => show(...slots).map((entry): Reveal => ({ ...entry, ...(panel.forward && { focus: true, exitMaximize: true }) }));
  const pinned = (panel: Declared): Patch => pins === undefined ? {} : { [pins]: [...new Set([...knownPins(rules, page), panel.key])] };
  const done = (list: Entries, { patch = {}, replace, reveal: queue, change, unlimited, made }: Outcome = {}): PanelApplied => {
    const kept = list === entries ? entries : prune(rules, list);
    const next = made === undefined || kept === entries ? kept : kept.map(entry => entry.instance.id === made ? rated(rules, kept, marked(entry, UNSAVED[event.kind]), now) : entry);
    // Closing what the address opened changes the address, not the panels a save would write.
    const edited = !sameEntries(next.filter(entry => entry.by === 'user'), entries.filter(entry => entry.by === 'user'));
    const result: PanelState = { ...state, entries: next, ...(edited && state.notice && { notice: 'replaced' as const }), ...(queue && { reveal: { ...reveal, seq: reveal.seq + 1, queue } }), ...change };
    const refused = edited && !unlimited ? limitOf(rules, result, now) : null;
    if (refused) return { refused };
    const write = writeOf(page, patch, replace);
    return { state: next === entries && !queue && !change ? state : result, ...(write && { write }) };
  };

  switch (event.kind) {
    case 'add': return add(event);
    case 'openItem': return openItem(event);
    case 'select': {
      const panel = byKey(rules, event.panel);
      if (!panel?.address) return { refused: 'unknown' };
      const { address } = panel, family = familyOf(rules, entries, panel);
      // A panel counts once it is listed or stands in for an unreadable graph; it need not draw yet, since the item may be what it lacks.
      const stands = panel.beside !== undefined && standIn(rules, state, panel.beside) !== undefined;
      if (!(family.length || stands) || itemOf(panel, page) === event.item) return { refused: 'unchanged' };
      // Without a link the panel closes: `closed` where something beside it still reads the page, else no key.
      const beside = (address.inherits !== undefined && page[address.inherits]?.length) || stands || family.some(({ instance }) => instance.id !== panel.key);
      return done(entries, { patch: { [address.item]: event.linked ? event.item : beside ? address.closed ?? null : null }, replace: true });
    }
    case 'edit': {
      const edited = entries.find(entry => entry.instance.id === event.instance.id && !isRecord(rules, entry));
      if (!edited) return { refused: 'unknown' };
      const { instance: rawInstance, connections } = event;
      // Restore withheld held values from state so editing a title, use or another connection never overwrites them with [].
      const instance: PanelInstance = {
        ...rawInstance,
        inputs: rawInstance.inputs.map(input => {
          if (input.mode !== 'hold' || input.value.shape !== 'set' || input.value.values.length > 0) return input;
          const kept = edited.instance.inputs.find(
            (other): other is Extract<PanelInstanceInput, { mode: 'hold' }> =>
              other.key === input.key && other.mode === 'hold' && other.value.shape === 'set' && other.value.values.length > 0,
          );
          return kept ? { ...input, value: kept.value } : input;
        }),
      };
      const value = (inputs: PanelInstance['inputs'], key: string) => JSON.stringify(inputs.flatMap(input => input.key === key && input.mode === 'hold' ? [input.value] : []));
      const taken = instance.inputs.filter(({ key, mode }) => mode === 'hold' && value(instance.inputs, key) !== value(edited.instance.inputs, key)).map(({ key }) => key);
      const from = takenFrom(rules, entries, edited, declOf(rules, instance)?.inputs ?? {}, taken, now);
      let next = put(rules, entries, edited, { ...edited, by: 'user', instance, from, ...(connections && { draft: undefined }) });
      // A connection may name what is on screen without being listed yet: an address panel, a fixed role or the reserved record.
      for (const { from } of instance.inputs) {
        const at = from.indexOf('.'), id = from.slice(0, at), key = from.slice(at + 1);
        const input = ruleOf(rules, declOf(rules, instance), key);
        const listed = next.filter(entry => entry.by === 'user' || entry.instance.id !== id);
        if (!input) continue;
        const { dimension, shape, from: panel = rules.record.panel } = input;
        next = withPublisher(rules, listed, entries, id, { key, dimension, shape }, panel, publishing(rules, entries, panel, now).fixed) ?? next;
      }
      return done(next, { made: instance.id, ...(connections && { change: { kept: true } }) });
    }
    case 'chart': {
      const instance = { ...event.instance, id: freeId(rules, entries, event.instance.id) };
      return done(place(rules, entries, { instance, by: 'user', made: {}, ...(event.pinned && { pinned: true as const }) }), { made: instance.id, reveal: show(slotOf(rules, instance)) });
    }
    case 'open': {
      const { outcome, viewId } = event;
      const instances = outcome === 'unreadable' || !outcome ? [] : outcome.instances;
      return { state: { ...fresh(now, state), reveal: { ...reveal, queue: [] }, viewId, heldBy: viewId, notice: outcome === 'unreadable' ? outcome : null, entries: instances.map((instance, place) => ({ instance, by: 'user', ...(viewId !== null && { inView: { panel: instance, place } }) })) } };
    }
    case 'bound': {
      const { viewId, stored, taken } = event;
      const handover = event.handover ?? (viewId === state.viewId ? state.handover : undefined);
      const dropped = viewId === state.viewId ? state.dropped : { ...state.dropped, ids: [] };
      const held = (list: Entries): Entries => stored === undefined ? list : heldAs(rules, list, stored, now, taken);
      const heldBy = stored === undefined ? state.heldBy : viewId ?? (stored && state.heldBy);
      const closed = stored === undefined ? state.closed : closedSince(state, stored, taken);
      if (state.notice !== 'replaced') return { state: viewId === state.viewId && stored === undefined ? state : { ...state, viewId, handover, heldBy, closed, notice: viewId === state.viewId ? state.notice : null, dropped, entries: held(entries) } };
      // The save wrote these panels in place of the unreadable ones. Nothing changes on screen: what the address opened and the save wrote is the user's now.
      const written = graphOf(rules, state, now)?.instances.map((instance): PanelEntry => {
        const entry = entries.find(({ instance: { id } }) => id === instance.id);
        return entry?.by === 'user' ? entry : entry ? byUser(rules, entry.instance) : { instance, by: 'user' };
      });
      return { state: { ...state, viewId, handover, heldBy, closed, notice: null, dropped, entries: byAddress(rules, held(written ?? []), now) } };
    }
    case 'taken': return { state: state.handover === event.handover ? { ...state, handover: undefined } : state };
    case 'show': {
      // After the panels still coming forward, and before one that waits for its item.
      const { queue } = reveal, next: Reveal = { slot: event.slot, ...event.options };
      const waits = queue.findIndex(entry => entry.waits !== undefined), at = waits < 0 ? queue.length : waits;
      return { state: { ...state, reveal: { ...reveal, seq: at === 0 ? reveal.seq + 1 : reveal.seq, queue: [...queue.slice(0, at), next, ...queue.slice(at)] } } };
    }
    case 'revealed':
      return reveal.queue[1] && reveal.queue[1].waits === undefined ? { state: { ...state, reveal: { ...reveal, seq: reveal.seq + 1, queue: reveal.queue.slice(1) } } } : { state };
    case 'hold': case 'narrow': case 'follow': case 'close': case 'pin': case 'unpin': case 'retain': return onSlot(event);
  }

  function add(event: Extract<PanelEvent, { kind: 'add' }>): PanelApplied {
    const panel = byKey(rules, event.panel);
    if (!panel) return { refused: 'unknown' };
    if (panel.role === true || drawnByDepth(panel, now)) return done(entries, { ...('pin' in event && event.pin && { patch: pinned(panel) }), reveal: show(roleSlot(panel)) });
    if (panel.address?.inherits !== undefined && itemOf(panel, page) === null) return { refused: 'notReady' };
    const family = familyOf(rules, entries, panel), pair = family.slice(0, panel.room), full = family.length >= panel.room;
    const last = (wanted: 'follow' | 'hold') => pair.filter(entry => mode(entry) === wanted).at(-1);
    // A lent panel has two names only, so the second takes the other one in either mode. A menu's own following one keeps its released number.
    const second = (event.mode === 'hold' || panel.source !== panel.key) && pair.length > 0 && entries.some(({ instance }) => instance.id === panel.key) ? panel.beside : undefined;
    const added = byUser(rules, bare(freeId(rules, entries, second ?? panel.key), panel.source));
    const beside = place(rules, keepOpen(rules, entries, family), added);
    // A new pair comes forward one after the other. An item panel is already where its item put it.
    const both = bring(panel, slot(added), ...(panel.address ? [] : pair.slice(0, 1).map(slot)));
    if (event.mode === 'hold') {
      if (heldProblem(panel.inputs, event.held)) return { refused: 'value' };
      if (notReady(now, panel.key)) return { refused: 'notReady' };
      const changed = pair.find(entry => mode(entry) === 'hold') ?? (full ? last('follow') : undefined);
      if (!changed && full) return { refused: 'pair' };
      const { id } = (changed ?? added).instance;
      // The panel only the pin opened becomes the user's beside the hold.
      const kept = pinsOf(rules, page).includes(panel.key) ? keepOpen(rules, entries, family.filter(entry => entry !== changed)) : entries;
      const next = holdIn(rules, changed ? put(rules, kept, changed) : beside, id, panel.inputs, event.held, now);
      return done(next, { made: id, patch: pinPatch(rules, next, panel, page), reveal: changed ? bring(panel, slot(changed)) : both });
    }
    const here = event.mode === undefined ? pair.find(takesPin) ?? pair[0] : pair.find(entry => mode(entry) === 'follow');
    if (here) return done(entries, { ...(event.pin && takesPin(here) && { patch: pinned(panel) }), reveal: bring(panel, slot(here)) });
    if (!full) return done(beside, { made: added.instance.id, ...(event.pin && { patch: pinned(panel) }), reveal: both });
    const changed = last('hold');
    return changed ? done(followIn(rules, entries, changed), { made: changed.instance.id, reveal: bring(panel, slot(changed)) }) : { refused: 'pair' };
  }

  function openItem({ panel: key, item, linked = true }: Extract<PanelEvent, { kind: 'openItem' }>): PanelApplied {
    const panel = byKey(rules, key);
    if (!panel?.address) return { refused: 'unknown' };
    const patch: Record<string, string | null> = { [panel.address.item]: item };
    const queue = show(slotsOf(rules, familyOf(rules, entries, panel))[0] ?? key);
    let next = entries;
    for (const heir of rules.panels) {
      if (!heir.address || heir.address.inherits !== panel.address.item) continue;
      patch[heir.address.item] = null;
      const [only, ...others] = familyOf(rules, entries, heir);
      if (only && !others.length) {
        const original = only.instance.id === heir.key;
        if (!original) next = place(rules, next, byUser(rules, bare(heir.key, heir.source)));
        // Another item is a new arrival: an original with nothing beside it is the address's again.
        if (original && mode(only) === 'follow' && itemOf(heir, page) !== item) next = next.map(entry => entry === only ? { instance: only.instance, by: 'address' } : entry);
      }
      if (linked) queue.push({ slot: heir.key, waits: item });
    }
    return done(next, { patch, change: { reveal: { seq: reveal.seq + 1, queue, items: { ...reveal.items, [key]: item } } } });
  }

  function onSlot(event: Exclude<Extract<PanelEvent, { slot: string }>, { kind: 'show' }>): PanelApplied {
    const broken = standIn(rules, state, event.slot);
    if (broken) {
      const copy = byUser(rules, bare(event.slot, broken.source));
      if (event.kind === 'close') return done(entries, { patch: closePatch(rules, entries, entries, copy, broken, now), change: { notice: 'replaced' } });
      if (event.kind === 'follow') return done(place(rules, keepOpen(rules, entries, familyOf(rules, entries, broken)), copy), { made: copy.instance.id });
    }
    // The panel this step draws itself has a pin, and nothing to keep or close.
    const role = rules.panels.find(panel => drawnByDepth(panel, now) && roleSlot(panel) === event.slot);
    if (role) {
      if ((event.kind !== 'pin' && event.kind !== 'unpin') || pins === undefined || pinsOf(rules, page).includes(role.key) === (event.kind === 'pin')) return { refused: 'unchanged' };
      return done(entries, { patch: event.kind === 'pin' ? pinned(role) : { [pins]: without(knownPins(rules, page), pin => pin === role.key) } });
    }
    const target = entries.find(entry => !isRecord(rules, entry) && slot(entry) === event.slot);
    if (!target) return { refused: 'unknown' };
    const panel = declOf(rules, target.instance);
    const family = panel ? familyOf(rules, entries, panel) : [];
    switch (event.kind) {
      case 'hold': {
        if (!panel || heldProblem(panel.inputs, event.held)) return { refused: 'value' };
        if (mode(target) === null) return { refused: 'unreadable' };
        if (notReady(now, panel.key)) return { refused: 'notReady' };
        const next = holdIn(rules, put(rules, entries, target), target.instance.id, panel.inputs, event.held, now, true);
        return done(next, { made: target.instance.id, patch: pinPatch(rules, next, panel, page) });
      }
      case 'narrow': {
        const { instance } = target;
        const left = (key: string, now: AnalysisSelection) => {
          const next = Object.hasOwn(event.held, key) ? event.held[key] : undefined;
          return next?.shape === 'set' && now.shape === 'set' && next.values.length > 0 && next.values.length < now.values.length && next.values.every(id => now.values.includes(id)) ? next : null;
        };
        const inputs = instance.inputs.map(input => {
          const value = input.mode === 'hold' ? left(input.key, input.value) : null;
          return input.mode === 'hold' && value ? { ...input, value } : input;
        });
        if (inputs.every((input, index) => input === instance.inputs[index])) return { refused: 'unchanged' };
        return done(put(rules, entries, target, { ...target, by: 'user', instance: { ...instance, inputs } }), { made: instance.id });
      }
      case 'follow': return mode(target) === 'hold' ? done(followIn(rules, entries, target), { made: target.instance.id }) : { refused: 'unchanged' };
      case 'retain': return done(target.by === 'address' ? put(rules, entries, target) : entries);
      case 'pin':
        if (pins === undefined || !panel || pinsOf(rules, page).includes(panel.key) || pinOwner(panel, family) !== target) return { refused: 'unchanged' };
        return done(target.by === 'address' ? put(rules, entries, target) : entries, { patch: pinned(panel) });
      case 'unpin':
        if (pins === undefined || !panel || !pinsOf(rules, page).includes(panel.key)) return { refused: 'unchanged' };
        return done(keepOpen(rules, entries, family), { patch: { [pins]: without(knownPins(rules, page), pin => pin === panel.key) } });
      case 'close': {
        let next = rehome(rules, entries.filter(entry => entry !== target), [target]);
        const patch = panel && closePatch(rules, entries, next, target, panel, now);
        const [last, ...others] = panel ? familyOf(rules, next, panel) : [];
        // Opening the second of a pair made the original the user's. Alone again it is the address's, if a key opens it under this id or it has no item to show.
        const addressed = panel?.address && panel.beside !== undefined
          && (openersOf(rules, now).some(opener => opener.panel === panel) || (panel.address.inherits !== undefined && itemOf(panel, page) === null));
        if (addressed && last && !others.length && last.instance.id === panel.key && modeOf(rules, next, last) === 'follow') {
          next = next.map(entry => entry === last ? { instance: bare(panel.key, panel.source), by: 'address' } : entry);
        }
        return done(next, { patch, unlimited: true, change: { closed: closing(state, target) } });
      }
    }
  }
}
