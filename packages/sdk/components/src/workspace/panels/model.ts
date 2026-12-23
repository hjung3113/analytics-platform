import {
  heldSelectionProblem, invalidMenuViewPanels, panelOutputRef, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX,
  type AnalysisSelection, type MenuViewPanels, type PanelInstance, type PanelInstanceOutput,
} from '@ap/contracts';
import { followInput, followInstead, freePanelId, holdInput, holdsSelection, resolveHeldInputs, type HeldAnalysisSelection, type SavedViewPanelsOutcome } from '@ap/kernel';

/**
 * Which panels of a workspace are open and what each one reads (#4493). Pure: no React, DOM or storage.
 * Three laws cover most gestures. L1: a page key opens a panel unless a listed one already answers it. L2: closing clears every key
 * that would open the panel again. L3: a save writes the user's panels, and an address panel only if reopening would rename it.
 */

export interface PanelInputRule {
  readonly dimension: string;
  readonly shape: PanelInstanceOutput['shape'];
  /** The panel that publishes this input; the declaration's `source` when omitted. */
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
  /** A fixed role: always open, or open at one depth. */
  readonly role?: true | { readonly depth: number };
  readonly address?: { readonly item: string; readonly inherits?: string; readonly closed?: string };
  /** Page keys this panel owns, cleared with it. */
  readonly clears?: readonly string[];
  /** Marks that open the panel; `of` says whether a mark belongs to the panel in `slot`. */
  readonly marks?: { readonly key: string; readonly of?: (raw: string, slot: string) => boolean };
  /** `false`: «새 패널» offers a hold only while the panel under the declared key is open, every open panel of the family follows and no stand-in for an unreadable graph shows in `beside`; it never offers to follow. Left out, a hold is offered again beside a held panel, and following only while no open panel of the family follows. */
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
  readonly layoutPerView?: boolean;
  /** `'panel'`: an unreadable graph shows its reason in the `beside` slot, where it can be closed or followed, and the hook gives no `notice`. */
  readonly unreadable?: 'panel';
  /** `false`: a pinned panel the user did not open cannot be closed until it is unpinned. */
  readonly closePinned?: false;
  /** `false`: a panel a hold names can be neither closed nor hidden, and `reason` says why. */
  readonly closeSource?: false;
  readonly panels: P;
}
/** One declared panel, with what its rule leaves out filled in. */
interface Declared extends PanelRule {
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
  /** What a hold would take now, by input key; `null` is nothing to hold. Omitted: not known here. */
  readonly hold?: Readonly<Record<string, AnalysisSelection | null>>;
}
export interface PanelEntry {
  readonly instance: PanelInstance;
  readonly by: 'user' | 'address';
  /** Inputs it does not list follow whichever panel publishes now. */
  readonly draft?: true;
  /** A made chart that stays through drill and query. Never saved. */
  readonly pinned?: true;
}
interface Reveal { readonly slot: string; readonly restoreHidden?: true; /** Comes forward once its panel is ready with this item. */ readonly waits?: string }
export interface PanelState {
  readonly owner: string;
  /** `null` right after an Open: the next conditions are taken as they are. */
  readonly settled: { readonly query: string; readonly depth: number | undefined } | null;
  readonly entries: readonly PanelEntry[];
  /** A connection was edited, so drill and query keep every panel. */
  readonly kept: boolean;
  readonly viewId: string | null;
  /** Ties a save answer to this arrangement; an edit keeps it. */
  readonly lifetime: object;
  /** `unreadable`: the graph of `viewId` could not be read. `replaced`: the user changed panels since, and no save has confirmed it. */
  readonly notice: 'unreadable' | 'replaced' | null;
  readonly reveal: { readonly seq: number; readonly queue: readonly Reveal[]; readonly items: Readonly<Record<string, string | null>> };
  readonly dropped: { readonly ids: readonly string[]; readonly seq: number };
}
export type PanelEvent =
  /** `pin` also writes the panel's pin, in the same address change. */
  | { readonly kind: 'add'; readonly panel: string; readonly mode?: 'follow'; readonly pin?: boolean }
  | { readonly kind: 'add'; readonly panel: string; readonly mode: 'hold'; readonly held: Held }
  | { readonly kind: 'hold'; readonly slot: string; readonly held: Held }
  | { readonly kind: 'follow' | 'close' | 'pin' | 'unpin' | 'retain'; readonly slot: string }
  | { readonly kind: 'openItem'; readonly panel: string; readonly item: string; readonly linked?: boolean }
  | { readonly kind: 'select'; readonly panel: string; readonly item: string; readonly linked: boolean }
  | { readonly kind: 'edit'; readonly instance: PanelInstance; readonly connections?: boolean }
  | { readonly kind: 'chart'; readonly instance: PanelInstance; readonly pinned?: boolean }
  | { readonly kind: 'open'; readonly outcome: SavedViewPanelsOutcome; readonly viewId: string | null }
  | { readonly kind: 'bound'; readonly viewId: string | null }
  | { readonly kind: 'revealed' };
export type PanelRefusal = 'unknown' | 'unchanged' | 'unreadable' | 'notReady' | 'value' | 'pair' | 'instances' | 'inputs' | 'invalid';
type Patch = Readonly<Record<string, string | readonly string[] | null>>;
export interface PanelWrite { readonly patch: Patch; readonly replace?: true }
export type PanelApplied = { readonly state: PanelState; readonly write?: PanelWrite } | { readonly refused: PanelRefusal };
export interface OpenPanel {
  readonly slot: string;
  /** The declared key; the stored name when it is not declared; `null` for a made chart. */
  readonly panel: string | null;
  readonly instance: PanelInstance;
  readonly by: PanelEntry['by'];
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
export interface PanelOffer { readonly add: PanelRefusal | null; readonly hold: boolean; readonly follow: boolean }
export interface PanelProjection {
  readonly open: readonly OpenPanel[];
  readonly graph: MenuViewPanels | null;
  readonly offers: { readonly chart: PanelRefusal | null; readonly panels: Readonly<Record<string, PanelOffer>> };
  readonly reveal: { readonly panelId: string; readonly seq: number; readonly restoreHidden?: true } | null;
  /** Pins of panels the opened view lists as missing, and the one replace that removes them. */
  readonly pins: { readonly missing: readonly string[]; readonly write: PanelWrite | null };
}

type Entries = readonly PanelEntry[];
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
  return rules;
}

// ---- what one instance is

const byKey = (rules: PanelSlotRules, key: string) => rules.panels.find(panel => panel.key === key);
const storedPanel = (instance: PanelInstance) => instance.source.kind === 'declared' ? instance.source.panel : null;
/** The declaration an instance belongs to, by its source, or by the id only a second panel has. */
const declOf = (rules: PanelSlotRules, instance: PanelInstance): Declared | undefined => storedPanel(instance) === null ? undefined
  : rules.panels.find(panel => panel.source === storedPanel(instance)) ?? rules.panels.find(panel => panel.beside === instance.id);
const isReserved = (rules: PanelSlotRules, id: string) => id === rules.record.id || id.startsWith(`${rules.record.id}-`);
/** An instance other panels name and nothing draws: the reserved record, or a fixed role. Without an output an input can name, it is a panel. */
function isRecord(rules: PanelSlotRules, instance: PanelInstance): boolean {
  if (declOf(rules, instance)?.role === true) return true;
  return storedPanel(instance) === rules.record.panel
    && (instance.id === rules.record.role?.id || (isReserved(rules, instance.id) && instance.inputs.length === 0
      && (rules.record.always || instance.outputs.some(({ key }) => rules.panels.some(({ inputs }) => inputs[key])))));
}
/** The slot a panel is mounted in. Stored layouts and trend marks name it, so the rule must not change. */
function slotOf(rules: PanelSlotRules, instance: PanelInstance): string {
  const { id } = instance;
  const panel = declOf(rules, instance);
  if (panel && (id === panel.key || (panel.source !== panel.key && id === panel.beside))) return id;
  return `saved-instance-${id.replace(/[^a-z0-9-]/g, char => `_${char.charCodeAt(0).toString(16).padStart(4, '0')}`)}`;
}
const isRole = ({ role }: Declared, depth: number | undefined) => role === true || (role !== undefined && role.depth === depth);
const familyOf = (rules: PanelSlotRules, entries: Entries, panel: Declared) =>
  entries.filter(({ instance }) => declOf(rules, instance) === panel && !isRecord(rules, instance));

function problemOf(rules: PanelSlotRules, entries: Entries, instance: PanelInstance): 'missing' | 'unreadable' | null {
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
const modeOf = (rules: PanelSlotRules, entries: Entries, { instance }: PanelEntry) =>
  problemOf(rules, entries, instance) ? null : holdsSelection(instance) ? 'hold' : 'follow';
function itemOf({ address }: Declared, page: PanelNow['page']): string | null {
  if (!address) return null;
  const own = page[address.item]?.[0];
  if (own !== undefined && own === address.closed) return null;
  return own || (address.inherits !== undefined && page[address.inherits]?.[0]) || null;
}
const pinsOf = (rules: PanelSlotRules, page: PanelNow['page']) => (rules.declaration.pins !== undefined && page[rules.declaration.pins]) || [];

// ---- the list

const bare = (id: string, panel: string): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs: [], outputs: [] });
const withInputs = (entry: PanelEntry, inputs: PanelInstance['inputs']): PanelEntry => ({ ...entry, instance: { ...entry.instance, inputs } });
const freeId = (rules: PanelSlotRules, entries: Entries, base: string) => freePanelId(base, [
  ...entries.map(({ instance }) => instance.id),
  ...[rules.record.role?.id, ...rules.panels.map(({ key, role }) => role === true ? key : undefined)].filter(id => id !== undefined),
]);
/** A panel the user opened. It stays a draft while it has inputs to follow that it does not list. */
function byUser(rules: PanelSlotRules, instance: PanelInstance): PanelEntry {
  const follows = Object.values(declOf(rules, instance)?.inputs ?? {}).some(input => input.none !== 'page');
  return { instance, by: 'user', ...(follows && { draft: true as const }) };
}
function rank(rules: PanelSlotRules, { instance }: PanelEntry): number {
  if (isRecord(rules, instance)) return -1;
  const panel = declOf(rules, instance);
  return panel ? rules.panels.indexOf(panel) * 2 + (instance.id === panel.key ? 0 : 1) : Infinity;
}
/** Inserts without moving what is there: in declaration order, or after the user's panels with the reserved record last. */
function place(rules: PanelSlotRules, entries: Entries, entry: PanelEntry): Entries {
  const reserved = ({ instance }: PanelEntry) => isRecord(rules, instance) && isReserved(rules, instance.id);
  const before = (at: number) => at < 0 ? [...entries, entry] : [...entries.slice(0, at), entry, ...entries.slice(at)];
  if (rules.declaration.order === 'declared') return before(entries.findIndex(other => rank(rules, other) > rank(rules, entry)));
  if (reserved(entry)) return before(entries.findIndex(other => other.by === 'address'));
  const last = entries.filter(other => other.by === 'user' && !reserved(other)).at(-1);
  return before(last ? entries.indexOf(last) + 1 : 0);
}
/** Changes a panel in its place; one the address opened becomes the user's first. */
const put = (rules: PanelSlotRules, entries: Entries, entry: PanelEntry, next: PanelEntry = byUser(rules, entry.instance)) =>
  entry.by === 'user' ? entries.map(other => other === entry ? next : other) : place(rules, entries.filter(other => other !== entry), next);
/** The panels the address opened become the user's, where they are. */
const keepOpen = (rules: PanelSlotRules, entries: Entries, family: Entries) =>
  family.filter(entry => entry.by === 'address').reduce<Entries>((list, entry) => put(rules, list, entry), entries);

const provides = (instance: PanelInstance, output: PanelInstanceOutput) =>
  instance.outputs.every(own => own.key !== output.key || (own.dimension === output.dimension && own.shape === output.shape));
const publish = (entries: Entries, id: string, outputs: readonly PanelInstanceOutput[]): Entries => entries.map(entry => {
  const added = entry.instance.id === id ? outputs.filter(output => !entry.instance.outputs.some(own => own.key === output.key)) : [];
  return added.length ? { ...entry, instance: { ...entry.instance, outputs: [...entry.instance.outputs, ...added] } } : entry;
});
/** The reserved record that offers `outputs`, made or widened as needed. */
function withRecord(rules: PanelSlotRules, entries: Entries, outputs: readonly PanelInstanceOutput[]): readonly [Entries, string] {
  const found = entries.find(({ instance }) => isRecord(rules, instance) && isReserved(rules, instance.id) && outputs.every(output => provides(instance, output)));
  const id = found?.instance.id ?? freeId(rules, entries, rules.record.id);
  return [found ? publish(entries, id, outputs) : place(rules, entries, { instance: { ...bare(id, rules.record.panel), outputs: [...outputs] }, by: 'user' }), id];
}
/** Lists panel `id` with `output`: an open panel, a fixed role or the reserved record. `null` when it cannot offer it. */
function withPublisher(rules: PanelSlotRules, entries: Entries, open: Entries, id: string, output: PanelInstanceOutput): Entries | null {
  const own = entries.find(({ instance }) => instance.id === id);
  if (own) return provides(own.instance, output) ? publish(entries, id, [output]) : null;
  const role = byKey(rules, id)?.role === true ? id : id === rules.record.role?.id || isReserved(rules, id) ? rules.record.panel : null;
  const instance = open.find(entry => entry.instance.id === id)?.instance ?? (role === null ? null : bare(id, role));
  return instance && provides(instance, output) ? publish([{ instance, by: 'user' }], id, [output]).reduce<Entries>((list, entry) => place(rules, list, entry), entries) : null;
}
/** Drops records nothing names. A reserved record of a panel stays whole while any output is named; a fixed role keeps the named ones. */
function prune(rules: PanelSlotRules, entries: Entries): Entries {
  const named = new Set(entries.flatMap(({ instance }) => instance.inputs.map(input => input.from)));
  return entries.flatMap(entry => {
    const { id, outputs } = entry.instance;
    const isNamed = (output: PanelInstanceOutput) => named.has(panelOutputRef(id, output.key));
    const whole = !rules.record.always && isReserved(rules, id) && outputs.some(isNamed);
    const kept = isRecord(rules, entry.instance) ? outputs.filter(output => whole || isNamed(output)) : null;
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
  for (const { instance } of gone) for (const output of instance.outputs) {
    const from = panelOutputRef(instance.id, output.key);
    const named = next.flatMap(entry => entry.instance.inputs.filter(input => input.from === from).map(input => keeps(entry.instance.id, input)));
    if (!named.length) continue;
    const [listed, record] = named.includes(true) ? withRecord(rules, next, [output]) : [next, ''];
    next = listed.map(entry => entry.instance.inputs.some(input => input.from === from) ? withInputs(entry, entry.instance.inputs.flatMap(input =>
      input.from !== from ? [input] : keeps(entry.instance.id, input) ? [{ ...input, from: panelOutputRef(record, output.key) }] : [])) : entry);
  }
  return next;
}
/** Holds `held` in panel `id`; its other inputs and each input's receiving mode stay. */
function holdIn(rules: PanelSlotRules, entries: Entries, id: string, inputs: Declared['inputs'], held: Held): Entries {
  const [next, record] = withRecord(rules, entries, Object.keys(held).flatMap(key => inputs[key] ? [{ key, dimension: inputs[key].dimension, shape: inputs[key].shape }] : []));
  return next.map(entry => {
    if (entry.instance.id !== id) return entry;
    const kept = entry.instance.inputs.map(input => {
      const value = held[input.key];
      return value ? holdInput(record, input.key, value, input.use) : input;
    });
    const added = Object.entries(held).filter(([key]) => !kept.some(input => input.key === key)).map(([key, value]) => holdInput(record, key, value));
    return withInputs(entry, [...kept, ...added]);
  });
}
/** Every hold follows its source again; where no connection means the page, the input goes. */
function followIn(rules: PanelSlotRules, entries: Entries, entry: PanelEntry): Entries {
  const inputs = declOf(rules, entry.instance)?.inputs;
  const { instance } = withInputs(entry, entry.instance.inputs.filter(input => inputs?.[input.key]?.none !== 'page'));
  return put(rules, entries, entry, { ...entry, instance: followInstead(instance) });
}

// ---- L1

function openersOf(rules: PanelSlotRules, page: PanelNow['page']): Opener[] {
  return [
    ...pinsOf(rules, page).flatMap((pin): Opener[] => { const panel = byKey(rules, pin); return panel ? [{ panel, kind: 'pin' }] : []; }),
    ...rules.panels.filter(panel => itemOf(panel, page) !== null).map((panel): Opener => ({ panel, kind: 'item' })),
    ...rules.panels.flatMap((panel): Opener[] => {
      // A mark on an item panel is drawn in it, and does not say which item to open.
      const { key, of } = panel.address ? {} as Partial<NonNullable<PanelRule['marks']>> : panel.marks ?? {};
      const raws = (key !== undefined && page[key]) || [];
      return of ? raws.map(raw => ({ panel, kind: 'mark', slot: slot => of(raw, slot) })) : raws.slice(0, 1).map(() => ({ panel, kind: 'mark' }));
    }),
  ];
}
function answered(rules: PanelSlotRules, entries: Entries, { panel, kind, slot }: Opener): boolean {
  const family = familyOf(rules, entries, panel);
  if (kind === 'pin') return family.length >= panel.room || family.some(entry => modeOf(rules, entries, entry) === 'follow');
  return slot ? family.some(({ instance }) => slot(slotOf(rules, instance))) : family.length > 0;
}
/** An address panel stays while a key opens it, so its id does not change when a sibling closes. */
function byAddress(rules: PanelSlotRules, entries: Entries, page: PanelNow['page']): Entries {
  const users = entries.filter(entry => entry.by === 'user');
  const placed: PanelEntry[] = [];
  for (const opener of openersOf(rules, page)) {
    const { panel, slot = () => true } = opener;
    const open = entries.find(entry => entry.by === 'address' && !placed.includes(entry) && declOf(rules, entry.instance) === panel && slot(slotOf(rules, entry.instance)));
    if (open) { placed.push(open); continue; }
    if (answered(rules, [...users, ...placed], opener)) continue;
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
  owner: now.owner, settled: null, entries: [], kept: false, viewId: null, lifetime: {}, notice: null,
  reveal: { seq: last?.reveal.seq ?? 0, queue: [], items: {} }, dropped: { ids: [], seq: last?.dropped.seq ?? 0 },
});
/** What a drill or a query change leaves open. */
function keepEntries(rules: PanelSlotRules, entries: Entries, keep: Keep, page: PanelNow['page']): Entries {
  const stays = entries.filter(entry => {
    if (entry.by === 'address' || entry.pinned || isRecord(rules, entry.instance)) return true;
    const panel = declOf(rules, entry.instance);
    return keep === 'held' && holdsSelection(entry.instance) && (!panel || familyOf(rules, entries, panel).indexOf(entry) < 2);
  });
  let next: Entries = stays;
  // A following panel its key would open again stays as the address's, under the same id.
  for (const opener of openersOf(rules, page)) {
    if (answered(rules, next, opener)) continue;
    const { panel, slot = () => true } = opener;
    const entry = familyOf(rules, entries, panel).find(other => !next.includes(other) && modeOf(rules, entries, other) === 'follow' && slot(slotOf(rules, other.instance)));
    if (entry) next = [...next, { instance: bare(entry.instance.id, panel.source), by: 'address' }];
  }
  return prune(rules, rehome(rules, next, entries.filter(entry => !next.some(({ instance }) => instance.id === entry.instance.id))));
}
const slotsOf = (rules: PanelSlotRules, entries: Entries) => entries.filter(({ instance }) => !isRecord(rules, instance)).map(({ instance }) => slotOf(rules, instance));

function settleReveal(rules: PanelSlotRules, { reveal, entries }: PanelState, now: PanelNow): PanelState['reveal'] {
  const own = rules.panels.filter(({ address }) => address && address.inherits === undefined);
  const items = Object.fromEntries(own.map(panel => [panel.key, itemOf(panel, now.page)]));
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
  const keep = before.kept || !(queried || drilled) ? 'all' : rules.declaration.keep[queried ? 'query' : 'depth'] ?? 'all';
  if (keep !== 'all') next = { ...next, entries: keepEntries(rules, next.entries, keep, now.page), lifetime: {} };
  const entries = byAddress(rules, next.entries, now.page);
  if (entries !== next.entries) next = { ...next, entries };
  if (keep !== 'all') {
    const open = slotsOf(rules, entries);
    const ids = slotsOf(rules, before.entries).filter(slot => !open.includes(slot));
    if (ids.length) next = { ...next, dropped: { ids, seq: before.dropped.seq + 1 } };
  }
  const reveal = settleReveal(rules, next, now);
  return reveal === next.reveal ? next : { ...next, reveal };
}

// ---- L3

/** Lists what a draft follows now: the open panel that publishes it, else the fixed role, else the reserved record. */
function listFollows(rules: PanelSlotRules, list: Entries, open: Entries, { instance }: PanelEntry, depth: number | undefined): Entries {
  let next = list;
  for (const [key, { dimension, shape, none, from }] of Object.entries(declOf(rules, instance)?.inputs ?? {})) {
    if (none === 'page' || instance.inputs.some(input => input.key === key)) continue;
    const output: PanelInstanceOutput = { key, dimension, shape };
    const panel = from ?? rules.record.panel, { role } = rules.record;
    // A chart under a reserved-looking id would turn into the hidden record with this output, so it is not named.
    const drawn = open.find(({ instance: other }) => storedPanel(other) === panel && !isRecord(rules, other) && !isReserved(rules, other.id) && provides(other, output));
    const live = drawn?.instance.id ?? (byKey(rules, panel)?.role === true ? panel : panel === rules.record.panel && role?.depth === depth ? role?.id : undefined);
    const listed = live === undefined ? null : withPublisher(rules, next, open, live, output);
    const [published, source] = listed && live !== undefined ? [listed, live] : withRecord(rules, next, [output]);
    next = published.map(entry => entry.instance.id === instance.id ? withInputs(entry, [...entry.instance.inputs, followInput(source, key)]) : entry);
  }
  return next;
}
function graphOf(rules: PanelSlotRules, { entries, notice }: PanelState, depth: number | undefined): MenuViewPanels | null {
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
  const list = written.filter(entry => entry.draft).reduce<Entries>((next, entry) => listFollows(rules, next, entries, entry, depth), written);
  const instances = list.map(({ instance }) => instance);
  return { version: 1, instances: record.always && !instances.some(({ id }) => id === record.id) ? [bare(record.id, record.panel), ...instances] : instances };
}
/** A kept arrangement is checked at the role's depth too, where a following panel names the role itself. */
function limitOf(rules: PanelSlotRules, state: PanelState, now: PanelNow): PanelRefusal | null {
  for (const depth of state.kept && rules.record.role ? [now.depth, rules.record.role.depth] : [now.depth]) {
    const graph = graphOf(rules, state, depth);
    if (!graph) continue;
    if (graph.instances.length > PANEL_INSTANCES_MAX) return 'instances';
    if (graph.instances.some(({ inputs }) => inputs.length > PANEL_INSTANCE_INPUTS_MAX)) return 'inputs';
    if (invalidMenuViewPanels(graph)) return 'invalid';
  }
  return null;
}

// ---- L2

const without = (values: readonly string[], gone: (value: string) => boolean) => {
  const rest = values.filter(value => !gone(value));
  return rest.length ? rest : null;
};
/** The pin goes when no following panel is left to answer it. */
function pinPatch(rules: PanelSlotRules, entries: Entries, panel: Declared, page: PanelNow['page']): Patch {
  const { pins } = rules.declaration;
  if (pins === undefined || familyOf(rules, entries, panel).some(entry => modeOf(rules, entries, entry) === 'follow')) return {};
  return { [pins]: without(pinsOf(rules, page), pin => pin === panel.key) };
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
  || Object.entries(held).some(([key, value]) => inputs?.[key]?.shape !== value.shape || heldSelectionProblem(value) !== null);
const notReady = (now: PanelNow, key: string) => now.status?.[key] === 'pending' || now.status?.[key] === 'denied';
/** The declaration whose `beside` slot stands in for an unreadable graph (`unreadable: 'panel'`). */
const standIn = (rules: PanelSlotRules, { notice, entries }: PanelState, slot: string) =>
  rules.declaration.unreadable === 'panel' && notice === 'unreadable' && !slotsOf(rules, entries).includes(slot) ? rules.panels.find(({ beside }) => beside === slot) : undefined;

interface Outcome { readonly patch?: Patch; readonly replace?: true; readonly reveal?: readonly Reveal[]; readonly change?: Partial<PanelState>; readonly unlimited?: true }

export function apply(rules: PanelSlotRules, given: PanelState | null, now: PanelNow, event: PanelEvent): PanelApplied {
  const state = settle(rules, given, now);
  const { entries, reveal } = state;
  const { page, depth } = now;
  const { pins } = rules.declaration;
  const mode = (entry: PanelEntry) => modeOf(rules, entries, entry);
  const slot = (entry: PanelEntry) => slotOf(rules, entry.instance);
  const show = (...slots: string[]) => slots.map((name): Reveal => ({ slot: name, restoreHidden: true }));
  const done = (list: Entries, { patch = {}, replace, reveal: queue, change, unlimited }: Outcome = {}): PanelApplied => {
    const next = list === entries ? entries : prune(rules, list);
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
      const edited = entries.find(({ instance }) => instance.id === event.instance.id && !isRecord(rules, instance));
      if (!edited) return { refused: 'unknown' };
      const { instance, connections } = event;
      let next = put(rules, entries, edited, { ...edited, by: 'user', instance, ...(connections && { draft: undefined }) });
      // A connection may name what is on screen without being listed yet: an address panel, a fixed role or the reserved record.
      for (const { from } of instance.inputs) {
        const at = from.indexOf('.'), id = from.slice(0, at), key = from.slice(at + 1);
        const input = rules.panels.map(({ inputs }) => inputs[key]).find(rule => rule !== undefined);
        const listed = next.filter(entry => entry.by === 'user' || entry.instance.id !== id);
        if (input) next = withPublisher(rules, listed, entries, id, { key, dimension: input.dimension, shape: input.shape }) ?? next;
      }
      return done(next, connections ? { change: { kept: true } } : {});
    }
    case 'chart': {
      const instance = { ...event.instance, id: freeId(rules, entries, event.instance.id) };
      return done(place(rules, entries, { instance, by: 'user', ...(event.pinned && { pinned: true as const }) }), { reveal: show(slotOf(rules, instance)) });
    }
    case 'open': {
      const { outcome, viewId } = event;
      const instances = outcome === 'unreadable' || !outcome ? [] : outcome.instances;
      return { state: { ...fresh(now, state), reveal: { ...reveal, queue: [] }, viewId, notice: outcome === 'unreadable' ? outcome : null, entries: instances.map(instance => ({ instance, by: 'user' })) } };
    }
    case 'bound': {
      const { viewId } = event;
      if (state.notice !== 'replaced') return { state: viewId === state.viewId ? state : { ...state, viewId, notice: null } };
      // The save wrote these panels in place of the unreadable ones: from here they are a graph like any other.
      const written = graphOf(rules, state, depth)?.instances.map((instance): PanelEntry =>
        ({ instance, by: 'user', ...(entries.some(entry => entry.pinned && entry.instance.id === instance.id) && { pinned: true as const }) }));
      return { state: { ...state, viewId, notice: null, entries: byAddress(rules, written ?? [], page) } };
    }
    case 'revealed':
      return reveal.queue[1] && reveal.queue[1].waits === undefined ? { state: { ...state, reveal: { ...reveal, seq: reveal.seq + 1, queue: reveal.queue.slice(1) } } } : { state };
    case 'hold': case 'follow': case 'close': case 'pin': case 'unpin': case 'retain': return onSlot(event);
  }

  function add(event: Extract<PanelEvent, { kind: 'add' }>): PanelApplied {
    const panel = byKey(rules, event.panel);
    if (!panel) return { refused: 'unknown' };
    if (isRole(panel, depth)) return done(entries, { reveal: show(panel.key) });
    if (panel.address?.inherits !== undefined && itemOf(panel, page) === null) return { refused: 'notReady' };
    const family = familyOf(rules, entries, panel), pair = family.slice(0, panel.room), full = family.length >= panel.room;
    const last = (wanted: 'follow' | 'hold') => pair.filter(entry => mode(entry) === wanted).at(-1);
    const second = event.mode === 'hold' && pair.length > 0 && entries.some(({ instance }) => instance.id === panel.key) ? panel.beside : undefined;
    const added = byUser(rules, bare(freeId(rules, entries, second ?? panel.key), panel.source));
    const beside = place(rules, keepOpen(rules, entries, family), added);
    // A new pair comes forward one after the other. An item panel is already where its item put it.
    const both = show(slot(added), ...(panel.address ? [] : pair.slice(0, 1).map(slot)));
    if (event.mode === 'hold') {
      if (heldProblem(panel.inputs, event.held)) return { refused: 'value' };
      if (notReady(now, panel.key)) return { refused: 'notReady' };
      const changed = pair.find(entry => mode(entry) === 'hold') ?? (full ? last('follow') : undefined);
      if (!changed && full) return { refused: 'pair' };
      const next = holdIn(rules, changed ? put(rules, entries, changed) : beside, (changed ?? added).instance.id, panel.inputs, event.held);
      return done(next, { patch: pinPatch(rules, next, panel, page), reveal: changed ? show(slot(changed)) : both });
    }
    const here = event.mode === undefined ? pair[0] : pair.find(entry => mode(entry) === 'follow');
    if (here) return done(entries, { reveal: show(slot(here)) });
    if (!full) return done(beside, { ...(event.pin && pins !== undefined && { patch: { [pins]: [...new Set([...pinsOf(rules, page), panel.key])] } }), reveal: both });
    const changed = last('hold');
    return changed ? done(followIn(rules, entries, changed), { reveal: show(slot(changed)) }) : { refused: 'pair' };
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

  function onSlot(event: Extract<PanelEvent, { slot: string }>): PanelApplied {
    const broken = standIn(rules, state, event.slot);
    if (broken) {
      const copy = byUser(rules, bare(event.slot, broken.source));
      if (event.kind === 'close') return done(entries, { patch: closePatch(rules, entries, entries, copy, broken, now), change: { notice: 'replaced' } });
      if (event.kind === 'follow') return done(place(rules, keepOpen(rules, entries, familyOf(rules, entries, broken)), copy));
    }
    const target = entries.find(entry => !isRecord(rules, entry.instance) && slot(entry) === event.slot);
    if (!target) return { refused: 'unknown' };
    const panel = declOf(rules, target.instance);
    const family = panel ? familyOf(rules, entries, panel) : [];
    switch (event.kind) {
      case 'hold': {
        if (!panel || heldProblem(panel.inputs, event.held)) return { refused: 'value' };
        if (mode(target) === null) return { refused: 'unreadable' };
        if (notReady(now, panel.key)) return { refused: 'notReady' };
        const next = holdIn(rules, put(rules, entries, target), target.instance.id, panel.inputs, event.held);
        return done(next, { patch: pinPatch(rules, next, panel, page) });
      }
      case 'follow': return mode(target) === 'hold' ? done(followIn(rules, entries, target)) : { refused: 'unchanged' };
      case 'retain': return done(target.by === 'address' ? put(rules, entries, target) : entries);
      case 'pin':
        if (pins === undefined || !panel || pinsOf(rules, page).includes(panel.key) || family.find(entry => mode(entry) === 'follow') !== target) return { refused: 'unchanged' };
        return done(entries, { patch: { [pins]: [...pinsOf(rules, page), panel.key] } });
      case 'unpin':
        if (pins === undefined || !panel || !pinsOf(rules, page).includes(panel.key)) return { refused: 'unchanged' };
        return done(keepOpen(rules, entries, family), { patch: { [pins]: without(pinsOf(rules, page), pin => pin === panel.key) } });
      case 'close': {
        let next = rehome(rules, entries.filter(entry => entry !== target), [target]);
        const patch = panel && closePatch(rules, entries, next, target, panel, now);
        const [last, ...others] = panel ? familyOf(rules, next, panel) : [];
        if (panel?.address && last && !others.length && last.instance.id === panel.key && modeOf(rules, next, last) === 'follow') {
          next = next.map(entry => entry === last ? { instance: bare(panel.key, panel.source), by: 'address' } : entry);
        }
        return done(next, { patch, unlimited: true });
      }
    }
  }
}

// ---- project

export function project(rules: PanelSlotRules, state: PanelState, now: PanelNow): PanelProjection {
  const { entries, reveal } = state;
  const { declaration } = rules;
  const { page, depth } = now;
  const graph = graphOf(rules, state, depth);
  const instances = entries.map(({ instance }) => instance);
  const pins = pinsOf(rules, page);
  const open = entries.flatMap((entry): OpenPanel[] => {
    const { instance, by } = entry;
    const panel = declOf(rules, instance);
    const item = panel ? itemOf(panel, page) : null;
    const problem = problemOf(rules, entries, instance);
    const hidden = panel && instance.id === panel.key && (isRole(panel, depth) || (panel.address?.inherits !== undefined && item === null && !problem));
    if (isRecord(rules, instance) || hidden) return [];
    const family = panel ? familyOf(rules, entries, panel) : [entry];
    const index = family.indexOf(entry), modes = family.map(other => modeOf(rules, entries, other)), mode = modes[index] ?? null;
    const named = declaration.closeSource === false && instances.some(({ inputs }) => inputs.some(input => input.mode === 'hold' && input.from.startsWith(`${instance.id}.`)));
    const pinned = panel !== undefined && pins.includes(panel.key);
    return [{
      slot: slotOf(rules, instance), panel: panel?.key ?? storedPanel(instance), by, mode, item, index,
      instance: graph?.instances.find(({ id }) => id === instance.id) ?? instance,
      held: resolveHeldInputs(instance, instances).held,
      problem: panel?.beside !== undefined && index > 1 ? 'overflow' : problem,
      numbered: index === 1 && mode !== null && mode === modes[0],
      pin: declaration.pins !== undefined && panel && modes.indexOf('follow') === index ? { pinned } : null,
      closable: !named && !(declaration.closePinned === false && by === 'address' && pinned), followable: mode === 'hold',
      hideable: !named, reason: named ? 'heldSource' : null,
    }];
  });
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
  const missing = pins.filter(pin => open.some(({ panel, problem }) => problem === 'missing' && panel === pin));
  const [first] = reveal.queue;
  return {
    open, graph,
    offers: {
      chart: (graph?.instances.length ?? 0) >= PANEL_INSTANCES_MAX ? 'instances' : null,
      panels: Object.fromEntries(rules.panels.filter(panel => panel.role !== true).map(panel => [panel.key, offer(panel)])),
    },
    reveal: first ? { panelId: first.slot, seq: reveal.seq, ...(first.restoreHidden && { restoreHidden: true }) } : null,
    pins: { missing, write: declaration.pins !== undefined && missing.length ? { patch: { [declaration.pins]: without(pins, pin => missing.includes(pin)) }, replace: true } : null },
  };
}
