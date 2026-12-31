import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ApiResponse, ColumnarRows } from '@ap/contracts';
import {
  INITIAL_WAFER_ACCESS,
  effectiveOwedLinks,
  reduceWaferAccess,
  requiredWaferReads,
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
  visitsOwed: true,
  linksOwed: [],
  linksSettled: [],
  awaiting: false,
  needsSummaryRefresh: false,
  epoch: 1,
  ...overrides,
});

const refusedLinks = (
  linksOwed: readonly string[] = ['w1', 'w2'],
  overrides: Partial<Extract<WaferAccessState, { status: 'refused' }>> = {},
): WaferAccessState => ({
  status: 'refused',
  response: deniedA,
  visitsOwed: false,
  linksOwed,
  linksSettled: [],
  awaiting: false,
  needsSummaryRefresh: false,
  epoch: 1,
  ...overrides,
});

describe('waferAccess state table', () => {
  const cases: readonly (readonly [string, WaferAccessState, WaferAccessEvent, WaferAccessState])[] = [
    ['open + refuse-visits -> refused(visits)', INITIAL_WAFER_ACCESS, { type: 'refuse-visits', response: deniedA }, refusedVisits()],
    ['open + refuse-links -> refused(links)', INITIAL_WAFER_ACCESS, { type: 'refuse-links', response: deniedA, askedKeys: ['w1', 'w2'] }, refusedLinks(['w1', 'w2'])],
    ['open + retry -> open', INITIAL_WAFER_ACCESS, { type: 'retry' }, INITIAL_WAFER_ACCESS],
    ['open + refresh -> open', INITIAL_WAFER_ACCESS, { type: 'refresh' }, INITIAL_WAFER_ACCESS],
    ['open + answer-visits -> open', INITIAL_WAFER_ACCESS, { type: 'answer-visits', summaryKeys: ['w1'] }, INITIAL_WAFER_ACCESS],
    ['open + fail-visits -> open', INITIAL_WAFER_ACCESS, { type: 'fail-visits' }, INITIAL_WAFER_ACCESS],
    ['open + answer-link -> open', INITIAL_WAFER_ACCESS, { type: 'answer-link', key: 'w1', summaryKeys: ['w1'] }, INITIAL_WAFER_ACCESS],
    ['open + fail-link -> open', INITIAL_WAFER_ACCESS, { type: 'fail-link', key: 'w1', versionChanged: false, summaryKeys: ['w1'] }, INITIAL_WAFER_ACCESS],

    ['refused(visits) + retry -> awaiting, epoch+1', refusedVisits(), { type: 'retry' }, refusedVisits({ awaiting: true, epoch: 2 })],
    ['refused(visits, awaiting) + retry -> unchanged', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'retry' }, refusedVisits({ awaiting: true, epoch: 2 })],
    ['refused(visits) + refresh -> stays refused, awaiting, epoch+1', refusedVisits(), { type: 'refresh' }, refusedVisits({ awaiting: true, epoch: 2 })],
    ['refused(visits, awaiting) + fail-visits -> awaiting false', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'fail-visits' }, refusedVisits({ awaiting: false, epoch: 2 })],
    ['refused(visits, awaiting) + refuse-visits -> awaiting false, epoch+1', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'refuse-visits', response: deniedB }, refusedVisits({ response: deniedB, awaiting: false, epoch: 3 })],
    ['refused(visits) + refuse-links -> both owed', refusedVisits(), { type: 'refuse-links', response: deniedB, askedKeys: ['w2'] }, refusedVisits({ response: deniedB, linksOwed: ['w2'], epoch: 2 })],
    ['refused(visits) + answer-visits -> open', refusedVisits({ awaiting: true, epoch: 2 }), { type: 'answer-visits', summaryKeys: ['w1'] }, { status: 'open', epoch: 2 }],
    ['refused(visits+links) + answer-visits -> links owed, awaiting, epoch+1', refusedVisits({ linksOwed: ['w2'], awaiting: true, epoch: 2 }), { type: 'answer-visits', summaryKeys: ['w1', 'w2'] }, refusedLinks(['w2'], { awaiting: true, epoch: 3 })],
    ['refused(visits+links) + answer-link -> ignored while visits owed', refusedVisits({ linksOwed: ['w2'], awaiting: true, epoch: 2 }), { type: 'answer-link', key: 'w2', summaryKeys: ['w1', 'w2'] }, refusedVisits({ linksOwed: ['w2'], awaiting: true, epoch: 2 })],

    ['refused(links) + refuse-links -> merges owed keys', refusedLinks(['w1']), { type: 'refuse-links', response: deniedB, askedKeys: ['w1', 'w2'] }, refusedLinks(['w1', 'w2'], { response: deniedB, epoch: 2 })],
    ['refused(links) + retry -> awaiting, clears settled, epoch+1', refusedLinks(['w1', 'w2'], { linksSettled: ['w1'] }), { type: 'retry' }, refusedLinks(['w1', 'w2'], { linksSettled: [], awaiting: true, epoch: 2 })],
    ['refused(links) + refresh -> awaiting, clears settled and version flag, epoch+1', refusedLinks(['w1', 'w2'], { linksSettled: ['w1'], needsSummaryRefresh: true }), { type: 'refresh' }, refusedLinks(['w1', 'w2'], { linksSettled: [], awaiting: true, needsSummaryRefresh: false, epoch: 2 })],
    ['refused(links) + answer-link(non-owed) -> unchanged', refusedLinks(['w2'], { awaiting: true, epoch: 2 }), { type: 'answer-link', key: 'w1', summaryKeys: ['w1', 'w2'] }, refusedLinks(['w2'], { awaiting: true, epoch: 2 })],
    ['refused(links) + answer-link(partial) -> records settled', refusedLinks(['w1', 'w2'], { awaiting: true, epoch: 2 }), { type: 'answer-link', key: 'w1', summaryKeys: ['w1', 'w2'] }, refusedLinks(['w1', 'w2'], { linksSettled: ['w1'], awaiting: true, epoch: 2 })],
    ['refused(links) + answer-link(last) -> open', refusedLinks(['w1', 'w2'], { linksSettled: ['w1'], awaiting: true, epoch: 2 }), { type: 'answer-link', key: 'w2', summaryKeys: ['w1', 'w2'] }, { status: 'open', epoch: 2 }],
    ['refused(links) + answer-link(fallback first when owed gone) -> open', refusedLinks(['old'], { awaiting: true, epoch: 2 }), { type: 'answer-link', key: 'w1', summaryKeys: ['w1', 'w2'] }, { status: 'open', epoch: 2 }],
    ['refused(links) + answer-link(empty summary) -> stays refused', refusedLinks(['w1'], { awaiting: true, epoch: 2 }), { type: 'answer-link', key: 'w1', summaryKeys: [] }, refusedLinks(['w1'], { awaiting: true, epoch: 2 })],
    ['refused(links) + fail-link(ordinary) -> awaiting false, keeps needsSummaryRefresh false', refusedLinks(['w1', 'w2'], { linksSettled: ['w1'], awaiting: true, epoch: 2 }), { type: 'fail-link', key: 'w2', versionChanged: false, summaryKeys: ['w1', 'w2'] }, refusedLinks(['w1', 'w2'], { linksSettled: ['w1'], awaiting: false, needsSummaryRefresh: false, epoch: 2 })],
    ['refused(links) + fail-link(versionChanged) -> awaiting false, needsSummaryRefresh true', refusedLinks(['w1', 'w2'], { linksSettled: ['w1'], awaiting: true, epoch: 2 }), { type: 'fail-link', key: 'w2', versionChanged: true, summaryKeys: ['w1', 'w2'] }, refusedLinks(['w1', 'w2'], { linksSettled: ['w1'], awaiting: false, needsSummaryRefresh: true, epoch: 2 })],
  ];

  it.each(cases)('%s', (_name, initial, event, expected) => {
    expect(reduceWaferAccess(initial, event)).toEqual(expected);
  });
});

describe('waferAccess invariants (fast-check)', () => {
  type Step =
    | { readonly kind: 'refuse-visits' }
    | { readonly kind: 'refuse-links'; readonly keys: readonly string[] }
    | { readonly kind: 'retry' }
    | { readonly kind: 'answer-visits' }
    | { readonly kind: 'fail-visits' }
    | { readonly kind: 'answer-link'; readonly key: string }
    | { readonly kind: 'fail-link'; readonly key: string; readonly versionChanged: boolean }
    | { readonly kind: 'refresh'; readonly nextSummary: readonly string[] }
    | { readonly kind: 'toggle-line' }
    | { readonly kind: 'undo' };

  const keyArb = fc.constantFrom('w1', 'w2', 'w3', 'w4');
  const summaryArb = fc.uniqueArray(keyArb, { minLength: 1, maxLength: 4 });
  const stepArb: fc.Arbitrary<Step> = fc.oneof(
    fc.constant<Step>({ kind: 'refuse-visits' }),
    fc.uniqueArray(keyArb, { minLength: 1, maxLength: 3 }).map((keys): Step => ({ kind: 'refuse-links', keys })),
    fc.constant<Step>({ kind: 'retry' }),
    fc.constant<Step>({ kind: 'answer-visits' }),
    fc.constant<Step>({ kind: 'fail-visits' }),
    keyArb.map((key): Step => ({ kind: 'answer-link', key })),
    fc.record({ kind: fc.constant<'fail-link'>('fail-link'), key: keyArb, versionChanged: fc.boolean() }),
    summaryArb.map((nextSummary): Step => ({ kind: 'refresh', nextSummary })),
    fc.constant<Step>({ kind: 'toggle-line' }),
    fc.constant<Step>({ kind: 'undo' }),
  );

  it('never opens with unsettled obligations, always opens once all owed succeed, and button always leads to a new read or refresh', () => {
    fc.assert(fc.property(
      summaryArb,
      fc.array(stepArb, { minLength: 1, maxLength: 60 }),
      (initialSummary, steps) => {
        let state: WaferAccessState = INITIAL_WAFER_ACCESS;
        let summaryKeys: readonly string[] = initialSummary;
        let lineOn = true;
        const undoStack: boolean[] = [];

        let modelVisitsOwed = false;
        let modelLinksOwed: string[] = [];
        let modelLinksSettled = new Set<string>();

        for (const step of steps) {
          if (step.kind === 'toggle-line') {
            undoStack.push(lineOn);
            lineOn = !lineOn;
          } else if (step.kind === 'undo') {
            if (undoStack.length) lineOn = undoStack.pop()!;
          } else if (step.kind === 'refuse-visits') {
            state = reduceWaferAccess(state, { type: 'refuse-visits', response: deniedA });
            modelVisitsOwed = true;
            modelLinksSettled.clear();
          } else if (step.kind === 'refuse-links') {
            const asked = step.keys.filter(k => summaryKeys.includes(k));
            const effectiveAsked = asked.length ? asked : [summaryKeys[0]!];
            state = reduceWaferAccess(state, { type: 'refuse-links', response: deniedB, askedKeys: effectiveAsked });
            for (const k of effectiveAsked) {
              if (!modelLinksOwed.includes(k)) modelLinksOwed.push(k);
            }
            modelLinksSettled.clear();
          } else if (step.kind === 'retry') {
            const before = state;
            state = reduceWaferAccess(state, { type: 'retry' });
            if (before.status === 'refused' && !before.awaiting) {
              expect(state.status).toBe('refused');
              if (state.status === 'refused') {
                expect(state.awaiting).toBe(true);
                expect(state.epoch).toBeGreaterThan(before.epoch);
                const req = requiredWaferReads(state, summaryKeys);
                expect(req.visits || req.links.length > 0).toBe(true);
              }
              modelLinksSettled.clear();
            }
          } else if (step.kind === 'refresh') {
            const before = state;
            summaryKeys = step.nextSummary;
            state = reduceWaferAccess(state, { type: 'refresh' });
            if (before.status === 'refused') {
              expect(state.status).toBe('refused');
              if (state.status === 'refused') {
                expect(state.awaiting).toBe(true);
                expect(state.epoch).toBeGreaterThan(before.epoch);
              }
              modelLinksSettled.clear();
            }
          } else if (step.kind === 'answer-visits') {
            state = reduceWaferAccess(state, { type: 'answer-visits', summaryKeys });
            if (modelVisitsOwed) {
              modelVisitsOwed = false;
              modelLinksSettled.clear();
            }
          } else if (step.kind === 'fail-visits') {
            state = reduceWaferAccess(state, { type: 'fail-visits' });
            if (state.status === 'refused' && state.visitsOwed) {
              expect(state.awaiting).toBe(false);
            }
          } else if (step.kind === 'answer-link') {
            state = reduceWaferAccess(state, { type: 'answer-link', key: step.key, summaryKeys });
            if (!modelVisitsOwed && modelLinksOwed.length > 0) {
              const eff = effectiveOwedLinks(modelLinksOwed, summaryKeys);
              if (eff.includes(step.key)) {
                modelLinksSettled.add(step.key);
                if (eff.every(k => modelLinksSettled.has(k))) {
                  modelLinksOwed = [];
                  modelLinksSettled.clear();
                }
              }
            }
          } else if (step.kind === 'fail-link') {
            state = reduceWaferAccess(state, {
              type: 'fail-link',
              key: step.key,
              versionChanged: step.versionChanged,
              summaryKeys,
            });
            if (!modelVisitsOwed && modelLinksOwed.length > 0) {
              const eff = effectiveOwedLinks(modelLinksOwed, summaryKeys);
              if (eff.includes(step.key)) {
                modelLinksSettled.delete(step.key);
                expect(state.status).toBe('refused');
                if (state.status === 'refused') {
                  expect(state.awaiting).toBe(false);
                  if (step.versionChanged) expect(state.needsSummaryRefresh).toBe(true);
                }
              }
            }
          }

          const modelHasOwed = modelVisitsOwed || modelLinksOwed.length > 0;
          if (modelHasOwed) {
            expect(state.status).toBe('refused');
            if (state.status === 'refused') {
              const req = requiredWaferReads(state, summaryKeys);
              if (modelVisitsOwed) {
                expect(req.visits).toBe(true);
                expect(req.links).toEqual([]);
              } else {
                expect(req.visits).toBe(false);
                expect(req.links.length).toBeGreaterThan(0);
              }
            }
          } else {
            expect(state.status).toBe('open');
          }
        }
      },
    ), { numRuns: 200 });
  });
});
