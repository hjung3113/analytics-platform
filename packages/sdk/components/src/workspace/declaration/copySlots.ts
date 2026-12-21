import { panelOutputRef, type MenuViewPanels, type PanelInstance } from '@ap/contracts';
import { holdInput, resolveHeldInputs, type HeldAnalysisSelection, type SavedViewPanelsOutcome } from '@ap/kernel';

export type LinkedCopyTarget<T> =
  | { readonly kind: 'inherit' }
  | { readonly kind: 'off' }
  | { readonly kind: 'target'; readonly value: T };

export type LinkedCopyState =
  | { readonly mode: 'follow' }
  | { readonly mode: 'hold'; readonly time: HeldAnalysisSelection }
  | { readonly mode: 'unreadable' };

export type LinkedCopySlotState = {
  readonly original: 'page' | 'open' | 'closed';
  readonly comparison: LinkedCopyState | null;
};

export type LinkedCopyTime = {
  readonly key: string;
  readonly dimension: string;
};

export type LinkedCopyGraphSpec = {
  readonly publisher: string;
  readonly original: string;
  readonly copy: string;
  readonly source: `${string}/${string}`;
  readonly time: LinkedCopyTime;
};

export type CopyReveal<T extends string = string> = {
  readonly panelId: string;
  readonly seq: number;
  readonly itemId: T;
  readonly restoreHidden?: true;
};

export type CopyRevealState<T extends string = string> = {
  readonly active: CopyReveal<T> | null;
  readonly armedItem: T | null;
  readonly seq: number;
  readonly lastLocalItem: T | null;
};

export type CopyFocusState = {
  readonly actionId: number;
  readonly slot: 'original' | 'local';
} | null;

export type CopyMachineState<T extends string = string> = {
  readonly owner: string;
  readonly addressKey: string | null;
  readonly slots: LinkedCopySlotState;
  readonly lifetime: object;
  readonly graph: MenuViewPanels | null;
  readonly graphKey: string;
  readonly reveal: CopyRevealState<T>;
  readonly focus: CopyFocusState;
  readonly openSeq: number;
  readonly ownerEpoch: number;
  readonly slotSeq: number;
  readonly actionSeq: number;
  readonly focusSeq: number;
};

export type CopyProjection<T extends string = string> = {
  readonly target: T | null;
  readonly originalOpen: boolean;
  readonly originalItem: T | null;
  readonly mappingItem: T | null;
};

export type CopyReconcileInput<T extends string = string> = {
  readonly owner: string;
  readonly addressKey?: string;
  readonly spec: LinkedCopyGraphSpec;
  readonly localPanelId: string;
  readonly originalPanelId: string;
  readonly localItem: T | null;
  readonly target: T | null;
  readonly originalReady: boolean;
  readonly originalDenied?: boolean;
};

export type CopyMachineEvent<T extends string = string> =
  | { readonly kind: 'openLocal'; readonly itemId: T; readonly linked: boolean; readonly isSameEffectiveItem: boolean; readonly addressKey?: string }
  | { readonly kind: 'closeLocal'; readonly addressKey?: string }
  | { readonly kind: 'closeOriginal'; readonly originalOpen: boolean; readonly addressKey?: string }
  | { readonly kind: 'closeComparison'; readonly addressKey?: string }
  | { readonly kind: 'passiveWritten'; readonly addressKey?: string }
  | { readonly kind: 'follow' }
  | { readonly kind: 'hold'; readonly time: HeldAnalysisSelection; readonly originalReady: boolean; readonly hasPeriod: boolean; readonly itemId: T | null }
  | { readonly kind: 'revealPanel'; readonly panelId: string; readonly itemId: T }
  | { readonly kind: 'savedOpen'; readonly outcome: SavedViewPanelsOutcome }
  | { readonly kind: 'focusCompleted'; readonly actionId: number };

export function ownedAddressKey(rawLocal: string | null, rawOverride: string | null): string {
  return JSON.stringify([rawLocal, rawOverride]);
}

export const PAGE_PANELS: LinkedCopySlotState = { original: 'page', comparison: null };
const FOLLOWING: LinkedCopyState = { mode: 'follow' };
const UNREADABLE: LinkedCopyState = { mode: 'unreadable' };

/**
 * Serializes the linked original and held copy slots to a saved-view v1 graph.
 * Returns `null` for page-derived state (no copy, `original === 'page'`) and unreadable copies.
 */
export function serializeLinkedCopyGraph(
  spec: LinkedCopyGraphSpec,
  state: LinkedCopySlotState,
  { originalOpen }: { originalOpen: boolean },
): MenuViewPanels | null {
  if (state.comparison?.mode === 'unreadable' || (state.comparison === null && state.original === 'page')) {
    return null;
  }
  const source = { kind: 'declared', panel: spec.source } as const;
  const publisher: PanelInstance = {
    id: spec.publisher,
    source: { kind: 'declared', panel: spec.publisher },
    inputs: [],
    outputs: [],
  };
  const instances: PanelInstance[] = [publisher];
  if (originalOpen) {
    instances.push({ id: spec.original, source, inputs: [], outputs: [] });
  }
  if (state.comparison) {
    const copy: PanelInstance = { id: spec.copy, source, inputs: [], outputs: [] };
    if (state.comparison.mode === 'hold') {
      const { dimension, selection } = state.comparison.time;
      publisher.outputs.push({ key: spec.time.key, dimension, shape: selection.shape });
      copy.inputs.push(holdInput(spec.publisher, spec.time.key, selection));
    }
    instances.push(copy);
  }
  return { version: 1, instances };
}

function restoreComparison(spec: LinkedCopyGraphSpec, instances: MenuViewPanels['instances']): LinkedCopyState | null {
  const copy = instances.find(instance => instance.id === spec.copy);
  if (!copy) return null;
  if (copy.source.kind !== 'declared' || copy.source.panel !== spec.source) return UNREADABLE;
  if (copy.inputs.length === 0) return FOLLOWING;
  const [input] = copy.inputs;
  if (
    copy.inputs.length !== 1
    || input?.mode !== 'hold'
    || input.key !== spec.time.key
    || input.from !== panelOutputRef(spec.publisher, spec.time.key)
  ) {
    return UNREADABLE;
  }
  const publisher = instances.find(instance => instance.id === spec.publisher);
  const time = resolveHeldInputs(copy, instances).held[spec.time.key];
  if (publisher?.source.kind !== 'declared' || publisher.source.panel !== spec.publisher || !time) {
    return UNREADABLE;
  }
  return { mode: 'hold', time };
}

/**
 * Restores linked original and held copy slots from a saved-view panels outcome.
 */
export function restoreLinkedCopyGraph(
  spec: LinkedCopyGraphSpec,
  outcome: SavedViewPanelsOutcome,
): LinkedCopySlotState {
  if (outcome === null) return PAGE_PANELS;
  if (outcome === 'unreadable') return { original: 'page', comparison: UNREADABLE };
  const original = outcome.instances.some(
    instance => instance.id === spec.original
      && instance.source.kind === 'declared'
      && instance.source.panel === spec.source,
  );
  return { original: original ? 'open' : 'closed', comparison: restoreComparison(spec, outcome.instances) };
}

/** Projects the effective target, logical original membership, and mapping item from slots and address. */
export function projectCopySlots<T extends string>(
  slots: LinkedCopySlotState,
  localItem: T | null,
  override: LinkedCopyTarget<T>,
): CopyProjection<T> {
  const target: T | null = override.kind === 'off'
    ? null
    : override.kind === 'target'
      ? override.value
      : localItem;
  const originalOpen = slots.original === 'open' || (slots.original === 'page' && target !== null);
  const originalItem = originalOpen ? target : null;
  const mappingItem = slots.comparison ? target : originalItem;
  return { target, originalOpen, originalItem, mappingItem };
}

function emptyReveal<T extends string>(seq: number): CopyRevealState<T> {
  return { active: null, armedItem: null, seq, lastLocalItem: null };
}

export function createCopyMachineState<T extends string = string>(owner: string): CopyMachineState<T> {
  return {
    owner,
    addressKey: null,
    slots: PAGE_PANELS,
    lifetime: {},
    graph: null,
    graphKey: 'null',
    reveal: emptyReveal(0),
    focus: null,
    openSeq: 0,
    ownerEpoch: 0,
    slotSeq: 0,
    actionSeq: 0,
    focusSeq: 0,
  };
}

function projectGraph(
  spec: LinkedCopyGraphSpec,
  slots: LinkedCopySlotState,
  target: string | null,
): { graph: MenuViewPanels | null; graphKey: string } {
  const originalOpen = slots.original === 'open' || (slots.original === 'page' && target !== null);
  const graph = serializeLinkedCopyGraph(spec, slots, { originalOpen });
  return { graph, graphKey: JSON.stringify(graph) };
}

export function nextSlotsForOpen(slots: LinkedCopySlotState, isSameEffectiveItem: boolean): LinkedCopySlotState {
  if (isSameEffectiveItem && slots.original !== 'closed') return slots;
  if (slots.comparison !== null) return slots.original === 'open' ? slots : { ...slots, original: 'open' };
  return slots.original === 'page' ? slots : PAGE_PANELS;
}

export function planOpenLocal<T extends string>(
  slots: LinkedCopySlotState,
  rawLocal: string | null,
  rawOverride: string | null,
  itemId: T,
  originalItem: T | null,
) {
  const isSameEffectiveItem = originalItem !== null && originalItem === itemId;
  const nextSlots = nextSlotsForOpen(slots, isSameEffectiveItem);
  const changed = rawLocal !== itemId || rawOverride !== null;
  return {
    isSameEffectiveItem,
    nextSlots,
    patch: changed ? { local: itemId, override: null } : null,
  };
}

export function planCloseLocal<T extends string>(
  rawLocal: string | null,
  rawOverride: string | null,
  localItem: T | null,
  mappingItem: T | null,
  hasComparison: boolean,
  originalReady: boolean,
  encode: (value: LinkedCopyTarget<T>) => string | null,
): { kind: 'reject' } | { kind: 'apply'; patch: { local: null; override: string | null } | null } {
  if (localItem === null) return { kind: 'reject' };
  const keepTarget = hasComparison || originalReady;
  const nextOverride = keepTarget
    ? encode(mappingItem === null ? { kind: 'inherit' } : { kind: 'target', value: mappingItem })
    : null;
  const changed = rawLocal !== null || rawOverride !== nextOverride;
  return {
    kind: 'apply',
    patch: changed ? { local: null, override: nextOverride } : null,
  };
}

export function planCloseOriginal<T extends string>(
  slots: LinkedCopySlotState,
  rawOverride: string | null,
  originalOpen: boolean,
  target: T | null,
  localItem: T | null,
  encode: (value: LinkedCopyTarget<T>) => string | null,
): { kind: 'reject' } | { kind: 'apply'; patch: { override: string | null } | null; nextSlots: LinkedCopySlotState } {
  if (!originalOpen) return { kind: 'reject' };
  const nextOverride = slots.comparison !== null
    ? (target === null ? null : encode({ kind: 'target', value: target }))
    : localItem !== null
      ? encode({ kind: 'off' })
      : null;
  const nextSlots = slots.comparison !== null ? { ...slots, original: 'closed' as const } : PAGE_PANELS;
  return {
    kind: 'apply',
    patch: nextOverride === rawOverride ? null : { override: nextOverride },
    nextSlots,
  };
}

export function planCloseComparison<T extends string>(
  slots: LinkedCopySlotState,
  rawOverride: string | null,
  originalOpen: boolean,
  localItem: T | null,
  encode: (value: LinkedCopyTarget<T>) => string | null,
): { kind: 'reject' } | { kind: 'apply'; patch: { override: string | null } | null; nextSlots: LinkedCopySlotState } {
  if (slots.comparison === null) return { kind: 'reject' };
  const nextOverride = originalOpen
    ? rawOverride
    : localItem !== null
      ? encode({ kind: 'off' })
      : null;
  return {
    kind: 'apply',
    patch: nextOverride === rawOverride ? null : { override: nextOverride },
    nextSlots: PAGE_PANELS,
  };
}

export function planFollowSelection<T extends string>(
  returning: boolean,
  originalOpen: boolean,
  hasComparison: boolean,
  mappingItem: T | null,
  id: T,
  linked: boolean,
  available: boolean,
  hasLocal: boolean,
  encode: (value: LinkedCopyTarget<T>) => string | null,
): { kind: 'reject' } | { kind: 'apply'; override: string | null } {
  if (returning || (!originalOpen && !hasComparison) || mappingItem === id || !available) {
    return { kind: 'reject' };
  }
  const unlinked = hasLocal || hasComparison
    ? encode({ kind: 'off' })
    : encode({ kind: 'inherit' });
  return {
    kind: 'apply',
    override: linked ? encode({ kind: 'target', value: id }) : unlinked,
  };
}

export function planFollowAgain(
  slots: LinkedCopySlotState,
): { kind: 'reject' } | { kind: 'apply'; nextSlots: LinkedCopySlotState } {
  if (slots.comparison?.mode !== 'hold' && slots.comparison?.mode !== 'unreadable') {
    return { kind: 'reject' };
  }
  return { kind: 'apply', nextSlots: { ...slots, comparison: FOLLOWING } };
}

export function planHold(
  slots: LinkedCopySlotState,
  originalReady: boolean,
  hasPeriod: boolean,
  time: HeldAnalysisSelection,
): { kind: 'reject' } | { kind: 'apply'; nextSlots: LinkedCopySlotState } {
  if (
    !originalReady
    || !hasPeriod
    || (slots.comparison !== null && slots.comparison.mode !== 'follow')
  ) {
    return { kind: 'reject' };
  }
  return {
    kind: 'apply',
    nextSlots: { original: 'open', comparison: { mode: 'hold', time } },
  };
}

/**
 * Reconciles the slot state with the latest committed inputs (owner, address target, local item, readiness).
 * Pure and safe to run during render-phase state adjustment; preserves references on no-ops.
 */
export function reconcileCopyMachine<T extends string>(
  state: CopyMachineState<T>,
  input: CopyReconcileInput<T>,
): CopyMachineState<T> {
  const ownerChanged = state.owner !== input.owner;
  const addressChanged = state.addressKey !== null && input.addressKey !== undefined && state.addressKey !== input.addressKey;
  const addressKey = input.addressKey !== undefined ? input.addressKey : state.addressKey;
  const slots = ownerChanged ? PAGE_PANELS : state.slots;
  let reveal = ownerChanged ? emptyReveal<T>(state.reveal.seq) : state.reveal;
  const focus = ownerChanged ? null : state.focus;
  const ownerEpoch = ownerChanged ? state.ownerEpoch + 1 : state.ownerEpoch;
  const slotSeq = ownerChanged ? state.slotSeq + 1 : state.slotSeq;
  const actionSeq = (ownerChanged || addressChanged) ? state.actionSeq + 1 : state.actionSeq;

  const originalOpen = slots.original === 'open' || (slots.original === 'page' && input.target !== null);
  const originalItem = originalOpen ? input.target : null;

  // Local arrival / gap tracking.
  if (input.localItem !== reveal.lastLocalItem) {
    if (input.localItem === null) {
      reveal = { ...reveal, armedItem: null, lastLocalItem: null };
    } else {
      const nextSeq = reveal.seq + 1;
      reveal = {
        active: { panelId: input.localPanelId, seq: nextSeq, itemId: input.localItem },
        armedItem: reveal.armedItem === input.localItem ? reveal.armedItem : null,
        seq: nextSeq,
        lastLocalItem: input.localItem,
      };
    }
  }

  // Pending linked reveal retires on target mismatch or terminal denial and promotes once when ready.
  if (reveal.armedItem !== null) {
    if (input.localItem !== reveal.armedItem || originalItem !== reveal.armedItem || input.originalDenied) {
      reveal = { ...reveal, armedItem: null };
    } else if (input.originalReady) {
      const nextSeq = reveal.seq + 1;
      reveal = {
        ...reveal,
        active: { panelId: input.originalPanelId, seq: nextSeq, itemId: reveal.armedItem, restoreHidden: true },
        armedItem: null,
        seq: nextSeq,
      };
    }
  }

  const { graph, graphKey } = projectGraph(input.spec, slots, input.target);
  const graphChanged = graphKey !== state.graphKey;
  const slotsChanged = slots !== state.slots;
  if (!ownerChanged && !addressChanged && addressKey === state.addressKey && !slotsChanged && !graphChanged && reveal === state.reveal && focus === state.focus) {
    return state;
  }
  return {
    ...state,
    owner: input.owner,
    addressKey,
    slots,
    lifetime: (ownerChanged || slotsChanged || graphChanged) ? {} : state.lifetime,
    graph: graphChanged ? graph : state.graph,
    graphKey,
    reveal,
    focus,
    ownerEpoch,
    slotSeq,
    actionSeq,
  };
}

/**
 * Single pure transition function for all accepted explicit/saved-view/focus events.
 * Invalid/rejected events return the exact previous `state` reference.
 */
export function transitionCopyMachine<T extends string>(
  state: CopyMachineState<T>,
  event: CopyMachineEvent<T>,
  input: CopyReconcileInput<T>,
): CopyMachineState<T> {
  const base = state.owner === input.owner ? state : reconcileCopyMachine(state, input);
  switch (event.kind) {
    case 'openLocal': {
      const nextSlots = nextSlotsForOpen(base.slots, event.isSameEffectiveItem);
      const slotsChanged = nextSlots !== base.slots;
      const { graph, graphKey } = projectGraph(input.spec, nextSlots, input.target);
      const graphChanged = graphKey !== base.graphKey;
      const nextSeq = base.reveal.seq + 1;
      const nextReveal: CopyRevealState<T> = {
        active: { panelId: input.localPanelId, seq: nextSeq, itemId: event.itemId, restoreHidden: true },
        armedItem: event.linked ? event.itemId : null,
        seq: nextSeq,
        lastLocalItem: event.itemId,
      };
      return {
        ...base,
        addressKey: event.addressKey ?? base.addressKey,
        slots: nextSlots,
        lifetime: (slotsChanged || graphChanged) ? {} : base.lifetime,
        graph: graphChanged ? graph : base.graph,
        graphKey,
        reveal: nextReveal,
        focus: null,
        slotSeq: slotsChanged ? base.slotSeq + 1 : base.slotSeq,
        actionSeq: base.actionSeq + 1,
      };
    }
    case 'closeLocal': {
      const nextFocusSeq = base.focusSeq + 1;
      return {
        ...base,
        addressKey: event.addressKey ?? base.addressKey,
        reveal: base.reveal.armedItem !== null ? { ...base.reveal, armedItem: null } : base.reveal,
        focus: { actionId: nextFocusSeq, slot: 'local' },
        focusSeq: nextFocusSeq,
        actionSeq: base.actionSeq + 1,
      };
    }
    case 'closeOriginal': {
      if (!event.originalOpen) return base;
      const nextSlots = base.slots.comparison !== null ? { ...base.slots, original: 'closed' as const } : PAGE_PANELS;
      const slotsChanged = nextSlots !== base.slots;
      const { graph, graphKey } = projectGraph(input.spec, nextSlots, input.target);
      const graphChanged = graphKey !== base.graphKey;
      const nextFocusSeq = base.focusSeq + 1;
      return {
        ...base,
        addressKey: event.addressKey ?? base.addressKey,
        slots: nextSlots,
        lifetime: (slotsChanged || graphChanged) ? {} : base.lifetime,
        graph: graphChanged ? graph : base.graph,
        graphKey,
        reveal: base.reveal.armedItem !== null ? { ...base.reveal, armedItem: null } : base.reveal,
        focus: { actionId: nextFocusSeq, slot: 'original' },
        focusSeq: nextFocusSeq,
        slotSeq: slotsChanged ? base.slotSeq + 1 : base.slotSeq,
        actionSeq: base.actionSeq + 1,
      };
    }
    case 'closeComparison': {
      if (base.slots.comparison === null) return base;
      const { graph, graphKey } = projectGraph(input.spec, PAGE_PANELS, input.target);
      const graphChanged = graphKey !== base.graphKey;
      return {
        ...base,
        addressKey: event.addressKey ?? base.addressKey,
        slots: PAGE_PANELS,
        lifetime: {},
        graph: graphChanged ? graph : base.graph,
        graphKey,
        reveal: base.reveal.armedItem !== null ? { ...base.reveal, armedItem: null } : base.reveal,
        slotSeq: base.slotSeq + 1,
        actionSeq: base.actionSeq + 1,
      };
    }
    case 'passiveWritten': {
      const nextAddressKey = event.addressKey ?? base.addressKey;
      if (base.reveal.armedItem === null && nextAddressKey === base.addressKey) return base;
      return {
        ...base,
        addressKey: nextAddressKey,
        reveal: base.reveal.armedItem !== null ? { ...base.reveal, armedItem: null } : base.reveal,
      };
    }
    case 'follow': {
      const planned = planFollowAgain(base.slots);
      if (planned.kind === 'reject') return base;
      const { graph, graphKey } = projectGraph(input.spec, planned.nextSlots, input.target);
      const graphChanged = graphKey !== base.graphKey;
      return {
        ...base,
        slots: planned.nextSlots,
        lifetime: {},
        graph: graphChanged ? graph : base.graph,
        graphKey,
        slotSeq: base.slotSeq + 1,
        actionSeq: base.actionSeq + 1,
      };
    }
    case 'hold': {
      const planned = planHold(base.slots, event.originalReady, event.hasPeriod, event.time);
      if (planned.kind === 'reject' || event.itemId === null) return base;
      const { graph, graphKey } = projectGraph(input.spec, planned.nextSlots, input.target);
      const graphChanged = graphKey !== base.graphKey;
      const nextSeq = base.reveal.seq + 1;
      return {
        ...base,
        slots: planned.nextSlots,
        lifetime: {},
        graph: graphChanged ? graph : base.graph,
        graphKey,
        reveal: {
          ...base.reveal,
          active: { panelId: input.spec.copy, seq: nextSeq, itemId: event.itemId, restoreHidden: true },
          armedItem: null,
          seq: nextSeq,
        },
        slotSeq: base.slotSeq + 1,
        actionSeq: base.actionSeq + 1,
      };
    }
    case 'revealPanel': {
      const nextSeq = base.reveal.seq + 1;
      return {
        ...base,
        reveal: {
          ...base.reveal,
          active: { panelId: event.panelId, seq: nextSeq, itemId: event.itemId, restoreHidden: true },
          armedItem: null,
          seq: nextSeq,
        },
      };
    }
    case 'savedOpen': {
      const nextSlots = restoreLinkedCopyGraph(input.spec, event.outcome);
      const { graph, graphKey } = projectGraph(input.spec, nextSlots, input.target);
      const graphChanged = graphKey !== base.graphKey;
      return {
        ...base,
        slots: nextSlots,
        lifetime: {},
        graph: graphChanged ? graph : base.graph,
        graphKey,
        reveal: base.reveal.armedItem !== null ? { ...base.reveal, armedItem: null } : base.reveal,
        focus: null,
        openSeq: base.openSeq + 1,
        slotSeq: base.slotSeq + 1,
        actionSeq: base.actionSeq + 1,
      };
    }
    case 'focusCompleted': {
      if (base.focus === null || base.focus.actionId !== event.actionId) return base;
      return { ...base, focus: null };
    }
  }
}
