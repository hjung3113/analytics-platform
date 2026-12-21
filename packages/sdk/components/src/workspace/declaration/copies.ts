import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Text } from '@ap/contracts';
import { usePlatform, useSavedViewPanels } from '@ap/kernel';
import type { AnalysisPanelDraft } from '../PanelAdd';
import type { PanelWorkspaceProps } from '../PanelWorkspace';
import {
  createCopyMachineState,
  ownedAddressKey,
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
  readonly isDenied?: (facts: F) => boolean;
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
  rawLocal: string | null;
  rawOverride: string | null;
  addressKey: string;
  spec: LinkedCopyGraphSpec;
  localPanelId: string;
  originalPanelId: string;
  localItem: T | null;
  target: T | null;
  originalOpen: boolean;
  originalReady: boolean;
  originalDenied: boolean;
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
  const { localItem, addPeriod: rawAddPeriod, useFacts, isReady, isDenied } = options;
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
  const rawLocal = pageParam(config.address.localKey);
  const rawOverride = pageParam(config.address.overrideKey);
  const addressKey = ownedAddressKey(rawLocal, rawOverride);
  const override = config.address.decode(rawOverride);
  const { target, originalOpen, originalItem, mappingItem } = projectCopySlots(workingSlots, localItem, override);
  const facts = useFacts(mappingItem);
  const originalReady = originalItem !== null && isReady(facts);
  const originalDenied = originalItem !== null && Boolean(isDenied?.(facts));

  const reconcileInput: CopyReconcileInput<T> = {
    owner: config.owner,
    addressKey,
    spec,
    localPanelId: config.local,
    originalPanelId: config.original,
    localItem,
    target,
    originalReady,
    originalDenied,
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
    rawLocal,
    rawOverride,
    addressKey,
    spec,
    localPanelId: config.local,
    originalPanelId: config.original,
    localItem,
    target,
    originalOpen,
    originalReady,
    originalDenied,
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
      rawLocal,
      rawOverride,
      addressKey,
      spec,
      localPanelId: config.local,
      originalPanelId: config.original,
      localItem,
      target,
      originalOpen,
      originalReady,
      originalDenied,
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
      addressKey: live.addressKey,
      spec: live.spec,
      localPanelId: live.localPanelId,
      originalPanelId: live.originalPanelId,
      localItem: live.localItem,
      target: live.target,
      originalReady: live.originalReady,
      originalDenied: live.originalDenied,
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
    const curLocal = pageParam(config.address.localKey);
    const curOverride = pageParam(config.address.overrideKey);
    const planned = planOpenLocal(reconciled.slots, curLocal, curOverride, id, originalItem);
    const apply = (nextAddressKey?: string) => {
      commitEvent({
        kind: 'openLocal',
        itemId: id,
        linked,
        isSameEffectiveItem: planned.isSameEffectiveItem,
        addressKey: nextAddressKey,
      });
    };
    if (planned.patch === null) {
      apply();
      return;
    }
    const { local: nextLocal, override: nextOverride } = planned.patch;
    const nextAddressKey = ownedAddressKey(nextLocal, nextOverride);
    runWrite(
      { [config.address.localKey]: nextLocal, [config.address.overrideKey]: nextOverride },
      () => true,
      () => {
        liveRef.current.rawLocal = nextLocal;
        liveRef.current.rawOverride = nextOverride;
        liveRef.current.addressKey = nextAddressKey;
        apply(nextAddressKey);
      },
    );
  }

  function closeLocal(purge?: (onRemove: () => void) => void) {
    if (!matchesPlan(plan, liveRef.current)) return;
    const curLocal = pageParam(config.address.localKey);
    const curOverride = pageParam(config.address.overrideKey);
    const hasComparison = reconciled.slots.comparison !== null;
    const keepTarget = hasComparison || originalReady;
    const planned = planCloseLocal(
      curLocal,
      curOverride,
      localItem,
      mappingItem,
      hasComparison,
      originalReady,
      config.address.encode,
    );
    if (planned.kind === 'reject') return;
    const finish = (nextAddressKey?: string) => {
      onLocalCloseRef.current?.();
      commitEvent({ kind: 'closeLocal', addressKey: nextAddressKey });
    };
    if (planned.patch === null) {
      if (purge) purge(() => finish());
      else finish();
      return;
    }
    const { local: nextLocal, override: nextOverride } = planned.patch;
    const nextAddressKey = ownedAddressKey(nextLocal, nextOverride);
    runWrite(
      { [config.address.localKey]: nextLocal, [config.address.overrideKey]: nextOverride },
      () => {
        const live = liveRef.current;
        const liveKeep = live.state.slots.comparison !== null || live.originalReady;
        return liveKeep === keepTarget && live.mappingItem === mappingItem;
      },
      () => {
        liveRef.current.rawLocal = nextLocal;
        liveRef.current.rawOverride = nextOverride;
        liveRef.current.addressKey = nextAddressKey;
        if (purge) purge(() => finish(nextAddressKey));
        else finish(nextAddressKey);
      },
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
    const nextOverride = planned.override;
    setPage({ [config.address.overrideKey]: nextOverride }, {
      replace: true,
      canWrite: () => matchesPlan(plan, liveRef.current),
      onWritten: () => {
        if (!matchesPlan(plan, liveRef.current)) return;
        const nextAddressKey = ownedAddressKey(liveRef.current.rawLocal, nextOverride);
        liveRef.current.rawOverride = nextOverride;
        liveRef.current.addressKey = nextAddressKey;
        commitEvent({ kind: 'passiveWritten', addressKey: nextAddressKey });
      },
    });
  }

  function closeOriginal(purge?: (onRemove: () => void) => void) {
    if (!matchesPlan(plan, liveRef.current)) return;
    const curOverride = pageParam(config.address.overrideKey);
    const planned = planCloseOriginal(
      reconciled.slots,
      curOverride,
      originalOpen,
      target,
      localItem,
      config.address.encode,
    );
    if (planned.kind === 'reject') return;
    const retire = (nextAddressKey?: string) => {
      commitEvent({ kind: 'closeOriginal', originalOpen, addressKey: nextAddressKey });
    };
    if (planned.patch === null) {
      if (purge) purge(() => retire());
      else retire();
      return;
    }
    const { override: nextOverride } = planned.patch;
    runWrite(
      { [config.address.overrideKey]: nextOverride },
      () => liveRef.current.originalOpen === originalOpen,
      () => {
        const nextAddressKey = ownedAddressKey(liveRef.current.rawLocal, nextOverride);
        liveRef.current.rawOverride = nextOverride;
        liveRef.current.addressKey = nextAddressKey;
        if (purge) purge(() => retire(nextAddressKey));
        else retire(nextAddressKey);
      },
    );
  }

  function closeComparison(purge?: (onRemove: () => void) => void) {
    if (!matchesPlan(plan, liveRef.current)) return;
    const curOverride = pageParam(config.address.overrideKey);
    const planned = planCloseComparison(
      reconciled.slots,
      curOverride,
      originalOpen,
      localItem,
      config.address.encode,
    );
    if (planned.kind === 'reject') return;
    const retire = (nextAddressKey?: string) => {
      commitEvent({ kind: 'closeComparison', addressKey: nextAddressKey });
    };
    if (planned.patch === null) {
      if (purge) purge(() => retire());
      else retire();
      return;
    }
    const { override: nextOverride } = planned.patch;
    runWrite(
      { [config.address.overrideKey]: nextOverride },
      () => liveRef.current.originalOpen === originalOpen,
      () => {
        const nextAddressKey = ownedAddressKey(liveRef.current.rawLocal, nextOverride);
        liveRef.current.rawOverride = nextOverride;
        liveRef.current.addressKey = nextAddressKey;
        if (purge) purge(() => retire(nextAddressKey));
        else retire(nextAddressKey);
      },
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
