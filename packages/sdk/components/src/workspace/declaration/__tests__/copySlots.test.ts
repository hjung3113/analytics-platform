import { describe, expect, it } from 'vitest';
import { panelOutputRef, type MenuViewPanels } from '@ap/contracts';
import {
  createCopyMachineState,
  PAGE_PANELS,
  planCloseComparison,
  planCloseLocal,
  planCloseOriginal,
  planFollowAgain,
  planFollowSelection,
  planHold,
  planOpenLocal,
  projectCopySlots,
  reconcileCopyMachine,
  serializeLinkedCopyGraph,
  transitionCopyMachine,
  type CopyReconcileInput,
  type LinkedCopyGraphSpec,
  type LinkedCopySlotState,
  type LinkedCopyTarget,
} from '../copySlots';

const SPEC: LinkedCopyGraphSpec = {
  publisher: 'pub',
  original: 'orig',
  copy: 'copy',
  source: 'src/view',
  time: { key: 'time', dimension: 'wall-clock' },
};

const RANGE = { shape: 'range' as const, from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
const HELD = { dimension: 'wall-clock', selection: RANGE };
const FOLLOW = { mode: 'follow' as const };
const HOLD = { mode: 'hold' as const, time: HELD };
const UNREAD = { mode: 'unreadable' as const };

const encode = (value: LinkedCopyTarget<string>) => value.kind === 'off' ? 'off' : value.kind === 'target' ? value.value : null;

const pNode = (outputs: MenuViewPanels['instances'][number]['outputs'] = []) => ({
  id: 'pub',
  source: { kind: 'declared' as const, panel: 'pub' },
  inputs: [],
  outputs,
});
const oNode = () => ({ id: 'orig', source: { kind: 'declared' as const, panel: 'src/view' }, inputs: [], outputs: [] });
const fNode = () => ({ id: 'copy', source: { kind: 'declared' as const, panel: 'src/view' }, inputs: [], outputs: [] });
const hNode = () => ({
  id: 'copy',
  source: { kind: 'declared' as const, panel: 'src/view' },
  inputs: [{ key: 'time', mode: 'hold' as const, from: panelOutputRef('pub', 'time'), value: RANGE }],
  outputs: [],
});
const hOutput = () => [{ key: 'time', dimension: 'wall-clock', shape: 'range' as const }];

const GRAPH_LITERALS: Record<string, MenuViewPanels | null> = {
  null: null,
  p: { version: 1, instances: [pNode()] },
  po: { version: 1, instances: [pNode(), oNode()] },
  pf: { version: 1, instances: [pNode(), fNode()] },
  ph: { version: 1, instances: [pNode(hOutput()), hNode()] },
  pof: { version: 1, instances: [pNode(), oNode(), fNode()] },
  poh: { version: 1, instances: [pNode(hOutput()), oNode(), hNode()] },
};

const SLOTS: Record<string, LinkedCopySlotState> = {
  'P-': { original: 'page', comparison: null },
  PF: { original: 'page', comparison: FOLLOW },
  PH: { original: 'page', comparison: HOLD },
  PU: { original: 'page', comparison: UNREAD },
  'O-': { original: 'open', comparison: null },
  OF: { original: 'open', comparison: FOLLOW },
  OH: { original: 'open', comparison: HOLD },
  OU: { original: 'open', comparison: UNREAD },
  'X-': { original: 'closed', comparison: null },
  XF: { original: 'closed', comparison: FOLLOW },
  XH: { original: 'closed', comparison: HOLD },
  XU: { original: 'closed', comparison: UNREAD },
};

type OracleRow = {
  readonly code: keyof typeof SLOTS;
  readonly graphWithT: keyof typeof GRAPH_LITERALS;
  readonly graphNoT: keyof typeof GRAPH_LITERALS;
  readonly openA: keyof typeof SLOTS | '=';
  readonly openNew: keyof typeof SLOTS;
  readonly closeOriginalIfB: keyof typeof SLOTS | 'reject';
  readonly closeCopy: keyof typeof SLOTS | 'reject';
  readonly followAgain: keyof typeof SLOTS | 'reject';
  readonly hold: keyof typeof SLOTS | 'reject';
};

// Literal expected table copied directly from advisor §"Slot × event oracle".
const ORACLE: readonly OracleRow[] = [
  { code: 'P-', graphWithT: 'null', graphNoT: 'null', openA: '=', openNew: 'P-', closeOriginalIfB: 'P-', closeCopy: 'reject', followAgain: 'reject', hold: 'OH' },
  { code: 'PF', graphWithT: 'pof', graphNoT: 'pf', openA: '=', openNew: 'OF', closeOriginalIfB: 'XF', closeCopy: 'P-', followAgain: 'reject', hold: 'OH' },
  { code: 'PH', graphWithT: 'poh', graphNoT: 'ph', openA: '=', openNew: 'OH', closeOriginalIfB: 'XH', closeCopy: 'P-', followAgain: 'PF', hold: 'reject' },
  { code: 'PU', graphWithT: 'null', graphNoT: 'null', openA: '=', openNew: 'OU', closeOriginalIfB: 'XU', closeCopy: 'P-', followAgain: 'PF', hold: 'reject' },
  { code: 'O-', graphWithT: 'po', graphNoT: 'po', openA: '=', openNew: 'P-', closeOriginalIfB: 'P-', closeCopy: 'reject', followAgain: 'reject', hold: 'OH' },
  { code: 'OF', graphWithT: 'pof', graphNoT: 'pof', openA: '=', openNew: 'OF', closeOriginalIfB: 'XF', closeCopy: 'P-', followAgain: 'reject', hold: 'OH' },
  { code: 'OH', graphWithT: 'poh', graphNoT: 'poh', openA: '=', openNew: 'OH', closeOriginalIfB: 'XH', closeCopy: 'P-', followAgain: 'OF', hold: 'reject' },
  { code: 'OU', graphWithT: 'null', graphNoT: 'null', openA: '=', openNew: 'OU', closeOriginalIfB: 'XU', closeCopy: 'P-', followAgain: 'OF', hold: 'reject' },
  { code: 'X-', graphWithT: 'p', graphNoT: 'p', openA: 'P-', openNew: 'P-', closeOriginalIfB: 'reject', closeCopy: 'reject', followAgain: 'reject', hold: 'reject' },
  { code: 'XF', graphWithT: 'pf', graphNoT: 'pf', openA: 'OF', openNew: 'OF', closeOriginalIfB: 'reject', closeCopy: 'P-', followAgain: 'reject', hold: 'reject' },
  { code: 'XH', graphWithT: 'ph', graphNoT: 'ph', openA: 'OH', openNew: 'OH', closeOriginalIfB: 'reject', closeCopy: 'P-', followAgain: 'XF', hold: 'reject' },
  { code: 'XU', graphWithT: 'null', graphNoT: 'null', openA: 'OU', openNew: 'OU', closeOriginalIfB: 'reject', closeCopy: 'P-', followAgain: 'XF', hold: 'reject' },
];

const inputFor = (overrides: Partial<CopyReconcileInput<string>> = {}): CopyReconcileInput<string> => ({
  owner: 'u1:1:MEM',
  spec: SPEC,
  localPanelId: 'local-panel',
  originalPanelId: 'orig',
  localItem: 'A',
  target: 'A',
  originalReady: true,
  ...overrides,
});

describe('copySlots oracle table (12 slots × events)', () => {
  it.each(ORACLE)('$code matches literal graph, open, close, follow, and hold expectations', row => {
    const slots = SLOTS[row.code]!;
    const machine = { ...createCopyMachineState<string>('u1:1:MEM'), slots };
    const inp = inputFor({ localItem: 'A', target: 'A', originalReady: true });

    // Graph with T present vs T absent.
    const projT = projectCopySlots(slots, 'A', { kind: 'inherit' });
    const projNoT = projectCopySlots(slots, null, { kind: 'inherit' });
    expect(serializeLinkedCopyGraph(SPEC, slots, { originalOpen: projT.originalOpen })).toEqual(GRAPH_LITERALS[row.graphWithT]);
    expect(serializeLinkedCopyGraph(SPEC, slots, { originalOpen: projNoT.originalOpen })).toEqual(GRAPH_LITERALS[row.graphNoT]);

    // Open A (same effective item when B=true and T=A; otherwise reopens).
    const openA = planOpenLocal('A', null, 'A', projT.originalItem);
    const afterOpenA = transitionCopyMachine(machine, { kind: 'openLocal', itemId: 'A', linked: true, isSameEffectiveItem: openA.isSameEffectiveItem }, inp);
    if (row.openA === '=') {
      expect(afterOpenA.slots).toBe(slots);
      expect(openA.patch).toBeNull();
    } else {
      expect(afterOpenA.slots).toEqual(SLOTS[row.openA]);
    }

    // Open A with a real pin to A clears the pin while keeping slot policy for open/page rows.
    const openPinnedA = planOpenLocal('A', 'A', 'A', projT.originalItem);
    expect(openPinnedA.patch).toEqual({ local: 'A', override: null });
    const afterPinnedA = transitionCopyMachine(machine, { kind: 'openLocal', itemId: 'A', linked: true, isSameEffectiveItem: openPinnedA.isSameEffectiveItem }, inp);
    if (row.openA === '=') {
      expect(afterPinnedA.slots).toBe(slots);
    } else {
      expect(afterPinnedA.slots).toEqual(SLOTS[row.openA]);
    }

    // Open new (different item B).
    const openNew = planOpenLocal('A', null, 'B', projT.originalItem);
    const afterOpenNew = transitionCopyMachine(machine, { kind: 'openLocal', itemId: 'B', linked: true, isSameEffectiveItem: openNew.isSameEffectiveItem }, inp);
    expect(afterOpenNew.slots).toEqual(SLOTS[row.openNew]);
    expect(openNew.patch).toEqual({ local: 'B', override: null });

    // Close original when B applies.
    const closeOrig = planCloseOriginal(slots, null, projT.originalOpen, projT.target, 'A', encode);
    if (row.closeOriginalIfB === 'reject') {
      expect(closeOrig.kind).toBe('reject');
    } else {
      expect(closeOrig.kind).toBe('apply');
      if (closeOrig.kind === 'apply') {
        expect(transitionCopyMachine(machine, { kind: 'closeOriginal', originalOpen: projT.originalOpen }, inp).slots).toEqual(SLOTS[row.closeOriginalIfB]);
        const expectedOvr = slots.comparison !== null ? 'A' : 'off';
        expect(closeOrig.patch).toEqual({ override: expectedOvr });
      }
    }

    // Close copy.
    const closeCopy = planCloseComparison(slots, null, projT.originalOpen, 'A', encode);
    if (row.closeCopy === 'reject') {
      expect(closeCopy.kind).toBe('reject');
    } else {
      expect(closeCopy.kind).toBe('apply');
      if (closeCopy.kind === 'apply') {
        expect(transitionCopyMachine(machine, { kind: 'closeComparison' }, inp).slots).toEqual(SLOTS[row.closeCopy]);
        if (projT.originalOpen) {
          expect(closeCopy.patch).toBeNull();
        } else {
          expect(closeCopy.patch).toEqual({ override: 'off' });
        }
      }
    }

    // Follow again.
    const follow = planFollowAgain(slots);
    if (row.followAgain === 'reject') {
      expect(follow.kind).toBe('reject');
    } else {
      expect(follow).toEqual({ kind: 'apply', nextSlots: SLOTS[row.followAgain] });
    }

    // Hold (with ready + period).
    const hold = planHold(slots, projT.originalOpen, true, HELD);
    if (row.hold === 'reject') {
      expect(hold.kind).toBe('reject');
    } else {
      expect(hold).toEqual({ kind: 'apply', nextSlots: SLOTS[row.hold] });
    }
    // Hold always rejects without readiness or without period.
    expect(planHold(slots, false, true, HELD)).toEqual({ kind: 'reject' });
    expect(planHold(slots, true, false, HELD)).toEqual({ kind: 'reject' });
  });

  it('crosses L, V, readiness, and comparison presence for closeLocal and followSelection', () => {
    const locals: (string | null)[] = [null, 'A'];
    const overrides: LinkedCopyTarget<string>[] = [
      { kind: 'inherit' },
      { kind: 'off' },
      { kind: 'target', value: 'A' },
      { kind: 'target', value: 'B' },
    ];
    for (const row of ORACLE) {
      const slots = SLOTS[row.code]!;
      const hasComparison = slots.comparison !== null;
      for (const local of locals) {
        for (const ovr of overrides) {
          for (const ready of [false, true]) {
            const proj = projectCopySlots(slots, local, ovr);
            const rawOvr = encode(ovr);
            const closeLocal = planCloseLocal(local, rawOvr, local, proj.mappingItem, hasComparison, ready && proj.originalItem !== null, encode);
            if (local === null) {
              expect(closeLocal).toEqual({ kind: 'reject' });
            } else {
              const keepTarget = hasComparison || (ready && proj.originalItem !== null);
              const expectedOverride = keepTarget ? proj.mappingItem : null;
              expect(closeLocal).toEqual({
                kind: 'apply',
                patch: rawOvr === expectedOverride && local === null ? null : { local: null, override: expectedOverride },
              });
            }

            // Passive selection rules.
            const followLinked = planFollowSelection(false, proj.originalOpen, hasComparison, proj.mappingItem, 'C', true, true, local !== null, encode);
            const followUnlinked = planFollowSelection(false, proj.originalOpen, hasComparison, proj.mappingItem, 'C', false, true, local !== null, encode);
            const followSame = planFollowSelection(false, proj.originalOpen, hasComparison, proj.mappingItem, proj.mappingItem ?? 'C', true, true, local !== null, encode);
            const followReturning = planFollowSelection(true, proj.originalOpen, hasComparison, proj.mappingItem, 'C', true, true, local !== null, encode);
            const followUnavailable = planFollowSelection(false, proj.originalOpen, hasComparison, proj.mappingItem, 'C', true, false, local !== null, encode);

            expect(followReturning).toEqual({ kind: 'reject' });
            expect(followUnavailable).toEqual({ kind: 'reject' });
            if (proj.mappingItem !== null) expect(followSame).toEqual({ kind: 'reject' });
            if (!proj.originalOpen && !hasComparison) {
              expect(followLinked).toEqual({ kind: 'reject' });
              expect(followUnlinked).toEqual({ kind: 'reject' });
            } else {
              expect(followLinked).toEqual({ kind: 'apply', override: 'C' });
              expect(followUnlinked).toEqual({ kind: 'apply', override: local !== null || hasComparison ? 'off' : null });
            }
          }
        }
      }
    }
  });
});

describe('copySlots machine invariants', () => {
  it('rotates lifetime on owner change, Open delivery, slot change, and 3->2->3 graph cycle, but preserves it on same-item open', () => {
    let s = createCopyMachineState<string>('A');
    s = reconcileCopyMachine(s, inputFor({ owner: 'A' }));
    const initialLifetime = s.lifetime;
    // Equivalent reconcile keeps exact state reference.
    expect(reconcileCopyMachine(s, inputFor({ owner: 'A' }))).toBe(s);

    // Owner change resets slots and rotates lifetime while advancing actionSeq and keeping reveal.seq monotonic.
    s = transitionCopyMachine(s, { kind: 'hold', time: HELD, originalReady: true, hasPeriod: true, itemId: 'A' }, inputFor({ owner: 'A' }));
    expect(s.reveal.seq).toBe(2);
    const heldSeq = s.reveal.seq;
    const ownerB = reconcileCopyMachine(s, inputFor({ owner: 'B' }));
    expect(ownerB.slots).toEqual(PAGE_PANELS);
    expect(ownerB.actionSeq).toBe(s.actionSeq + 1);
    expect(ownerB.lifetime).not.toBe(s.lifetime);
    expect(ownerB.reveal.seq).toBeGreaterThanOrEqual(heldSeq);

    // Same-address null Open rotates lifetime and advances actionSeq.
    const opened = transitionCopyMachine(s, { kind: 'savedOpen', outcome: null }, inputFor({ owner: 'A' }));
    expect(opened.slots).toEqual(PAGE_PANELS);
    expect(opened.actionSeq).toBe(s.actionSeq + 1);
    expect(opened.lifetime).not.toBe(s.lifetime);
    expect(opened.lifetime).not.toBe(initialLifetime);

    // PF same-item reveal keeps slots, graph reference, and lifetime token.
    const pf = transitionCopyMachine(
      createCopyMachineState<string>('A'),
      {
        kind: 'savedOpen',
        outcome: { version: 1, instances: [pNode(), fNode()] },
      },
      inputFor({ owner: 'A' }),
    );
    // outcome has no original so restore gives XF; use unreadable -> follow for PF.
    const pu = transitionCopyMachine(pf, { kind: 'savedOpen', outcome: 'unreadable' }, inputFor({ owner: 'A' }));
    const pfState = transitionCopyMachine(pu, { kind: 'follow' }, inputFor({ owner: 'A' }));
    expect(pfState.slots).toEqual(SLOTS.PF);
    const pfLifetime = pfState.lifetime;
    const pfGraph = pfState.graph;
    const reopenedPF = transitionCopyMachine(
      pfState,
      { kind: 'openLocal', itemId: 'A', linked: true, isSameEffectiveItem: true },
      inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false }),
    );
    expect(reopenedPF.slots).toBe(pfState.slots);
    expect(reopenedPF.graph).toBe(pfGraph);
    expect(reopenedPF.lifetime).toBe(pfLifetime);

    // 3 -> 2 -> 3 projection cycle rotates lifetime.
    const two = reconcileCopyMachine(pfState, inputFor({ owner: 'A', localItem: 'A', target: null, originalReady: false }));
    expect(two.graph?.instances).toHaveLength(2);
    expect(two.lifetime).not.toBe(pfLifetime);
    const threeAgain = reconcileCopyMachine(two, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false }));
    expect(threeAgain.graph?.instances).toHaveLength(3);
    expect(threeAgain.lifetime).not.toBe(pfLifetime);
    expect(threeAgain.lifetime).not.toBe(two.lifetime);
  });

  it('retires pending linked reveal on local gap, target mismatch, or passiveWritten, and promotes once when ready', () => {
    let s = reconcileCopyMachine(createCopyMachineState<string>('A'), inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false }));
    s = transitionCopyMachine(s, { kind: 'openLocal', itemId: 'A', linked: true, isSameEffectiveItem: true }, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false }));
    expect(s.reveal.armedItem).toBe('A');

    // Local gap clears armedItem and keeps active reveal intact.
    const gap = reconcileCopyMachine(s, inputFor({ owner: 'A', localItem: null, target: null, originalReady: false }));
    expect(gap.reveal.armedItem).toBeNull();
    expect(gap.reveal.active).toEqual(s.reveal.active);
    // Returning to A emits a plain local arrival (no restoreHidden) and does not promote.
    const returned = reconcileCopyMachine(gap, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: true }));
    expect(returned.reveal.active?.panelId).toBe('local-panel');
    expect(returned.reveal.active?.restoreHidden).toBeUndefined();

    // Target mismatch retires armedItem.
    const mismatched = reconcileCopyMachine(s, inputFor({ owner: 'A', localItem: 'A', target: 'B', originalReady: false }));
    expect(mismatched.reveal.armedItem).toBeNull();
    const backToA = reconcileCopyMachine(mismatched, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: true }));
    expect(backToA.reveal.active?.panelId).toBe('local-panel');

    // Passive written clears armedItem.
    const passive = transitionCopyMachine(s, { kind: 'passiveWritten' }, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false }));
    expect(passive.reveal.armedItem).toBeNull();
    expect(transitionCopyMachine(passive, { kind: 'passiveWritten' }, inputFor({ owner: 'A' }))).toBe(passive);

    // Ready promotes once and stays promoted when readiness drops.
    const promoted = reconcileCopyMachine(s, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: true }));
    expect(promoted.reveal.active).toEqual({ panelId: 'orig', seq: s.reveal.seq + 1, restoreHidden: true });
    expect(promoted.reveal.armedItem).toBeNull();
    const dropped = reconcileCopyMachine(promoted, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false }));
    expect(dropped.reveal.active).toBe(promoted.reveal.active);

    // Terminal denial clears armedItem while pending keeps it armed.
    const pendingDenied = reconcileCopyMachine(s, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false, originalDenied: false }));
    expect(pendingDenied.reveal.armedItem).toBe('A');
    const denied = reconcileCopyMachine(pendingDenied, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false, originalDenied: true }));
    expect(denied.reveal.armedItem).toBeNull();
    const afterDenial = reconcileCopyMachine(denied, inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: true, originalDenied: false }));
    expect(afterDenial.reveal.active?.panelId).toBe('local-panel');
  });

  it('rejects invalid transitions by returning the exact previous state reference and handles focusCompleted', () => {
    const inp = inputFor({ owner: 'A' });
    const s = reconcileCopyMachine(createCopyMachineState<string>('A'), inp);
    expect(transitionCopyMachine(s, { kind: 'closeOriginal', originalOpen: false }, inp)).toBe(s);
    expect(transitionCopyMachine(s, { kind: 'closeComparison' }, inp)).toBe(s);
    expect(transitionCopyMachine(s, { kind: 'follow' }, inp)).toBe(s);
    expect(transitionCopyMachine(s, { kind: 'hold', time: HELD, originalReady: false, hasPeriod: true, itemId: 'A' }, inp)).toBe(s);
    expect(transitionCopyMachine(s, { kind: 'hold', time: HELD, originalReady: true, hasPeriod: true, itemId: null }, inp)).toBe(s);
    expect(transitionCopyMachine(s, { kind: 'focusCompleted', actionId: 1 }, inp)).toBe(s);

    const closed = transitionCopyMachine(s, { kind: 'closeLocal' }, inp);
    expect(closed.focus).toEqual({ actionId: 1, slot: 'local' });
    expect(closed.focusSeq).toBe(s.focusSeq + 1);
    expect(closed.actionSeq).toBe(s.actionSeq + 1);
    // Mismatched focus actionId is a no-op; matching clears without bumping actionSeq.
    expect(transitionCopyMachine(closed, { kind: 'focusCompleted', actionId: 99 }, inp)).toBe(closed);
    const completed = transitionCopyMachine(closed, { kind: 'focusCompleted', actionId: 1 }, inp);
    expect(completed.focus).toBeNull();
    expect(completed.actionSeq).toBe(closed.actionSeq);
    expect(completed.lifetime).toBe(closed.lifetime);
  });

  it('advances monotonic counters and clears armedItem on close, comparison close, and savedOpen', () => {
    const inp = inputFor({ owner: 'A', localItem: 'A', target: 'A', originalReady: false });
    const base = reconcileCopyMachine(createCopyMachineState<string>('A'), inp);
    const armed = transitionCopyMachine(base, { kind: 'openLocal', itemId: 'A', linked: true, isSameEffectiveItem: true }, inp);
    expect(armed.reveal.armedItem).toBe('A');
    expect(armed.actionSeq).toBe(base.actionSeq + 1);

    // Owner change increments actionSeq monotonically.
    const nextOwner = reconcileCopyMachine(armed, inputFor({ owner: 'B' }));
    expect(nextOwner.actionSeq).toBe(armed.actionSeq + 1);

    // Owned address away-and-back advances actionSeq without rotating Save lifetime.
    const addr0 = reconcileCopyMachine(createCopyMachineState<string>('A'), inputFor({ owner: 'A', addressKey: '["A","B"]' }));
    const addr1 = reconcileCopyMachine(addr0, inputFor({ owner: 'A', addressKey: '["A","C"]' }));
    const addr2 = reconcileCopyMachine(addr1, inputFor({ owner: 'A', addressKey: '["A","B"]' }));
    expect(addr1.actionSeq).toBe(addr0.actionSeq + 1);
    expect(addr2.actionSeq).toBe(addr1.actionSeq + 1);
    expect(addr2.lifetime).toBe(addr0.lifetime);

    // closeLocal clears armedItem.
    const afterCloseLocal = transitionCopyMachine(armed, { kind: 'closeLocal' }, inp);
    expect(afterCloseLocal.reveal.armedItem).toBeNull();
    expect(afterCloseLocal.focusSeq).toBe(armed.focusSeq + 1);
    expect(afterCloseLocal.actionSeq).toBe(armed.actionSeq + 1);

    // closeOriginal clears armedItem and bumps actionSeq when slots change.
    const held = transitionCopyMachine(armed, { kind: 'hold', time: HELD, originalReady: true, hasPeriod: true, itemId: 'A' }, inp);
    expect(held.actionSeq).toBe(armed.actionSeq + 1);
    const armedHeld = transitionCopyMachine(held, { kind: 'openLocal', itemId: 'A', linked: true, isSameEffectiveItem: true }, inp);
    expect(armedHeld.reveal.armedItem).toBe('A');
    const afterCloseOrig = transitionCopyMachine(armedHeld, { kind: 'closeOriginal', originalOpen: true }, inp);
    expect(afterCloseOrig.reveal.armedItem).toBeNull();
    expect(afterCloseOrig.actionSeq).toBe(armedHeld.actionSeq + 1);
    expect(afterCloseOrig.focusSeq).toBe(armedHeld.focusSeq + 1);

    // closeComparison clears armedItem and bumps actionSeq.
    const afterCloseCopy = transitionCopyMachine(armedHeld, { kind: 'closeComparison' }, inp);
    expect(afterCloseCopy.reveal.armedItem).toBeNull();
    expect(afterCloseCopy.actionSeq).toBe(armedHeld.actionSeq + 1);

    // follow bumps actionSeq.
    const afterFollow = transitionCopyMachine(afterCloseOrig, { kind: 'follow' }, inp);
    expect(afterFollow.actionSeq).toBe(afterCloseOrig.actionSeq + 1);

    // savedOpen clears armedItem and bumps actionSeq.
    const afterOpen = transitionCopyMachine(armedHeld, { kind: 'savedOpen', outcome: null }, inp);
    expect(afterOpen.reveal.armedItem).toBeNull();
    expect(afterOpen.actionSeq).toBe(armedHeld.actionSeq + 1);
  });
});

describe('copySlots over a saved view whose panels cannot be read (#4493)', () => {
  const opened = (viewId = 'A') => transitionCopyMachine(createCopyMachineState<string>('u1:1:MEM'), { kind: 'savedOpen', outcome: 'unreadable', viewId }, inputFor());
  const close = { kind: 'closeComparison' } as const;

  it('writes the panels left on screen after the unreadable copy goes, whatever follows, until another open or owner', () => {
    const unread = opened();
    expect(unread.graph).toBeNull();
    const closed = transitionCopyMachine(unread, close, inputFor());
    expect(closed.graph).toEqual(GRAPH_LITERALS.po);
    // The address takes the original away and brings it back.
    const without = reconcileCopyMachine(closed, inputFor({ target: null }));
    expect(without.graph).toEqual(GRAPH_LITERALS.p);
    expect(reconcileCopyMachine(without, inputFor()).graph).toEqual(GRAPH_LITERALS.po);
    // Another item, the original closed, a hold and its close: none of them reads as the untouched view again.
    expect(transitionCopyMachine(closed, { kind: 'openLocal', itemId: 'B', linked: true, isSameEffectiveItem: false }, inputFor()).graph).toEqual(GRAPH_LITERALS.po);
    expect(transitionCopyMachine(closed, { kind: 'closeOriginal', originalOpen: true }, inputFor({ target: null })).graph).toEqual(GRAPH_LITERALS.p);
    const held = transitionCopyMachine(closed, { kind: 'hold', time: HELD, originalReady: true, hasPeriod: true, itemId: 'A' }, inputFor());
    expect(held.graph).toEqual(GRAPH_LITERALS.poh);
    expect(transitionCopyMachine(held, close, inputFor()).graph).toEqual(GRAPH_LITERALS.po);
    // Following first and closing the copy then ends on the same screen.
    expect(transitionCopyMachine(transitionCopyMachine(unread, { kind: 'follow' }, inputFor()), close, inputFor()).graph).toEqual(GRAPH_LITERALS.po);

    expect(transitionCopyMachine(closed, { kind: 'savedOpen', outcome: null, viewId: 'B' }, inputFor()).graph).toBeNull();
    expect(reconcileCopyMachine(closed, inputFor({ owner: 'u2:1:MEM' })).graph).toBeNull();
  });

  it('drops the unreadable copy when another view or none is bound, and keeps it for its own view', () => {
    const unread = opened();
    expect(transitionCopyMachine(unread, { kind: 'viewBound', viewId: 'A' }, inputFor())).toBe(unread);
    for (const viewId of ['B', null]) {
      const bound = transitionCopyMachine(unread, { kind: 'viewBound', viewId }, inputFor());
      expect(bound.slots).toEqual(PAGE_PANELS);
      expect(bound.graph).toBeNull();
    }
  });

  it.each([['its own view', 'A'], ['another view', 'B'], ['no view', null]] as const)('continues changed panels as a fresh open of them once %s is bound', (_name, viewId) => {
    const act = (state: ReturnType<typeof opened>, ...events: Parameters<typeof transitionCopyMachine<string>>[1][]) =>
      events.reduce((current, event) => transitionCopyMachine(current, event, inputFor()), state);
    const hold = { kind: 'hold', time: HELD, originalReady: true, hasPeriod: true, itemId: 'A' } as const;
    const unread = reconcileCopyMachine(opened(), inputFor());
    for (const changed of [act(unread, { kind: 'follow' }), act(unread, close), act(unread, close, hold)]) {
      const bound = act(changed, { kind: 'viewBound', viewId });
      const { slots, replaced, viewId: boundId, ...rest } = bound;
      const { slots: _slots, replaced: was, viewId: _viewId, ...before } = changed;
      expect([was, replaced, boundId]).toEqual([true, false, viewId]);
      // The save changed nothing on screen: the graph, lifetime, address, reveal, focus and counters are the same.
      expect(rest).toEqual(before);
      expect(rest.graph).toBe(before.graph);
      expect(rest.lifetime).toBe(before.lifetime);
      expect(reconcileCopyMachine(bound, inputFor())).toBe(bound);

      const fresh = act(unread, { kind: 'savedOpen', outcome: changed.graph, viewId: viewId ?? undefined });
      expect(slots).toEqual(fresh.slots);
      expect(act(bound, close).graph).toEqual(act(fresh, close).graph);
      expect(act(bound, { kind: 'closeOriginal', originalOpen: true }).graph).toEqual(act(fresh, { kind: 'closeOriginal', originalOpen: true }).graph);
    }
  });
});
