import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { ApiResponse, ColumnarRows } from '@ap/contracts';
import {
  INITIAL_WAFER_ACCESS,
  reduceWaferAccess,
  waferAccessRecovery,
  type WaferAccessEvent,
  type WaferAccessState,
} from '../waferAccess';

const deniedA: ApiResponse<ColumnarRows> = {
  outcome: 'forbidden',
  data: null,
  assessments: [],
  trust: null,
  correlationId: 'denied-a',
};

const deniedB: ApiResponse<ColumnarRows> = {
  outcome: 'forbidden',
  data: null,
  assessments: [],
  trust: null,
  correlationId: 'denied-b',
};

const refusedVisits = (overrides: Partial<Extract<WaferAccessState, { status: 'refused' }>> = {}): WaferAccessState => ({
  status: 'refused',
  response: deniedA,
  visits: true,
  links: false,
  awaiting: false,
  needsSummaryRefresh: false,
  epoch: 1,
  ...overrides,
});

const refusedLinks = (overrides: Partial<Extract<WaferAccessState, { status: 'refused' }>> = {}): WaferAccessState => ({
  status: 'refused',
  response: deniedA,
  visits: false,
  links: true,
  awaiting: false,
  needsSummaryRefresh: false,
  epoch: 1,
  ...overrides,
});

describe('waferAccess state table', () => {
  const cases: readonly (readonly [string, WaferAccessState, WaferAccessEvent, WaferAccessState])[] = [
    ['open + refuse(visits) -> refused(visits)', INITIAL_WAFER_ACCESS, { type: 'refuse', read: 'visits', response: deniedA }, refusedVisits()],
    ['open + refuse(links) -> refused(links)', INITIAL_WAFER_ACCESS, { type: 'refuse', read: 'links', response: deniedA }, refusedLinks()],
    ['open + ask(retry) -> open', INITIAL_WAFER_ACCESS, { type: 'ask', kind: 'retry' }, INITIAL_WAFER_ACCESS],
    ['open + ask(refresh) -> open', INITIAL_WAFER_ACCESS, { type: 'ask', kind: 'refresh' }, INITIAL_WAFER_ACCESS],
    ['open + answer(visits) -> open', INITIAL_WAFER_ACCESS, { type: 'answer', read: 'visits' }, INITIAL_WAFER_ACCESS],
    ['open + answer(links) -> open', INITIAL_WAFER_ACCESS, { type: 'answer', read: 'links' }, INITIAL_WAFER_ACCESS],
    ['open + fail(visits) -> open', INITIAL_WAFER_ACCESS, { type: 'fail', read: 'visits', versionChanged: false }, INITIAL_WAFER_ACCESS],
    ['open + fail(links) -> open', INITIAL_WAFER_ACCESS, { type: 'fail', read: 'links', versionChanged: false }, INITIAL_WAFER_ACCESS],

    ['refused(visits) + ask(retry) -> awaiting, epoch+1', refusedVisits(), { type: 'ask', kind: 'retry' }, refusedVisits({ awaiting: true, epoch: 2 })],
    ['refused(visits, awaiting) + ask(retry) -> unchanged', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'ask', kind: 'retry' }, refusedVisits({ awaiting: true, epoch: 2 })],
    ['refused(visits) + ask(refresh) -> awaiting, epoch+1', refusedVisits(), { type: 'ask', kind: 'refresh' }, refusedVisits({ awaiting: true, epoch: 2 })],
    ['refused(visits, awaiting) + ask(refresh) -> stays awaiting, epoch+1', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'ask', kind: 'refresh' }, refusedVisits({ awaiting: true, epoch: 3 })],
    ['refused(visits, awaiting) + fail(visits) -> awaiting false', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'fail', read: 'visits', versionChanged: false }, refusedVisits({ awaiting: false, epoch: 2 })],
    ['refused(visits, awaiting) + refuse(visits) -> awaiting false, epoch+1', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'refuse', read: 'visits', response: deniedB }, refusedVisits({ response: deniedB, awaiting: false, epoch: 3 })],
    ['refused(visits) + refuse(links) -> both owed, epoch+1', refusedVisits(), { type: 'refuse', read: 'links', response: deniedB }, refusedVisits({ response: deniedB, links: true, epoch: 2 })],
    ['refused(visits, !awaiting) + answer(visits) -> ignored', refusedVisits(), { type: 'answer', read: 'visits' }, refusedVisits()],
    ['refused(visits, awaiting) + answer(visits) -> open', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'answer', read: 'visits' }, { status: 'open', epoch: 2 }],
    ['refused(visits+links, awaiting) + answer(visits) -> links owed, awaiting, epoch+1', refusedVisits({ links: true, awaiting: true, epoch: 2 }), { type: 'answer', read: 'visits' }, refusedLinks({ awaiting: true, epoch: 3 })],
    ['refused(visits+links, awaiting) + answer(links) -> ignored while visits owed', refusedVisits({ links: true, awaiting: true, epoch: 2 }), { type: 'answer', read: 'links' }, refusedVisits({ links: true, awaiting: true, epoch: 2 })],

    ['refused(links) + refuse(links) -> stays refused(links), epoch+1', refusedLinks(), { type: 'refuse', read: 'links', response: deniedB }, refusedLinks({ response: deniedB, epoch: 2 })],
    ['refused(links) + ask(retry) -> awaiting, clears version flag, epoch+1', refusedLinks({ needsSummaryRefresh: true }), { type: 'ask', kind: 'retry' }, refusedLinks({ awaiting: true, needsSummaryRefresh: false, epoch: 2 })],
    ['refused(links) + ask(refresh) -> awaiting, clears version flag, epoch+1', refusedLinks({ needsSummaryRefresh: true }), { type: 'ask', kind: 'refresh' }, refusedLinks({ awaiting: true, needsSummaryRefresh: false, epoch: 2 })],
    ['refused(links, !awaiting) + answer(links) -> ignored', refusedLinks(), { type: 'answer', read: 'links' }, refusedLinks()],
    ['refused(links, awaiting) + answer(links) -> open', refusedLinks({ awaiting: true, epoch: 2 }), { type: 'answer', read: 'links' }, { status: 'open', epoch: 2 }],
    ['refused(links, awaiting) + fail(links, pending: true) -> keeps awaiting', refusedLinks({ awaiting: true, epoch: 2 }), { type: 'fail', read: 'links', versionChanged: false, pending: true }, refusedLinks({ awaiting: true, epoch: 2 })],
    ['refused(links, awaiting) + fail(links, pending: false) -> awaiting false', refusedLinks({ awaiting: true, epoch: 2 }), { type: 'fail', read: 'links', versionChanged: false, pending: false }, refusedLinks({ awaiting: false, epoch: 2 })],
    ['refused(links, awaiting) + fail(links, versionChanged, pending: false) -> awaiting false, needsSummaryRefresh true', refusedLinks({ awaiting: true, epoch: 2 }), { type: 'fail', read: 'links', versionChanged: true, pending: false }, refusedLinks({ awaiting: false, needsSummaryRefresh: true, epoch: 2 })],
    ['refused(links, awaiting) + fail(links, versionChanged, pending: true) -> keeps awaiting, needsSummaryRefresh true', refusedLinks({ awaiting: true, epoch: 2 }), { type: 'fail', read: 'links', versionChanged: true, pending: true }, refusedLinks({ awaiting: true, needsSummaryRefresh: true, epoch: 2 })],
  ];

  it.each(cases)('%s', (_name, initial, event, expected) => {
    expect(reduceWaferAccess(initial, event)).toEqual(expected);
  });

  it('waferAccessRecovery builds one shared recovery object for open, refused, busy, and stale-version states', () => {
    const onRetry = vi.fn();
    const onRefreshSummary = vi.fn();
    const base = { message: 'denied', retryLabel: 'Retry', refreshLabel: 'Refresh', onRetry, onRefreshSummary };

    expect(waferAccessRecovery(INITIAL_WAFER_ACCESS, base)).toBeNull();
    expect(waferAccessRecovery(refusedLinks(), base)).toEqual({
      message: 'denied',
      busy: false,
      retryLabel: 'Retry',
      onRetry,
    });
    expect(waferAccessRecovery(refusedLinks({ awaiting: true }), base)).toEqual({
      message: 'denied',
      busy: true,
      retryLabel: 'Retry',
      onRetry,
    });
    expect(waferAccessRecovery(refusedLinks({ needsSummaryRefresh: true }), base)).toEqual({
      message: 'denied',
      busy: false,
      retryLabel: 'Retry',
      onRetry,
      refreshLabel: 'Refresh',
      onRefreshSummary,
    });
    expect(waferAccessRecovery(refusedLinks({ needsSummaryRefresh: true }), { ...base, summaryRefreshing: true })?.busy).toBe(true);
  });
});

describe('waferAccess epoch & window model (fast-check)', () => {
  type Step =
    | { readonly kind: 'ask-window'; readonly window: string }
    | { readonly kind: 'refuse'; readonly read: 'visits' | 'links' }
    | { readonly kind: 'retry' }
    | { readonly kind: 'refresh' }
    | { readonly kind: 'deliver-visits'; readonly outcome: 'ok' | 'too_large' | 'error'; readonly fromEpochOffset: number }
    | { readonly kind: 'deliver-link'; readonly window: string; readonly outcome: 'ok' | 'too_large' | 'error' | 'changed'; readonly fromEpochOffset: number };

  const winArb = fc.constantFrom('w1', 'w2', 'w3');
  const stepArb: fc.Arbitrary<Step> = fc.oneof(
    winArb.map((window): Step => ({ kind: 'ask-window', window })),
    fc.constantFrom<'visits' | 'links'>('visits', 'links').map((read): Step => ({ kind: 'refuse', read })),
    fc.constant<Step>({ kind: 'retry' }),
    fc.constant<Step>({ kind: 'refresh' }),
    fc.record({
      kind: fc.constant<'deliver-visits'>('deliver-visits'),
      outcome: fc.constantFrom<'ok' | 'too_large' | 'error'>('ok', 'too_large', 'error'),
      fromEpochOffset: fc.constantFrom(0, 1),
    }),
    fc.record({
      kind: fc.constant<'deliver-link'>('deliver-link'),
      window: winArb,
      outcome: fc.constantFrom<'ok' | 'too_large' | 'error' | 'changed'>('ok', 'too_large', 'error', 'changed'),
      fromEpochOffset: fc.constantFrom(0, 1),
    }),
  );

  it('never shows data from an old epoch, never closes after both endpoints succeed in the current epoch, and never opens without', () => {
    fc.assert(fc.property(
      fc.array(stepArb, { minLength: 1, maxLength: 80 }),
      steps => {
        let state: WaferAccessState = INITIAL_WAFER_ACCESS;
        // Epoch of the last refusal (-1 before any refusal)
        let lastRefusalEpoch = -1;
        // Tracks which window was answered in which epoch
        const answeredWindowEpoch = new Map<string, number>();
        // Tracks which windows are currently pending in the current epoch
        let pendingLinks = new Set<string>();
        // Independent model of endpoint debt
        let modelVisitsOwed = false;
        let modelLinksOwed = false;
        let modelAwaiting = false;

        const visibleWindows = () => {
          if (state.status === 'refused') return [];
          return [...answeredWindowEpoch.entries()]
            .filter(([, epoch]) => epoch === state.epoch)
            .map(([win]) => win);
        };

        for (const step of steps) {
          if (step.kind === 'ask-window') {
            // Between refusal and press, nothing is asked; while open, windows can be asked.
            if (state.status === 'open') {
              pendingLinks.add(step.window);
            }
          } else if (step.kind === 'refuse') {
            state = reduceWaferAccess(state, { type: 'refuse', read: step.read, response: deniedA });
            lastRefusalEpoch = state.epoch;
            pendingLinks = new Set();
            if (step.read === 'visits') modelVisitsOwed = true;
            else modelLinksOwed = true;
            modelAwaiting = false;
          } else if (step.kind === 'retry' || step.kind === 'refresh') {
            const before = state;
            state = reduceWaferAccess(state, { type: 'ask', kind: step.kind });
            if (before.status === 'refused' && (step.kind === 'refresh' || !before.awaiting)) {
              modelAwaiting = true;
              pendingLinks = !modelVisitsOwed && modelLinksOwed ? new Set(['w1', 'w2']) : new Set();
            }
          } else if (step.kind === 'deliver-visits') {
            const answerEpoch = state.epoch - step.fromEpochOffset;
            // Old-epoch answers are retired before reaching the reducer
            if (answerEpoch !== state.epoch) continue;
            if (state.status === 'refused' && state.awaiting && state.visits) {
              if (step.outcome === 'ok' || step.outcome === 'too_large') {
                state = reduceWaferAccess(state, { type: 'answer', read: 'visits' });
                modelVisitsOwed = false;
                if (modelLinksOwed) {
                  pendingLinks = new Set(['w1', 'w2']);
                } else {
                  modelAwaiting = false;
                }
              } else {
                state = reduceWaferAccess(state, { type: 'fail', read: 'visits', versionChanged: false });
                modelAwaiting = false;
              }
            }
          } else if (step.kind === 'deliver-link') {
            const answerEpoch = state.epoch - step.fromEpochOffset;
            // Old-epoch answers are retired by readId epoch before reaching the reducer or display
            if (answerEpoch !== state.epoch) continue;
            if (state.status === 'open') {
              if (step.outcome === 'ok') {
                answeredWindowEpoch.set(step.window, answerEpoch);
              }
              pendingLinks.delete(step.window);
            } else if (state.awaiting && !state.visits && state.links && pendingLinks.has(step.window)) {
              pendingLinks.delete(step.window);
              if (step.outcome === 'ok' || step.outcome === 'too_large') {
                if (step.outcome === 'ok') answeredWindowEpoch.set(step.window, answerEpoch);
                state = reduceWaferAccess(state, { type: 'answer', read: 'links' });
                modelLinksOwed = false;
                modelAwaiting = false;
              } else {
                state = reduceWaferAccess(state, {
                  type: 'fail',
                  read: 'links',
                  versionChanged: step.outcome === 'changed',
                  pending: pendingLinks.size > 0,
                });
                if (pendingLinks.size === 0) modelAwaiting = false;
              }
            }
          }

          // Invariant 1: nothing from an old epoch (at or before the last refusal) is ever shown.
          for (const win of visibleWindows()) {
            const winEpoch = answeredWindowEpoch.get(win)!;
            expect(winEpoch).toBeGreaterThan(lastRefusalEpoch);
            expect(winEpoch).toBe(state.epoch);
          }

          // Invariant 2: access is never closed after both endpoints have succeeded; never open while either owes.
          if (modelVisitsOwed || modelLinksOwed) {
            expect(state.status).toBe('refused');
            if (state.status === 'refused') {
              expect(state.visits).toBe(modelVisitsOwed);
              expect(state.links).toBe(modelLinksOwed);
              expect(state.awaiting).toBe(modelAwaiting);
            }
          } else {
            expect(state.status).toBe('open');
          }
        }
      },
    ), { numRuns: 200 });
  });
});
