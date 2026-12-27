import {
  EQUIPMENT_SELECTION_DIMENSION, heldSelectionProblem, panelOutputRef,
  type AnalysisSelection, type PanelInstance, type PanelInstanceInput,
} from '@ap/contracts';
import type { SelectionConfirmation } from '@ap/kernel/host';
import { declOf, ruleOf, type PanelEntry, type PanelSlotRules } from './model';

export type HeldConfirm = (ids: readonly string[]) => SelectionConfirmation;
export type HeldConfirmProblem = 'checking' | 'unconfirmed' | 'checkFailed';
type HeldSetInput = Extract<PanelInstanceInput, { mode: 'hold' }> & { readonly value: Extract<AnalysisSelection, { shape: 'set' }> };

const EMPTY_HELD_SET: AnalysisSelection = { shape: 'set', values: [] };

/** A held set can be long and is asked about several times a render, so whether it reads is worked out once per value. */
const readable = new WeakMap<AnalysisSelection, boolean>();
function reads(value: AnalysisSelection): boolean {
  const known = readable.get(value) ?? heldSelectionProblem(value) === null;
  readable.set(value, known);
  return known;
}

/**
 * Whether `input` may name equipment. The stored publisher can be older than the declaration, so either one saying equipment is enough,
 * and a dimension that no declaration knows says nothing.
 */
function mayNameEquipment(rules: PanelSlotRules, instances: readonly PanelInstance[], instance: PanelInstance, input: PanelInstanceInput): boolean {
  const stored = instances.flatMap(other => other.outputs.filter(({ key }) => panelOutputRef(other.id, key) === input.from))[0]?.dimension;
  const declared = ruleOf(rules, declOf(rules, instance), input.key)?.dimension;
  if (stored === EQUIPMENT_SELECTION_DIMENSION || declared === EQUIPMENT_SELECTION_DIMENSION) return true;
  return declared === undefined && !rules.panels.some(({ inputs }) => Object.values(inputs).some(({ dimension }) => dimension === stored));
}

/** Whether this held input must be confirmed by the current session before it can be shown or requested (#4746). */
export function needsConfirmation(
  rules: PanelSlotRules,
  instances: readonly PanelInstance[],
  instance: PanelInstance,
  input: PanelInstanceInput,
): input is HeldSetInput {
  if (input.mode !== 'hold' || input.value.shape !== 'set') return false;
  return mayNameEquipment(rules, instances, instance, input) && reads(input.value);
}

/** All held equipment ID lists across `instances` that require confirmation in this session. */
export function heldEquipmentLists(rules: PanelSlotRules, instances: readonly PanelInstance[]): readonly (readonly string[])[] {
  const lists: (readonly string[])[] = [];
  for (const instance of instances) {
    for (const input of instance.inputs) {
      if (needsConfirmation(rules, instances, instance, input)) lists.push(input.value.values);
    }
  }
  return lists;
}

/** The way out a panel offers for its confirmation problem: ask again, keep what is confirmed, or none. */
export type HeldConfirmAction = 'retry' | 'keepConfirmed';

/** Withholds every not-ok held equipment set on `instance`, keeping mode, key, from and use with an empty set. */
export function withholdInstance(
  rules: PanelSlotRules,
  instances: readonly PanelInstance[],
  instance: PanelInstance,
  confirm: HeldConfirm,
): PanelInstance {
  let changed = false;
  const inputs = instance.inputs.map(input => {
    if (!needsConfirmation(rules, instances, instance, input)) return input;
    if (confirm(input.value.values).status === 'ok') return input;
    changed = true;
    return { ...input, value: EMPTY_HELD_SET };
  });
  return changed ? { ...instance, inputs } : instance;
}

/** `entries` as a screen may show them. The same list when nothing is withheld, and the same entry when nothing in it is. */
export function shownEntries(rules: PanelSlotRules, entries: readonly PanelEntry[], confirm: HeldConfirm | undefined): readonly PanelEntry[] {
  if (!confirm) return entries;
  const instances = entries.map(({ instance }) => instance);
  const shown = entries.map(entry => {
    const instance = withholdInstance(rules, instances, entry.instance, confirm);
    return instance === entry.instance ? entry : { ...entry, instance };
  });
  return shown.some((entry, index) => entry !== entries[index]) ? shown : entries;
}

/** Panel confirmation problem across its held inputs: unconfirmed before checkFailed before checking. */
export function heldConfirmationProblem(
  rules: PanelSlotRules,
  instances: readonly PanelInstance[],
  instance: PanelInstance,
  confirm: HeldConfirm,
): HeldConfirmProblem | null {
  let problem: HeldConfirmProblem | null = null;
  for (const input of instance.inputs) {
    if (!needsConfirmation(rules, instances, instance, input)) continue;
    const { status } = confirm(input.value.values);
    if (status === 'unconfirmed') return 'unconfirmed';
    if (status === 'failed') problem = 'checkFailed';
    else if (status === 'checking' && problem === null) problem = 'checking';
  }
  return problem;
}

/** Narrowed held values for «확인된 설비만 유지»: confirmed IDs in stored order per unconfirmed input, or `null` if any has none. */
export function narrowedHolds(
  rules: PanelSlotRules,
  instances: readonly PanelInstance[],
  instance: PanelInstance,
  confirm: HeldConfirm,
): Readonly<Record<string, AnalysisSelection>> | null {
  const next: Record<string, AnalysisSelection> = {};
  let count = 0;
  for (const input of instance.inputs) {
    if (!needsConfirmation(rules, instances, instance, input)) continue;
    const verdict = confirm(input.value.values);
    if (verdict.status !== 'unconfirmed') continue;
    const kept = input.value.values.filter(id => verdict.confirmed.has(id));
    if (!kept.length) return null;
    next[input.key] = { shape: 'set', values: kept };
    count += 1;
  }
  return count > 0 ? next : null;
}

export function heldConfirmAction(
  rules: PanelSlotRules,
  instances: readonly PanelInstance[],
  instance: PanelInstance,
  confirm: HeldConfirm,
): HeldConfirmAction | null {
  const problem = heldConfirmationProblem(rules, instances, instance, confirm);
  const verdicts = instance.inputs.flatMap(input => needsConfirmation(rules, instances, instance, input) ? [confirm(input.value.values)] : []);
  if (problem === 'unconfirmed') return verdicts.every(({ status, confirmed }) => status !== 'unconfirmed' || confirmed.size > 0) ? 'keepConfirmed' : null;
  return problem === 'checkFailed' && verdicts.some(({ retryable }) => retryable) ? 'retry' : null;
}
