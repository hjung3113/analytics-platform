import { EQUIPMENT_SELECTION_DIMENSION, heldSelectionProblem, invalidMenuViewPanels, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX, type AnalysisSelection, type MenuViewPanels, type PanelInstance, type PanelInstanceInput, type PanelInstanceOutput } from '@ap/contracts';
import { followInput, followInstead, freePanelId, holdInput, holdsSelection, namesInstance, resolveHeldInputs, type AnalysisSelectionChip, type HeldAnalysisSelection } from '@ap/kernel';
import { MOTION_EQUIPMENT_KEY } from '../../endpoints';
import { panelDeclarations } from './panelDeclaration';
import { CATALOG_IDS, type Step } from './stepped';

/**
 * `heldFrom` keeps the drawn source visible while the table holds (#2862 R C7). It is session memory and is not saved.
 * A hold that names the drawn chart itself is read from the saved graph instead (`holdsFrom`).
 * `implicitFollow` follows the current publisher while an added table is a draft; saved inputs are explicit.
 * `pinned`: a chart made from settings with «추가하면 고정» stays through drill and query changes (#2761). Mounted state only: a saved view
 * stores the v1 instance, so a reopened chart is not pinned.
 */
export type AddedPanel = { slot: string; instance: PanelInstance; heldFrom?: string; implicitFollow?: true; pinned?: true };
export type PanelConfiguration = { viewId?: string; followingTable?: PanelInstance; pinSlots?: ReadonlyMap<string, string> } & (
  | { kind: 'default' | 'unreadable' }
  /** `sources`: the output-only instances held inputs name, kept as restored and never drawn (#2862). */
  | { kind: 'custom'; added: readonly AddedPanel[]; sources: readonly PanelInstance[]; connectionsEdited?: true });
export const defaultPanels: PanelConfiguration = { kind: 'default' };
export type CustomPanels = Extract<PanelConfiguration, { kind: 'custom' }>;
export const noPanels: CustomPanels = { kind: 'custom', added: [], sources: [] };
/** How a panel is added: from the toolbar or a pin (no intent) an open panel keeps its inputs; «새 패널» states follow or hold (#2862 R C5). */
export type AddIntent = { mode: 'follow' } | { mode: 'hold'; held: Readonly<Record<string, AnalysisSelection>>; from?: string };

/**
 * The output-only equipment channel for a hold (#2862) or for a default follow without a drawn chart.
 * It is saved while an input names it. A restored source is recognised by the reserved id, the «모듈 동작» declaration and no inputs.
 */
export const HELD_SOURCE_ID = 'held-source';
export const heldOutput = { key: MOTION_EQUIPMENT_KEY, dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } as const;
export const isEquipmentOutput = (output: PanelInstanceOutput) =>
  output.key === heldOutput.key && output.dimension === heldOutput.dimension && output.shape === heldOutput.shape;
export const isHeldSource = (instance: PanelInstance) => (instance.id === HELD_SOURCE_ID || instance.id.startsWith(`${HELD_SOURCE_ID}-`))
  && instance.source.kind === 'declared' && instance.source.panel === panelDeclarations.moduleMotions.id && instance.inputs.length === 0
  // A «모듈 동작» chart saved under such an id but with no equipment output is drawn as a chart (R2 C2).
  && instance.outputs.some(output => output.key === heldOutput.key);
/** Every name the configuration already uses (mounted slots, instance ids, kept sources): one set for every new id (#3164). */
export function takenNames(config: CustomPanels): string[] {
  return [...config.added.flatMap(panel => [panel.slot, panel.instance.id]), ...config.sources.map(source => source.id)];
}

/**
 * Only an exact ID and declaration match restores a canonical slot. The alias prefix and
 * fixed-width UTF-16 escapes keep opaque saved IDs distinct within the workspace alphabet.
 */
export function instanceSlot(instance: PanelInstance): string {
  const { id, source } = instance;
  if (source.kind === 'declared') {
    if (id === 'current' && source.panel === panelDeclarations.moduleMotions.id) return id;
    if (id === source.panel && CATALOG_IDS.some(panel => panel === id)) return id;
  }
  return `saved-instance-${id.replace(/[^a-z0-9-]/g, char => `_${char.charCodeAt(0).toString(16).padStart(4, '0')}`)}`;
}

/** A new instance of declared `panel`, under `slot` or the first free `slot-n` (`taken`: every name already in use). */
export function newPanelInstance(slot: string, panel: string, taken: Iterable<string>): PanelInstance {
  return { id: freePanelId(slot, taken), source: { kind: 'declared', panel }, inputs: [], outputs: [] };
}

/** HW Time's table declares equipment as a filter by default. Keep explicit highlight and the saved publisher. */
export function heldTableInput({ key, from, value, use }: Extract<PanelInstanceInput, { mode: 'hold' }>): PanelInstanceInput {
  return { key, from, mode: 'hold', value, ...(use === 'highlight' ? { use } : {}) };
}

function equipmentHold(sourceId: string, value: AnalysisSelection, use?: PanelInstanceInput['use']): PanelInstanceInput {
  return holdInput(sourceId, heldOutput.key, value, use === 'highlight' ? use : undefined);
}

export function followPanel({ slot, instance }: AddedPanel): AddedPanel {
  return { slot, instance: followInstead(instance) };
}

/** Project the saved panels for one step. Omit the step to validate a configuration carried across drills. */
export function buildSavedPanels(config: CustomPanels, step?: Step, publisher?: PanelInstance): MenuViewPanels;
export function buildSavedPanels(config: PanelConfiguration, step?: Step, publisher?: PanelInstance): MenuViewPanels | null;
export function buildSavedPanels(config: PanelConfiguration, step?: Step, publisher?: PanelInstance): MenuViewPanels | null {
  if (config.kind !== 'custom') return null;
  const followInput = publisher && defaultTableInput(publisher);
  const instances = config.added.flatMap(({ slot, instance, implicitFollow }) => {
    if (step === 4 && slot === 'trend' && !instance.inputs.length && !instance.outputs.length) return [];
    return [implicitFollow && followInput ? { ...instance, inputs: [followInput] } : instance];
  });
  // Only a reference to the equipment output needs the projected publisher.
  if (publisher && followInput && instances.some(({ inputs }) => inputs.some(input => input.from === followInput.from))
    && !config.sources.some(source => source.id === publisher.id)) {
    const existing = instances.findIndex(instance => instance.id === publisher.id);
    if (existing < 0) instances.push(publisher);
    else instances[existing] = publisher;
  }
  return { version: 1, instances: [...instances, ...config.sources.filter(source => namesInstance(instances, source.id))] };
}

export function defaultTableInput(source: PanelInstance): PanelInstanceInput {
  return followInput(source.id, heldOutput.key);
}

/** Whether a held input of a listed panel names instance `id`. Deleting that instance would drop the held values with the connection. */
export function holdsFrom(added: readonly AddedPanel[], id: string): boolean {
  return namesInstance(added.map(({ instance }) => ({ ...instance, inputs: instance.inputs.filter(input => input.mode === 'hold') })), id);
}

/** The source a new hold names: a kept one with the equipment output, or a new one under a free id. */
export function heldSourceFor(config: CustomPanels, { reservedOnly = false } = {}): { sources: readonly PanelInstance[]; id: string; added: boolean } {
  const kept = config.sources.find(source => (!reservedOnly || isHeldSource(source))
    && source.outputs.some(isEquipmentOutput));
  if (kept) return { sources: config.sources, id: kept.id, added: false };
  const id = freePanelId(HELD_SOURCE_ID, takenNames(config));
  const source: PanelInstance = { id, source: { kind: 'declared', panel: panelDeclarations.moduleMotions.id }, inputs: [], outputs: [heldOutput] };
  return { sources: [...config.sources, source], id, added: true };
}

/** Instances of one declared panel this menu may open side by side: the following one and the held one, to compare before and after (#2862 ②). */
export const SAME_PANEL_MAX = 2;
const ofPanel = (config: CustomPanels, id: string) => config.added.filter(({ instance }) => instance.source.kind === 'declared' && instance.source.panel === id);
const freeId = (config: CustomPanels, base: string) => freePanelId(base, takenNames(config));

/** Allocate the instance for a new following raw table. */
export function newFollowingTable(config: PanelConfiguration): PanelInstance {
  const custom = config.kind === 'custom' ? config : noPanels;
  return { id: freeId(custom, 'table'), source: { kind: 'declared', panel: panelDeclarations.table.id }, inputs: [], outputs: [] };
}

/** The raw-table pin is satisfied by a following table or a full pair. */
export function fillsTablePin(tables: readonly { instance?: PanelInstance }[]): boolean {
  return tables.length >= SAME_PANEL_MAX || tables.some(({ instance }) => !instance || !holdsSelection(instance));
}

export function withFollowingTable(config: PanelConfiguration, pinned: boolean): PanelConfiguration {
  const needsTable = pinned && (config.kind !== 'custom' || !fillsTablePin(ofPanel(config, 'table')));
  const followingTable = needsTable ? config.followingTable ?? newFollowingTable(config) : undefined;
  return followingTable === config.followingTable ? config : { ...config, followingTable };
}

const followingEntry = (instance: PanelInstance): AddedPanel => ({ slot: instanceSlot(instance), instance, implicitFollow: true });

/** A hold on the pin-only following table targets its mounted slot: the table becomes an added instance there and stops being the implicit one (#3080). */
export function withFollowingTableAt(config: PanelConfiguration, slot: string): PanelConfiguration {
  const { followingTable } = config;
  if (!followingTable || instanceSlot(followingTable) !== slot) return config;
  const custom = config.kind === 'custom' ? config : { ...noPanels, viewId: config.viewId, followingTable, pinSlots: config.pinSlots };
  if (custom.added.some(panel => panel.slot === slot)) return config;
  return { ...custom, added: [...custom.added, followingEntry(followingTable)], followingTable: undefined };
}

/** If the pin alone would reopen at a different slot, save the mounted table as a v1 instance. */
export function preserveFollowingTable(config: CustomPanels): CustomPanels {
  const { followingTable } = config;
  if (!followingTable || fillsTablePin(ofPanel(config, 'table')) || followingTable.id === newFollowingTable(config).id) return config;
  return { ...config, added: [...config.added, followingEntry(followingTable)] };
}

/**
 * The configuration after adding declared panel `id`, and the slot it opened or changed (`config` null: nothing changes, reveal `slot`).
 * From the toolbar or a pin (no intent) an open panel keeps its inputs. «새 패널» states the mode (#2862):
 * - hold: an open held instance takes the new values; with only a following one open, a second instance holds them beside it (②);
 * - follow: an open following instance is revealed; with only a held one open, a second instance follows beside it (②).
 * With no room for a second instance, the panel's own slot changes mode (R C5).
 */
export function withAdded(config: PanelConfiguration, id: string, step: Step, intent?: AddIntent, targetSlot?: string): { config: CustomPanels | null; slot: string } {
  if (step === 4 && id === 'trend') return { config: null, slot: id };
  const custom = config.kind === 'custom' ? config : noPanels;
  const all = ofPanel(custom, id);
  // Only the first two open; a saved third waits for removal and is never the one changed (R2 C13).
  const same = targetSlot === undefined ? all.slice(0, SAME_PANEL_MAX) : all.filter(panel => panel.slot === targetSlot);
  const put = (panel: AddedPanel, replaced?: AddedPanel, sources = custom.sources) => ({ slot: panel.slot, config: { ...custom, sources,
    added: replaced ? custom.added.map(item => item === replaced ? panel : item) : [...custom.added, panel] } });
  const create = (slot: string) => newPanelInstance(slot, id, takenNames(custom));
  const room = id === 'table' && all.length < SAME_PANEL_MAX;
  if (intent?.mode === 'hold') {
    const source = heldSourceFor(custom);
    const value = intent.held[heldOutput.key];
    const inputs = value ? [equipmentHold(source.id, value)] : [];
    // With two following instances the later one holds, so the first keeps the address's row and page (R C5).
    const target = same.find(panel => holdsSelection(panel.instance)) ?? (room ? undefined : same.at(-1));
    if (target) return put({ slot: target.slot, instance: { ...target.instance, inputs }, heldFrom: intent.from }, target, source.sources);
    // A free id even for the first instance: a restored panel of another declaration may already use the declared one (R C9).
    const instance = { ...create(freeId(custom, same.length ? `${id}-held` : id)), inputs };
    return put({ slot: instanceSlot(instance), instance, heldFrom: intent.from }, undefined, source.sources);
  }
  const following = same.find(panel => !holdsSelection(panel.instance));
  if (following) return { config: null, slot: following.slot };
  const [first] = same;
  if (!first || (intent && room)) {
    if (id === 'table') return put(followingEntry(config.followingTable ?? newFollowingTable(custom)));
    const instance = create(id);
    return put({ slot: targetSlot ?? instanceSlot(instance), instance });
  }
  if (!intent) return { config: null, slot: first.slot };
  // With both table slots held, the later one follows its existing connection.
  const held = same.at(-1) ?? first;
  return put(followPanel(held), held);
}

export function exceedsPanelLimit(panels: MenuViewPanels): boolean {
  return panels.instances.length > PANEL_INSTANCES_MAX;
}

const configurationToValidate = (config: CustomPanels, step: Step) => buildSavedPanels(config, config.connectionsEdited ? undefined : step);

/** Hold the targeted table in its current slot, materializing it if only a pin drew it. */
export function planTableHold(config: PanelConfiguration, slot: string, chip: AnalysisSelectionChip,
  project: (candidate: CustomPanels) => readonly MenuViewPanels[], heldFrom?: string) {
  const { key, dimension, selection } = chip;
  if (key !== heldOutput.key || dimension !== heldOutput.dimension || selection.shape !== heldOutput.shape || heldSelectionProblem(selection)) {
    return { kind: 'refused', reason: 'heldEquipmentOnly' } as const;
  }
  const custom = config.kind === 'custom' ? config : noPanels;
  const target = custom.added.find(panel => panel.slot === slot);
  const instance = target?.instance ?? newPanelInstance(slot, panelDeclarations.table.id, takenNames(custom));
  const source = heldSourceFor(custom);
  const previous = instance.inputs.find(input => input.key === heldOutput.key);
  const inputs = [...instance.inputs.filter(input => input.key !== heldOutput.key), equipmentHold(source.id, selection, previous?.use)];
  const held: AddedPanel = { slot, heldFrom, instance: { ...instance, inputs } };
  const added = target ? custom.added.map(panel => panel === target ? held : panel) : [...custom.added, held];
  const next: CustomPanels = { ...custom, added, sources: source.sources };
  const candidates = project(next);
  if (candidates.some(exceedsPanelLimit)) return { kind: 'refused', reason: 'panelsFull' } as const;
  if (candidates.some(candidate => invalidMenuViewPanels(candidate) !== null)) {
    const reason = inputs.length > PANEL_INSTANCE_INPUTS_MAX ? 'heldInputsFull' : 'heldConfigurationInvalid';
    return { kind: 'refused', reason } as const;
  }
  return { kind: 'held', config: next } as const;
}

export function panelAdditionOverflows(config: PanelConfiguration, step: Step, id: string, intent?: AddIntent): boolean {
  return planAdd(config, id, step, intent).overflows;
}

/**
 * One add as the screen will apply it: `materialize` first gives a panel shown only by a pin its own instance (so a second can sit beside it).
 * Count what would be saved, including required sources. A configuration carried across drills must fit at every step (#2999 C1).
 */
export function planAdd(config: PanelConfiguration, id: string, step: Step, intent?: AddIntent, materialize = false, targetSlot?: string): { config: CustomPanels | null; slot: string; overflows: boolean } {
  // The panel a pin shows is the following one, also beside a held table (R2 C11).
  const base = materialize ? withAdded(config, id, step, { mode: 'follow' }).config : null;
  const added = withAdded(base ?? config, id, step, intent, targetSlot);
  const next = added.config ?? base;
  const overflows = next !== null && exceedsPanelLimit(configurationToValidate(next, step));
  return { config: next, slot: added.slot, overflows };
}

/**
 * Changing the drill step keeps the held tables (their values stand without the source chart, #2862 R C3) and resets the rest. A drawn panel a
 * held input names stays as a hidden source, so the saved graph keeps a valid `from` (R2 C3).
 */
export function keepHeld(config: PanelConfiguration): PanelConfiguration {
  if (config.kind !== 'custom') return defaultPanels;
  // A held table past the two that open stays behind with the rest (R2 C13).
  const held = config.added.filter(panel => holdsSelection(panel.instance) && (panel.instance.source.kind !== 'declared'
    || ofPanel(config, panel.instance.source.panel).indexOf(panel) < SAME_PANEL_MAX));
  const kept = [...held, ...config.added.filter(panel => panel.pinned && !held.includes(panel))];
  if (!kept.length) return defaultPanels;
  const keptInstances = kept.map(panel => panel.instance);
  const named = config.added.filter(panel => !holdsSelection(panel.instance) && !kept.includes(panel) && namesInstance(keptInstances, panel.instance.id)).map(panel => panel.instance);
  return { kind: 'custom', added: kept.map(({ slot, instance, pinned }) => ({ slot, instance, ...(pinned && { pinned }) })), sources: [...config.sources, ...named] };
}

/** A query change resets the panels except pinned charts made from settings (#2761); they read the new query themselves. */
export function keepPinned(config: PanelConfiguration): PanelConfiguration {
  const pinned = config.kind === 'custom' ? config.added.filter(panel => panel.pinned) : [];
  return pinned.length ? { kind: 'custom', added: pinned.map(({ slot, instance }) => ({ slot, instance, pinned: true })), sources: [] } : defaultPanels;
}

/**
 * What one held table reads (#2862): each held input with the dimension its saved source output declares (R C6). `unread` is true when
 * an input names no output, keeps another key, or the shape is not the equipment set this table reads; the table then filters nothing.
 */
export function heldOf(instance: PanelInstance, instances: readonly PanelInstance[]) {
  const resolved = resolveHeldInputs(instance, instances);
  const equipment = resolved.held[heldOutput.key];
  const held: Record<string, HeldAnalysisSelection> = equipment ? { [heldOutput.key]: equipment } : {};
  const unread = resolved.unresolved.length > 0 || Object.keys(resolved.held).some(key => key !== heldOutput.key)
    || (equipment !== undefined && (equipment.dimension !== heldOutput.dimension || equipment.selection.shape !== 'set'));
  const selection = equipment?.selection;
  return { held, unread, count: !unread && selection?.shape === 'set' ? selection.values.length : 0 };
}
