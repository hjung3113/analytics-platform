import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Text } from '@ap/contracts';
import { usePlatform, useSavedViewPanels } from '@ap/kernel';
import type { AnalysisPanelDraft } from '../PanelAdd';
import type { PanelWorkspaceProps } from '../PanelWorkspace';
import {
  createCopyMachineState,
  planCloseComparison,
  planCloseLocal,
  planCloseOriginal,
  planFollowAgain,
  planFollowSelection,
  planHold,
  planOpenLocal,
  projectCopySlots,
  reconcileCopyMachine,
  restoreLinkedCopyGraph,
  serializeLinkedCopyGraph,
  transitionCopyMachine,
  type CopyMachineEvent,
  type CopyMachineState,
  type CopyReconcileInput,
  type LinkedCopyGraphSpec,
  type LinkedCopySlotState,
  type LinkedCopyState,
  type LinkedCopyTarget,
  type LinkedCopyTime,
} from './copySlots';

export {
  restoreLinkedCopyGraph,
  serializeLinkedCopyGraph,
  type LinkedCopyGraphSpec,
  type LinkedCopySlotState,
  type LinkedCopyState,
  type LinkedCopyTarget,
  type LinkedCopyTime,
};

export type LinkedCopyAddress<T> = {
  readonly localKey: string;
  readonly overrideKey: string;
  decode(raw: string | null): LinkedCopyTarget<T>;
  encode(value: LinkedCopyTarget<T>): string | null;
};

export type LinkedCopiesConfig<T extends string = string> = LinkedCopyGraphSpec & {
  readonly local: string;
  readonly originalTitle: Text;
  readonly address: LinkedCopyAddress<T>;
  readonly owner: string;
  readonly focusReturn: () => void;
  readonly onLocalClose?: () => void;
};

export type LinkedCopiesOptions<T extends string = string, F = unknown> = {
  readonly localItem: T | null;
  readonly addPeriod: { readonly from: string; readonly to: string } | null;
  readonly useFacts: (mappingItem: T | null) => F;
  readonly isReady: (facts: F) => boolean;
};

type PlanToken = {
  readonly ownerEpoch: number;
  readonly openSeq: number;
  readonly slotSeq: number;
  readonly actionSeq: number;
};

type LiveSnapshot<T extends string> = {
  alive: boolean;
  state: CopyMachineState<T>;
  owner: string;
  spec: LinkedCopyGraphSpec;
  localPanelId: string;
  originalPanelId: string;
  localItem: T | null;
  target: T | null;
  originalOpen: boolean;
  originalReady: boolean;
  mappingItem: T | null;
  addPeriod: { readonly from: string; readonly to: string } | null;
  returning: boolean;
};

function matchesPlan<T extends string>(plan: PlanToken, live: LiveSnapshot<T>): boolean {
  return live.alive
    && live.state.ownerEpoch === plan.ownerEpoch
    && live.state.openSeq === plan.openSeq
    && live.state.slotSeq === plan.slotSeq
    && live.state.actionSeq === plan.actionSeq;
}

/**
 * Owns linked original / held copy slot state, saved-view v1 graph registration,
 * reveal/reopen sequencing, panel addition for hold, and close focus return.
 */
export function useLinkedCopies<T extends string = string, F = unknown>(
  config: LinkedCopiesConfig<T>,
  options: LinkedCopiesOptions<T, F>,
) {
  const { localItem, addPeriod: rawAddPeriod, useFacts, isReady } = options;
  const { pageParam, setPage } = usePlatform();

  const spec = useMemo<LinkedCopyGraphSpec>(
    () => ({
      publisher: config.publisher,
      original: config.original,
      copy: config.copy,
      source: config.source,
      time: { key: config.time.key, dimension: config.time.dimension },
    }),
    [config.publisher, config.original, config.copy, config.source, config.time.key, config.time.dimension],
  );

  const [state, setState] = useState<CopyMachineState<T>>(() => createCopyMachineState<T>(config.owner));
  const workingSlots = state.owner === config.owner ? state.slots : createCopyMachineState<T>(config.owner).slots;
  const override = config.address.decode(pageParam(config.address.overrideKey));
  const { target, originalOpen, originalItem, mappingItem } = projectCopySlots(workingSlots, localItem, override);
  const facts = useFacts(mappingItem);
  const originalReady = originalItem !== null && isReady(facts);

  const reconcileInput: CopyReconcileInput<T> = {
    owner: config.owner,
    spec,
    localPanelId: config.local,
    originalPanelId: config.original,
    localItem,
    target,
    originalReady,
  };
  const reconciled = reconcileCopyMachine(state, reconcileInput);
  if (reconciled !== state) {
    setState(reconciled);
  }

  const focusReturnRef = useRef(config.focusReturn);
  const onLocalCloseRef = useRef(config.onLocalClose);
  const returningRef = useRef(false);
  const liveRef = useRef<LiveSnapshot<T>>({
    alive: true,
    state: reconciled,
    owner: config.owner,
    spec,
    localPanelId: config.local,
    originalPanelId: config.original,
    localItem,
    target,
    originalOpen,
    originalReady,
    mappingItem,
    addPeriod: rawAddPeriod,
    returning: false,
  });

  useLayoutEffect(() => {
    focusReturnRef.current = config.focusReturn;
    onLocalCloseRef.current = config.onLocalClose;
    liveRef.current = {
      alive: true,
      state: reconciled,
      owner: config.owner,
      spec,
      localPanelId: config.local,
      originalPanelId: config.original,
      localItem,
      target,
      originalOpen,
      originalReady,
      mappingItem,
      addPeriod: rawAddPeriod,
      returning: returningRef.current,
    };
  });

  useLayoutEffect(() => {
    const ref = liveRef;
    ref.current.alive = true;
    return () => { ref.current.alive = false; };
  }, []);

  function commitEvent(event: CopyMachineEvent<T>, overrideInput?: Partial<CopyReconcileInput<T>>) {
    const live = liveRef.current;
    const input: CopyReconcileInput<T> = {
      owner: live.owner,
      spec: live.spec,
      localPanelId: live.localPanelId,
      originalPanelId: live.originalPanelId,
      localItem: live.localItem,
      target: live.target,
      originalReady: live.originalReady,
      ...overrideInput,
    };
    const next = transitionCopyMachine(live.state, event, input);
    if (next === live.state) return next;
    live.state = next;
    setState(next);
    return next;
  }

  useSavedViewPanels({
    value: reconciled.graph,
    lifetime: reconciled.lifetime,
    onOpen: outcome => {
      commitEvent({ kind: 'savedOpen', outcome });
    },
  });

  const activeReveal = reconciled.reveal.active;
  const revealPanelId = activeReveal?.panelId;
  const revealSeq = activeReveal?.seq;
  const revealRestoreHidden = activeReveal?.restoreHidden;
  const revealRequest = useMemo<PanelWorkspaceProps['revealRequest']>(
    () => revealPanelId !== undefined && revealSeq !== undefined
      ? {
        panelId: revealPanelId,
        seq: revealSeq,
        ...(revealRestoreHidden ? { restoreHidden: true } : {}),
      }
      : null,
    [revealPanelId, revealSeq, revealRestoreHidden],
  );

  const focus = reconciled.focus;
  useEffect(() => {
    if (focus === null) return;
    if (focus.slot === 'original' ? originalItem !== null : localItem !== null) return;
    const { actionId } = focus;
    try {
      returningRef.current = true;
      liveRef.current.returning = true;
      focusReturnRef.current();
    } finally {
      returningRef.current = false;
      liveRef.current.returning = false;
    }
    commitEvent({ kind: 'focusCompleted', actionId });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `commitEvent` reads liveRef; effect runs when focus or departing items change.
  }, [focus, originalItem, localItem]);

  const plan: PlanToken = {
    ownerEpoch: reconciled.ownerEpoch,
    openSeq: reconciled.openSeq,
    slotSeq: reconciled.slotSeq,
    actionSeq: reconciled.actionSeq,
  };

  function runWrite(
    patch: Record<string, string | null>,
    extraCheck: () => boolean,
    onAccepted: () => void,
  ) {
    let consumed = false;
    const canWrite = () => matchesPlan(plan, liveRef.current) && extraCheck();
    setPage(patch, {
      canWrite,
      onWritten: () => {
        if (consumed || !matchesPlan(plan, liveRef.current)) return;
        consumed = true;
        onAccepted();
      },
    });
  }

  function openLocal(id: T, linked: boolean) {
    if (!matchesPlan(plan, liveRef.current)) return;
    const rawLocal = pageParam(config.address.localKey);
    const rawOverride = pageParam(config.address.overrideKey);
    const planned = planOpenLocal(reconciled.slots, rawLocal, rawOverride, id, originalItem);
    const apply = () => {
      commitEvent({
        kind: 'openLocal',
        itemId: id,
        linked,
        isSameEffectiveItem: planned.isSameEffectiveItem,
      });
    };
    if (planned.patch === null) {
      apply();
      return;
    }
    runWrite(
      { [config.address.localKey]: planned.patch.local, [config.address.overrideKey]: planned.patch.override },
      () => true,
      apply,
    );
  }

  function closeLocal(purge?: (onRemove: () => void) => void) {
    if (!matchesPlan(plan, liveRef.current)) return;
    const rawLocal = pageParam(config.address.localKey);
    const rawOverride = pageParam(config.address.overrideKey);
    const hasComparison = reconciled.slots.comparison !== null;
    const keepTarget = hasComparison || originalReady;
    const planned = planCloseLocal(
      rawLocal,
      rawOverride,
      localItem,
      mappingItem,
      hasComparison,
      originalReady,
      config.address.encode,
    );
    if (planned.kind === 'reject') return;
    const finish = () => {
      onLocalCloseRef.current?.();
      commitEvent({ kind: 'closeLocal' });
    };
    const apply = () => {
      if (purge) purge(finish);
      else finish();
    };
    if (planned.patch === null) {
      apply();
      return;
    }
    runWrite(
      { [config.address.localKey]: planned.patch.local, [config.address.overrideKey]: planned.patch.override },
      () => {
        const live = liveRef.current;
        const liveKeep = live.state.slots.comparison !== null || live.originalReady;
        return liveKeep === keepTarget && live.mappingItem === mappingItem;
      },
      apply,
    );
  }

  function followSelection(id: T, linked: boolean, available = true) {
    const live = liveRef.current;
    if (!matchesPlan(plan, live)) return;
    const planned = planFollowSelection(
      live.returning || live.state.focus !== null,
      live.originalOpen,
      live.state.slots.comparison !== null,
      live.mappingItem,
      id,
      linked,
      available,
      live.localItem !== null,
      config.address.encode,
    );
    if (planned.kind === 'reject') return;
    setPage({ [config.address.overrideKey]: planned.override }, {
      replace: true,
      canWrite: () => matchesPlan(plan, liveRef.current),
      onWritten: () => {
        if (!matchesPlan(plan, liveRef.current)) return;
        commitEvent({ kind: 'passiveWritten' });
      },
    });
  }

  function closeOriginal(purge?: (onRemove: () => void) => void) {
    if (!matchesPlan(plan, liveRef.current)) return;
    const rawOverride = pageParam(config.address.overrideKey);
    const planned = planCloseOriginal(
      reconciled.slots,
      rawOverride,
      originalOpen,
      target,
      localItem,
      config.address.encode,
    );
    if (planned.kind === 'reject') return;
    const retire = () => {
      commitEvent({ kind: 'closeOriginal', originalOpen });
    };
    const apply = () => {
      if (purge) purge(retire);
      else retire();
    };
    if (planned.patch === null) {
      apply();
      return;
    }
    runWrite(
      { [config.address.overrideKey]: planned.patch.override },
      () => liveRef.current.originalOpen === originalOpen,
      apply,
    );
  }

  function closeComparison(purge?: (onRemove: () => void) => void) {
    if (!matchesPlan(plan, liveRef.current)) return;
    const rawOverride = pageParam(config.address.overrideKey);
    const planned = planCloseComparison(
      reconciled.slots,
      rawOverride,
      originalOpen,
      localItem,
      config.address.encode,
    );
    if (planned.kind === 'reject') return;
    const retire = () => {
      commitEvent({ kind: 'closeComparison' });
    };
    const apply = () => {
      if (purge) purge(retire);
      else retire();
    };
    if (planned.patch === null) {
      apply();
      return;
    }
    runWrite(
      { [config.address.overrideKey]: planned.patch.override },
      () => liveRef.current.originalOpen === originalOpen,
      apply,
    );
  }

  function follow() {
    if (!matchesPlan(plan, liveRef.current)) return;
    if (planFollowAgain(liveRef.current.state.slots).kind === 'reject') return;
    commitEvent({ kind: 'follow' });
  }

  const addPeriod = originalReady && rawAddPeriod && (reconciled.slots.comparison === null || reconciled.slots.comparison.mode === 'follow')
    ? rawAddPeriod
    : null;
  const addition: PanelWorkspaceProps['analysisPanelAddition'] = addPeriod && originalItem !== null ? {
    items: [{ id: config.original, title: config.originalTitle, again: 'hold', slots: [config.original, config.copy] }],
    hold: true,
    returnsOpened: true,
    toolbarDraft: () => ({
      source: config.source,
      inputs: { [config.time.key]: { shape: 'range', from: addPeriod.from, to: addPeriod.to } },
    }),
    onAdd: (draft: AnalysisPanelDraft) => {
      const live = liveRef.current;
      if (!matchesPlan(plan, live) || draft.source !== config.source) return;
      if (!live.originalReady || live.addPeriod === null || live.target === null) return;
      if (draft.mode === 'hold') {
        const range = draft.inputs[config.time.key];
        if (range?.shape !== 'range') return;
        const time = { dimension: config.time.dimension, selection: range };
        if (planHold(live.state.slots, live.originalReady, true, time).kind === 'reject') return;
        commitEvent({
          kind: 'hold',
          time,
          originalReady: live.originalReady,
          hasPeriod: true,
          itemId: originalItem,
        });
        return config.copy;
      }
      commitEvent({ kind: 'revealPanel', panelId: config.original, itemId: originalItem });
      return config.original;
    },
  } : undefined;

  return {
    originalItem,
    facts,
    comparison: reconciled.slots.comparison,
    revealRequest,
    addition,
    openLocal,
    closeLocal,
    followSelection,
    closeOriginal,
    closeComparison,
    follow,
  };
}
