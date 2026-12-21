import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { panelOutputRef, type MenuViewPanels, type PanelInstance, type Text } from '@ap/contracts';
import {
  holdInput,
  resolveHeldInputs,
  usePlatform,
  useSavedViewPanels,
  type HeldAnalysisSelection,
  type SavedViewPanelsOutcome,
} from '@ap/kernel';
import type { AnalysisPanelDraft } from '../PanelAdd';
import type { PanelWorkspaceProps } from '../PanelWorkspace';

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

export type LinkedCopyAddress<T> = {
  readonly localKey: string;
  readonly overrideKey: string;
  decode(raw: string | null): LinkedCopyTarget<T>;
  encode(value: LinkedCopyTarget<T>): string | null;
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

const PAGE_PANELS: LinkedCopySlotState = { original: 'page', comparison: null };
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

type RevealState<T> = {
  readonly panelId: string;
  readonly seq: number;
  readonly itemId: T;
  readonly restoreHidden?: boolean;
  readonly restoreLinked?: boolean;
};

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
  const [state, setState] = useState<{ owner: string; panels: LinkedCopySlotState }>({
    owner: config.owner,
    panels: PAGE_PANELS,
  });
  const panels = state.owner === config.owner ? state.panels : PAGE_PANELS;
  if (state.owner !== config.owner) {
    setState({ owner: config.owner, panels: PAGE_PANELS });
  }

  const override = config.address.decode(pageParam(config.address.overrideKey));
  const target: T | null = override.kind === 'off'
    ? null
    : override.kind === 'target'
      ? override.value
      : localItem;
  const originalOpen = panels.original === 'open' || (panels.original === 'page' && target !== null);
  const originalItem = originalOpen ? target : null;
  const mappingItem = panels.comparison ? target : originalItem;
  const facts = useFacts(mappingItem);
  const originalReady = originalItem !== null && isReady(facts);

  const value = useMemo(
    () => serializeLinkedCopyGraph(config, panels, { originalOpen }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- depend on primitive spec fields so inline config objects keep graph identity stable.
    [config.publisher, config.original, config.copy, config.source, config.time.key, panels, originalOpen],
  );

  // Advance the saved-view lifetime token monotonically on committed owner, slot,
  // graph projection, or explicit Open delivery changes so a late Save cannot bind
  // across an A -> unlinked -> A projection cycle or an Open, while a same-item
  // reveal that leaves the slot and graph unchanged keeps its token.
  const [openSeq, setOpenSeq] = useState(0);
  const committedLifetimeRef = useRef<{
    owner: string;
    panels: LinkedCopySlotState;
    value: MenuViewPanels | null;
    openSeq: number;
    token: object;
  } | null>(null);
  const pendingTokenRef = useRef<object | null>(null);
  const lifetime = useMemo(() => {
    const committedLifetime = committedLifetimeRef.current;
    if (
      committedLifetime
      && committedLifetime.owner === config.owner
      && committedLifetime.panels === panels
      && committedLifetime.value === value
      && committedLifetime.openSeq === openSeq
    ) {
      return committedLifetime.token;
    }
    pendingTokenRef.current ??= {};
    return pendingTokenRef.current;
  }, [config.owner, panels, value, openSeq]);
  useLayoutEffect(() => {
    committedLifetimeRef.current = { owner: config.owner, panels, value, openSeq, token: lifetime };
    pendingTokenRef.current = null;
  }, [config.owner, panels, value, openSeq, lifetime]);

  function update(edit: (current: LinkedCopySlotState) => LinkedCopySlotState) {
    setState(current => {
      if (current.owner !== config.owner) return current;
      const next = edit(current.panels);
      return next === current.panels ? current : { owner: config.owner, panels: next };
    });
  }

  useSavedViewPanels({
    value,
    lifetime,
    onOpen: outcome => {
      setOpenSeq(seq => seq + 1);
      update(() => restoreLinkedCopyGraph(config, outcome));
    },
  });

  const [reveal, setReveal] = useState<RevealState<T> | null>(null);
  useEffect(() => {
    if (localItem !== null) {
      setReveal(current => current?.itemId === localItem
        ? current
        : { panelId: config.local, itemId: localItem, seq: (current?.seq ?? 0) + 1 });
    }
  }, [localItem, config.local]);

  const linkedReveal: RevealState<T> | null = reveal?.restoreLinked
    && localItem === reveal.itemId
    && originalItem === reveal.itemId
    && originalReady
    ? { panelId: config.original, seq: reveal.seq + 1, itemId: localItem, restoreHidden: true }
    : null;
  useEffect(() => {
    if (linkedReveal) {
      setReveal(current => current === reveal ? linkedReveal : current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `linkedReveal` is rebuilt each render; its seq and `reveal` identify it.
  }, [linkedReveal?.seq, reveal]);

  const activeReveal = linkedReveal ?? reveal;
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

  const focusReturnRef = useRef(config.focusReturn);
  focusReturnRef.current = config.focusReturn;
  const returningFrom = useRef<'original' | 'local' | null>(null);
  useEffect(() => {
    const closing = returningFrom.current;
    if (closing === null || (closing === 'original' ? originalItem !== null : localItem !== null)) return;
    focusReturnRef.current();
    returningFrom.current = null;
  }, [originalItem, localItem]);

  const liveRef = useRef({ owner: config.owner, panels, originalOpen });
  liveRef.current = { owner: config.owner, panels, originalOpen };

  function openLocal(id: T, linked: boolean) {
    update(current => current.comparison
      ? (current.original === 'open' ? current : { ...current, original: 'open' })
      : PAGE_PANELS);
    setPage({ [config.address.localKey]: id, [config.address.overrideKey]: null });
    setReveal(current => ({
      panelId: config.local,
      itemId: id,
      seq: (current?.seq ?? 0) + 1,
      restoreHidden: true,
      restoreLinked: linked,
    }));
  }

  function closeLocal() {
    returningFrom.current = 'local';
    config.onLocalClose?.();
    const keepTarget = panels.comparison !== null || originalReady;
    setPage({
      [config.address.localKey]: null,
      [config.address.overrideKey]: keepTarget
        ? config.address.encode(mappingItem === null ? { kind: 'inherit' } : { kind: 'target', value: mappingItem })
        : null,
    });
  }

  function followSelection(id: T, linked: boolean, available = true) {
    if (
      returningFrom.current !== null
      || (!originalOpen && !panels.comparison)
      || mappingItem === id
      || !available
    ) {
      return;
    }
    const unlinked = localItem !== null || panels.comparison !== null
      ? config.address.encode({ kind: 'off' })
      : config.address.encode({ kind: 'inherit' });
    setPage({
      [config.address.overrideKey]: linked
        ? config.address.encode({ kind: 'target', value: id })
        : unlinked,
    }, {
      replace: true,
      onWritten: () => {
        setReveal(current => current?.restoreLinked ? { ...current, restoreLinked: false } : current);
      },
    });
  }

  function closeOriginal(purge?: (onRemove: () => void) => void) {
    const currentOverride = pageParam(config.address.overrideKey);
    const nextOverride = panels.comparison
      ? (target === null ? null : config.address.encode({ kind: 'target', value: target }))
      : localItem !== null
        ? config.address.encode({ kind: 'off' })
        : null;
    const snapshot = { owner: config.owner, panels, originalOpen };
    const commit = () => {
      const live = liveRef.current;
      if (live.owner !== snapshot.owner || live.panels !== snapshot.panels || live.originalOpen !== snapshot.originalOpen) {
        return;
      }
      returningFrom.current = 'original';
      const retire = () => update(current => current.comparison ? { ...current, original: 'closed' } : PAGE_PANELS);
      if (purge) purge(retire);
      else retire();
    };
    if (nextOverride === currentOverride) {
      commit();
      return;
    }
    setPage({ [config.address.overrideKey]: nextOverride }, { onWritten: commit });
  }

  function closeComparison() {
    if (!originalOpen) {
      setPage({
        [config.address.overrideKey]: localItem !== null
          ? config.address.encode({ kind: 'off' })
          : null,
      });
    }
    update(() => PAGE_PANELS);
  }

  function follow() {
    update(current => ({ ...current, comparison: FOLLOWING }));
  }

  const addPeriod = originalReady && rawAddPeriod && (panels.comparison === null || panels.comparison.mode === 'follow')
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
      if (draft.source !== config.source) return;
      let panelId = config.original;
      if (draft.mode === 'hold') {
        const range = draft.inputs[config.time.key];
        if (range?.shape !== 'range') return;
        update(() => ({
          original: 'open',
          comparison: { mode: 'hold', time: { dimension: config.time.dimension, selection: range } },
        }));
        panelId = config.copy;
      }
      setReveal(current => ({ panelId, itemId: originalItem, seq: (current?.seq ?? 0) + 1, restoreHidden: true }));
      return panelId;
    },
  } : undefined;

  return {
    target,
    originalOpen,
    originalItem,
    mappingItem,
    facts,
    originalReady,
    comparison: panels.comparison,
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
