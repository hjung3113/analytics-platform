import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { setFlagsFromString } from 'node:v8';
import { act, cleanup, render } from '@testing-library/react';
import { Activity, StrictMode, Suspense, startTransition, use, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, OUTCOMES, spaceId, type ApiResponse, type MenuQuery, type Outcome, type PlatformAdapter, type Session } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useQueryEngine } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { noContext, settleQueries, testAdapter, testSession, testSpace } from '../../testing';
import type { UseActivationReadOptions } from '../activation-read';
import { useProtectedPlatformQuery } from '../protected-query';
import type { PlatformQueryOptions, QueryState } from '../query';

const transportObserver = vi.hoisted(() => ({
  onStart: null as ((event: { activation: number }) => void) | null,
  transformStart: null as ((event: { activation: number }) => { activation: number }) | null,
}));

vi.mock('../activation-read', async importOriginal => {
  const actual = await importOriginal<typeof import('../activation-read')>();
  return {
    ...actual,
    useActivationRead: <T,>(options: UseActivationReadOptions<T>) => {
      const owner = useRef({ activation: null as object | null, identityHash: '', count: 0 });
      const result = actual.useActivationRead({
        ...options,
        run: signal => {
          const event = transportObserver.transformStart
            ? transportObserver.transformStart({ activation: owner.current.count })
            : { activation: owner.current.count };
          transportObserver.onStart?.(event);
          return options.run(signal);
        },
      });
      useInsertionEffect(() => {
        const last = owner.current;
        if (last.activation === result.activation) return;
        // The model numbers activations: mount is 1, then each new identity and each new demand while enabled.
        const counts = last.activation === null || last.identityHash !== options.identityHash || options.enabled;
        owner.current = {
          activation: result.activation,
          identityHash: options.identityHash,
          count: last.count + (counts ? 1 : 0),
        };
      });
      return result;
    },
  };
});

const testDir = dirname(fileURLToPath(import.meta.url));
const queryDir = resolve(testDir, '..');

const meta = {
  description: { ko: '', en: '' },
  icon: House,
  permission: 'platform:view' as const,
  requiresScope: false,
  pageType: 'analysis' as const,
  query: { mode: 'live' as const },
  pageKeys: [],
};
const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const group = { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [group],
  menus: [{ ...meta, id: 'home', group: group.id, primary: true, label: { ko: '홈', en: 'Home' }, path: '/', context: noContext, features }],
});

const flush = settleQueries;

type HookUnderTest = <T>(
  run: (signal: AbortSignal) => Promise<ApiResponse<T>>,
  options?: PlatformQueryOptions,
) => QueryState<T>;

type Call = {
  request: MenuQuery;
  signal: AbortSignal | undefined;
  resolve: (n: number) => void;
  forbid: () => void;
  reject: (error: unknown) => void;
};

type TaggedCall<T = { n: number; input: string }> = {
  id: number;
  input: string;
  signal: AbortSignal;
  settled: boolean;
  resolve: (data?: T) => void;
  resolveEmpty: () => void;
  resolveError: (message?: string) => void;
  forbid: () => void;
  resolveTooLarge: () => void;
  resolveTimeout: () => void;
  reject: (error?: unknown) => void;
};

function harness(over: Partial<PlatformAdapter> = {}) {
  const calls: Call[] = [];
  const listeners = new Set<() => void>();
  const sessions = Object.fromEntries(
    ['u1', 'u2'].map((id): [string, Session] => [id, testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } })]),
  );
  let current = sessions.u1!;
  const adapter = testAdapter({
    session: () => current,
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    menuQuery: vi.fn((request: MenuQuery, signal?: AbortSignal) => new Promise<ApiResponse<unknown>>((resolve, reject) => {
      calls.push({
        request,
        signal,
        reject,
        forbid: () => resolve({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied' }),
        resolve: n => resolve({ outcome: 'ok', data: { n }, assessments: [], trust: null, correlationId: `c${n}` }),
      });
    })) as never,
    ...over,
  });
  return {
    adapter,
    calls,
    switchUser: (id: 'u1' | 'u2') => act(() => { current = sessions[id]!; listeners.forEach(listener => listener()); }),
    bumpRevision: () => act(() => { listeners.forEach(listener => listener()); }),
  };
}

function taggedDeferredAdapter() {
  const calls: TaggedCall[] = [];
  const run = (signal: AbortSignal, input: string) => new Promise<ApiResponse<{ n: number; input: string }>>((resolve, reject) => {
    const id = calls.length + 1;
    const tag = `call#${id}:${input}`;
    const entry: TaggedCall = {
      id,
      input,
      signal,
      settled: false,
      resolve: data => {
        entry.settled = true;
        resolve({ outcome: 'ok', data: data ?? { n: id, input }, assessments: [], trust: null, correlationId: tag });
      },
      resolveEmpty: () => {
        entry.settled = true;
        resolve({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: tag });
      },
      resolveError: message => {
        entry.settled = true;
        resolve({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: tag, message: message ?? tag });
      },
      forbid: () => {
        entry.settled = true;
        resolve({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: tag });
      },
      resolveTooLarge: () => {
        entry.settled = true;
        resolve({ outcome: 'too_large', data: null, assessments: [], trust: null, correlationId: tag });
      },
      resolveTimeout: () => {
        entry.settled = true;
        resolve({ outcome: 'timeout', data: null, assessments: [], trust: null, correlationId: tag });
      },
      reject: error => {
        entry.settled = true;
        reject(error ?? new Error(tag));
      },
    };
    calls.push(entry);
  });
  return { calls, run };
}

function tree(adapter: PlatformAdapter, ui: ReactNode) {
  return (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        {ui}
      </PlatformProvider>
    </I18nProvider>
  );
}

type ProtectedSnapshot<T> = {
  status: QueryState<T>['status'];
  outcome: ApiResponse<T>['outcome'] | null;
  data: T | null;
  completedAt: number | null;
  previousResult: QueryState<T>['previousResult'];
  cancelled: QueryState<T>['cancelled'];
};

type FullTrailSnapshot<T> = ProtectedSnapshot<T> & {
  hasCancel: boolean;
  missingCount: number;
};

const snapshotOf = <T,>(state: QueryState<T>): ProtectedSnapshot<T> => ({
  status: state.status,
  outcome: state.response?.outcome ?? null,
  data: state.response?.data ?? null,
  completedAt: state.completedAt,
  previousResult: state.previousResult,
  cancelled: state.cancelled,
});

const fullSnapshotOf = <T,>(state: QueryState<T>): FullTrailSnapshot<T> => ({
  ...snapshotOf(state),
  hasCancel: typeof state.cancel === 'function',
  missingCount: state.missing.length,
});

const loadingSnapshot: ProtectedSnapshot<never> = {
  status: 'loading',
  outcome: null,
  data: null,
  completedAt: null,
  previousResult: undefined,
  cancelled: undefined,
};

// S4: single shared typed cancelled-state expectation in this test file.
const cancelledSnapshot: ProtectedSnapshot<never> = {
  status: 'done',
  outcome: null,
  data: null,
  completedAt: null,
  previousResult: undefined,
  cancelled: true,
};

const expectAllLoading = <T,>(commits: readonly ProtectedSnapshot<T>[]) => {
  expect(commits.length).toBeGreaterThan(0);
  for (const commit of commits) expect(commit).toEqual(loadingSnapshot);
};

const expectTransitionTo = <T,>(commits: readonly ProtectedSnapshot<T>[], settled: ProtectedSnapshot<T>) => {
  expect(commits.length).toBeGreaterThanOrEqual(2);
  for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);
  expect(commits.at(-1)).toEqual(settled);
};

const protectedEntries = (client: QueryClient) =>
  client.getQueryCache().findAll({ queryKey: ['platform-protected'] });

function trackOnlineSubscriptions() {
  let active = 0;
  let peak = 0;
  const original = onlineManager.subscribe.bind(onlineManager);
  const spy = vi.spyOn(onlineManager, 'subscribe').mockImplementation(listener => {
    active += 1;
    if (active > peak) peak = active;
    const unsub = original(listener);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        active -= 1;
      }
      unsub();
    };
  });
  return {
    get active() { return active; },
    get peak() { return peak; },
    restore() { spy.mockRestore(); },
  };
}

function createLayoutHarness(useHook: HookUnderTest, placement: 'own' | 'child') {
  const { adapter } = harness();
  const { calls, run } = taggedDeferredAdapter();
  let current!: QueryState<{ n: number; input: string }>;
  let client!: QueryClient;
  let pendingAction: (() => void) | null = null;
  let fireCurrentCancelOnMount = false;

  function ChildEffect({ trigger, query }: { trigger: number; query: QueryState<{ n: number; input: string }> }) {
    const mountedRef = useRef(false);
    useLayoutEffect(() => {
      if (!mountedRef.current) {
        mountedRef.current = true;
        if (fireCurrentCancelOnMount) {
          fireCurrentCancelOnMount = false;
          query.cancel?.();
        }
      }
      const action = pendingAction;
      pendingAction = null;
      action?.();
    }, [trigger, query]);
    return null;
  }

  function Probe({ filter, enabled = true, epoch = 0, trigger = 0 }: { filter: string; enabled?: boolean; epoch?: number; trigger?: number }) {
    const engine = useQueryEngine();
    const query = useHook(signal => run(signal, filter), {
      pageInputs: filter,
      identity: 'session',
      enabled,
      refreshEpoch: epoch,
    });
    const mountedRef = useRef(false);
    useLayoutEffect(() => {
      client = engine.client;
      current = query;
      if (placement === 'own') {
        if (!mountedRef.current) {
          mountedRef.current = true;
          if (fireCurrentCancelOnMount) {
            fireCurrentCancelOnMount = false;
            query.cancel?.();
          }
        }
        const action = pendingAction;
        pendingAction = null;
        action?.();
      }
    });
    return placement === 'child' ? <ChildEffect trigger={trigger} query={query} /> : null;
  }

  return {
    adapter,
    calls,
    Probe,
    get current() { return current; },
    get client() { return client; },
    scheduleOnNextCommit(fn: () => void) { pendingAction = fn; },
    cancelOnMount() { fireCurrentCancelOnMount = true; },
  };
}

const eventPhases = ['handler', 'own layout', 'child layout', 'child layout cleanup', 'passive'] as const;
type EventPhase = typeof eventPhases[number];
type PhaseEvent = { phase: EventPhase; fire: () => void };
const oracleEvents = ['reconnect', 'restart', 'cancel', 'settle'] as const;
type OracleEvent = typeof oracleEvents[number];

function useOwnPhaseEvent(event: PhaseEvent | null) {
  useLayoutEffect(() => {
    if (event?.phase === 'own layout') event.fire();
  }, [event]);
  useEffect(() => {
    if (event?.phase === 'passive') event.fire();
  }, [event]);
}

function ChildPhaseEvent({ event, deliverCleanup }: { event: PhaseEvent | null; deliverCleanup: () => void }) {
  useLayoutEffect(() => {
    if (event?.phase === 'child layout') event.fire();
    return deliverCleanup;
  }, [event, deliverCleanup]);
  return null;
}

async function deleteBeforePassiveCleanup(remove: () => void, cleanedUp: Promise<void>) {
  // Let React's scheduler commit the deletion and schedule passive effects separately.
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    startTransition(remove);
    await cleanedUp;
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
}

async function observeScheduledCommit(action: () => void, passiveCommit: Promise<void>) {
  // Use the normal scheduler so async act cannot drain passive effects before the layout microtasks.
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    action();
    await passiveCommit;
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
  await flush();
}

function deferredCommit() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

type OracleCoverage = {
  seed: number;
  sequences: number;
  stepsPerSequence: number;
  totalSteps: number;
  totalCalls: number;
  restarts: number;
  inFlightRestarts: number;
  settledRestarts: number;
  cancels: number;
  lateCancels: number;
  offlineWaits: number;
  livenessChecks: number;
  cancelStabilityChecks: number;
  heldActions: Record<'cancel' | 'restart', number>;
  urgentActions: Record<'input' | 'cancel' | 'restart', number>;
  reconnectingDeletions: number;
  phases: Record<OracleEvent, Record<EventPhase, number>>;
  outcomes: Record<Outcome, number> & {
    errorEnvelope: number;
    errorRejection: number;
  };
};

type OraclePayload = { callId: number; input: 'A' | 'B'; activation: number };
type OracleSettleKind = Outcome | 'error_reject';
type CommitSchedule = {
  action: 'cancel' | 'restart' | 'input' | 'closed gate';
  mode: 'direct' | 'transition';
};

function parseTaggedIdentity(response: ApiResponse<OraclePayload>): {
  callId: number;
  input: 'A' | 'B';
  activation: number;
  viaRejection: boolean;
} | null {
  const corrMatch = response.correlationId.match(/^call#(\d+):([AB]):act#(\d+)$/);
  if (corrMatch) {
    return {
      callId: Number(corrMatch[1]),
      input: corrMatch[2] as 'A' | 'B',
      activation: Number(corrMatch[3]),
      viaRejection: false,
    };
  }
  if (response.outcome === 'error' && response.message) {
    const errMatch = response.message.match(/call#(\d+):([AB]):act#(\d+)/);
    if (errMatch) {
      return {
        callId: Number(errMatch[1]),
        input: errMatch[2] as 'A' | 'B',
        activation: Number(errMatch[3]),
        viaRejection: true,
      };
    }
  }
  return null;
}

async function runGeneratedOracle(options: {
  useHook: HookUnderTest;
  seed?: number;
  sequences?: number;
  stepsPerSequence?: number;
  withPhases?: boolean;
  withSchedule?: 'held' | 'deletion';
  commitSchedule?: CommitSchedule;
}): Promise<OracleCoverage> {
  const {
    useHook,
    seed = 0x4164_0005,
    sequences = 48,
    stepsPerSequence = 24,
    withPhases = false,
    withSchedule,
    commitSchedule,
  } = options;

  // The phased oracle uses only protected reads, so React's async act drains the work without TanStack timers.
  const flushStep = withPhases ? () => act(async () => {}) : flush;

  let prng = seed >>> 0;
  const nextInt = (max: number) => {
    prng = (prng + 0x6d2b79f5) >>> 0;
    let t = Math.imul(prng ^ (prng >>> 15), 1 | prng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % max;
  };

  const phaseCounts = (): Record<EventPhase, number> => ({
    handler: 0,
    'own layout': 0,
    'child layout': 0,
    'child layout cleanup': 0,
    passive: 0,
  });
  const coverage: OracleCoverage = {
    seed,
    sequences,
    stepsPerSequence,
    totalSteps: sequences * stepsPerSequence,
    totalCalls: 0,
    restarts: 0,
    inFlightRestarts: 0,
    settledRestarts: 0,
    cancels: 0,
    lateCancels: 0,
    offlineWaits: 0,
    livenessChecks: 0,
    cancelStabilityChecks: 0,
    heldActions: { cancel: 0, restart: 0 },
    urgentActions: { input: 0, cancel: 0, restart: 0 },
    reconnectingDeletions: 0,
    phases: { reconnect: phaseCounts(), restart: phaseCounts(), cancel: phaseCounts(), settle: phaseCounts() },
    outcomes: {
      ok: 0,
      empty: 0,
      error: 0,
      forbidden: 0,
      too_large: 0,
      timeout: 0,
      errorEnvelope: 0,
      errorRejection: 0,
    },
  };

  type PendingCall = {
    id: number;
    input: 'A' | 'B';
    observedActivation: number;
    signal: AbortSignal;
    settled: boolean;
    settle: (kind: OracleSettleKind) => void;
  };

  type RetainedCancel = {
    fn: () => void;
    input: 'A' | 'B';
    activation: number;
    label: string;
  };

  const settlePool: readonly OracleSettleKind[] = [
    'ok',
    'ok',
    'empty',
    'error',
    'error_reject',
    'forbidden',
    'too_large',
    'timeout',
  ];

  for (const outcome of OUTCOMES) {
    if (!settlePool.includes(outcome)) {
      throw new Error(`Oracle missing contract outcome: ${outcome}`);
    }
  }

  onlineManager.setOnline(true);

  try {
    for (let seqIndex = 0; seqIndex < sequences; seqIndex++) {
      const steps: string[] = [];
      const calls: PendingCall[] = [];
      const retainedCancels: RetainedCancel[] = [];
      const transportActivations: number[] = [];
      const { adapter } = harness();

      let filter: 'A' | 'B' = nextInt(2) === 0 ? 'A' : 'B';
      let epoch = 0;
      let enabled = true;
      let online = true;
      onlineManager.setOnline(true);

      let modelActivation = 1;
      let modelCancelled = false;
      let modelSettledActivation: number | null = null;
      let modelHasDemand = true;

      let current!: QueryState<OraclePayload>;
      let client!: QueryClient;
      let expectedProps = { filter, enabled, modelActivation, modelCancelled };
      const commitViolations: string[] = [];
      let phaseEvent: PhaseEvent | null = null;
      let cleanupEvent: (() => void) | undefined;
      let handlerEvent: (() => void) | undefined;
      let removeReader!: () => void;
      let reportPassiveCleanup: (() => void) | undefined;
      let setScheduledInput!: (input: 'A' | 'B') => void;
      let observeLayout: ((query: QueryState<OraclePayload>, input: 'A' | 'B') => void) | undefined;
      let observePassive: (() => void) | undefined;
      let deleting = false;
      const deliverCleanup = () => {
        const fire = cleanupEvent;
        cleanupEvent = undefined;
        fire?.();
      };

      const run = (signal: AbortSignal, callInput: 'A' | 'B') => new Promise<ApiResponse<OraclePayload>>((resolve, reject) => {
        const id = calls.length + 1;
        coverage.totalCalls += 1;
        if (deleting) steps.push(`transport start(call#${id},input=${callInput},aborted=${signal.aborted}) after deletion`);

        const observedActivation = transportActivations.shift();
        if (observedActivation === undefined) {
          commitViolations.push(`call#${id} started without a core-reported activation id`);
          return;
        }
        if (observedActivation !== modelActivation) {
          commitViolations.push(
            `call#${id} started under core activation ${observedActivation}, but model expects activation ${modelActivation}`,
          );
        }
        const duplicate = calls.find(c => c.observedActivation === observedActivation);
        if (duplicate) {
          commitViolations.push(
            `call#${id} reused retired core activation ${observedActivation} (already started by call#${duplicate.id})`,
          );
        }
        if (!online) {
          commitViolations.push(`call#${id} started while offline`);
        }
        if (!enabled || modelCancelled) {
          commitViolations.push(`call#${id} started while inactive (enabled=${enabled}, cancelled=${modelCancelled})`);
        }

        const tag = `call#${id}:${callInput}:act#${observedActivation}`;
        const entry: PendingCall = {
          id,
          input: callInput,
          observedActivation,
          signal,
          settled: false,
          settle: kind => {
            entry.settled = true;
            if (kind === 'error_reject') {
              reject(new Error(tag));
              return;
            }
            if (kind === 'ok') {
              resolve({
                outcome: 'ok',
                data: { callId: id, input: callInput, activation: observedActivation },
                assessments: [],
                trust: null,
                correlationId: tag,
              });
              return;
            }
            resolve({
              outcome: kind,
              data: null,
              assessments: [],
              trust: null,
              correlationId: tag,
              ...(kind === 'error' ? { message: tag } : {}),
            });
          },
        };
        calls.push(entry);
      });

      function Probe({ input: requestedInput, refreshEpoch, isEnabled, event }: {
        input: 'A' | 'B'; refreshEpoch: number; isEnabled: boolean; event: PhaseEvent | null;
      }) {
        const [scheduledInput, setInput] = useState<'A' | 'B'>();
        const input = scheduledInput ?? requestedInput;
        const renderedModel = expectedProps;
        const engine = useQueryEngine();
        const query = useHook<OraclePayload>(signal => run(signal, input), {
          pageInputs: input,
          identity: 'session',
          enabled: isEnabled,
          refreshEpoch,
        });
        useLayoutEffect(() => { setScheduledInput = setInput; }, []);
        useLayoutEffect(() => {
          client = engine.client;
          current = query;

          if (protectedEntries(engine.client).length > 0) {
            commitViolations.push(`protected QueryClient cache was non-empty (${protectedEntries(engine.client).length})`);
          }
          if (query.previousResult !== undefined) {
            commitViolations.push('protected hook exposed previousResult');
          }

          const response = query.response;
          if (response !== null) {
            const identity = parseTaggedIdentity(response);
            if (!identity) {
              commitViolations.push(`shown response (${response.outcome}) lacked tracked call/activation identity`);
            } else {
              if (!isEnabled) {
                commitViolations.push(`shown ${response.outcome} call#${identity.callId} while gate disabled`);
              }
              if (renderedModel.modelCancelled) {
                commitViolations.push(`shown ${response.outcome} call#${identity.callId} while cancelled`);
              }
              if (identity.input !== input) {
                commitViolations.push(
                  `shown ${response.outcome} from input ${identity.input} (call#${identity.callId}) while current input is ${input}`,
                );
              }
              if (identity.activation !== renderedModel.modelActivation) {
                commitViolations.push(
                  `shown stale ${response.outcome} call#${identity.callId} from activation ${identity.activation} while current activation is ${renderedModel.modelActivation}`,
                );
              }
              const recorded = calls[identity.callId - 1];
              if (!recorded || recorded.observedActivation !== renderedModel.modelActivation) {
                commitViolations.push(
                  `shown ${response.outcome} call#${identity.callId} does not match live call for activation ${renderedModel.modelActivation}`,
                );
              }
            }
          }
          observeLayout?.(query, input);
        });
        useOwnPhaseEvent(event);
        useEffect(() => { observePassive?.(); });
        useEffect(() => () => {
          if (deleting) steps.push('reader passive cleanup');
          reportPassiveCleanup?.();
        }, []);
        return withPhases ? (
          <>
            <button type="button" onClick={() => { handlerEvent?.(); }}>Deliver event</button>
            <ChildPhaseEvent event={event} deliverCleanup={deliverCleanup} />
          </>
        ) : null;
      }

      function DeletableReader(props: Parameters<typeof Probe>[0]) {
        const [mounted, setMounted] = useState(true);
        useLayoutEffect(() => { removeReader = () => setMounted(false); }, []);
        return mounted ? <Probe {...props} /> : null;
      }

      const fail = (reason: string): never => {
        throw new Error(
          `Generated oracle failed (seed=0x${seed.toString(16)}, seq=${seqIndex}): ${reason}\nSteps:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`,
        );
      };

      const renderCurrent = () => {
        expectedProps = { filter, enabled, modelActivation, modelCancelled };
        const Reader = withSchedule === 'deletion' ? DeletableReader : Probe;
        return tree(adapter, <Reader input={filter} refreshEpoch={epoch} isEnabled={enabled} event={phaseEvent} />);
      };

      const choosePhase = () => withPhases ? eventPhases[nextInt(eventPhases.length)]! : 'handler';

      const deliverEvent = async (event: OracleEvent, phase: EventPhase, action: () => void) => {
        if (!withPhases) {
          if (event === 'settle') action();
          else act(action);
          await flushStep();
          return;
        }

        let deliveries = 0;
        const fire = () => {
          deliveries += 1;
          coverage.phases[event][phase] += 1;
          action();
        };
        if (phase === 'handler') {
          handlerEvent = fire;
          act(() => { view.getByRole('button', { name: 'Deliver event' }).click(); });
          handlerEvent = undefined;
        } else {
          phaseEvent = { phase, fire };
          if (phase === 'child layout cleanup') cleanupEvent = fire;
          view.rerender(renderCurrent());
        }
        await flushStep();
        if (deliveries !== 1) fail(`${event} delivered ${deliveries} times in ${phase}`);
      };

      const recordRetainedCancel = () => {
        if (!current.cancel) return;
        if (retainedCancels.some(item => item.fn === current.cancel)) return;
        retainedCancels.push({
          fn: current.cancel,
          input: filter,
          activation: modelActivation,
          label: `cancel(in=${filter},act=${modelActivation})`,
        });
      };

      const hasActiveLiveCall = () =>
        enabled && !modelCancelled &&
        calls.some(c => !c.settled && !c.signal.aborted && c.observedActivation === modelActivation);

      const hasStartedCallForCurrent = () =>
        calls.some(c => c.observedActivation === modelActivation);

      const startNewActivation = (trackRestart: boolean) => {
        if (trackRestart) {
          coverage.restarts += 1;
          if (hasActiveLiveCall()) {
            coverage.inFlightRestarts += 1;
          } else {
            coverage.settledRestarts += 1;
          }
        }
        modelActivation += 1;
        modelCancelled = false;
        modelSettledActivation = null;
        modelHasDemand = enabled;
        if (enabled && !online) {
          coverage.offlineWaits += 1;
        }
      };

      const recordOutcomeIfShown = () => {
        const response = current.response;
        if (!response) return;
        const id = parseTaggedIdentity(response);
        if (!id) return;
        coverage.outcomes[response.outcome] += 1;
        if (response.outcome === 'error') {
          if (id.viaRejection) coverage.outcomes.errorRejection += 1;
          else coverage.outcomes.errorEnvelope += 1;
        }
      };

      transportObserver.onStart = event => { transportActivations.push(event.activation); };
      steps.push(`mount(in=${filter},enabled=${enabled})`);
      const view = render(renderCurrent());
      await flushStep();
      recordRetainedCancel();
      const retainedRefetch = current.refetch;

      try {
        if (withSchedule === 'held') {
          const held = nextInt(2) === 0 ? 'cancel' : 'restart';
          const action = held === 'cancel' ? current.cancel! : current.refetch;
          const urgentOrder = nextInt(2) === 0 ? ['cancel', 'restart'] as const : ['restart', 'cancel'] as const;
          let release!: () => void;
          const blocker = new Promise<void>(resolve => { release = resolve; });
          const beforeHeld = calls.at(-1)!;

          const checkUrgentDemand = () => {
            if (commitViolations.length > 0) fail(commitViolations[0]!);
            const pending = calls.at(-1)!;
            const live = calls.filter(call => !call.signal.aborted && !call.settled);
            if (pending.input !== filter || pending.observedActivation !== modelActivation || live.length !== 1 || live[0] !== pending) {
              fail(`expected one live transport for ${filter}/${modelActivation}, got ${live.map(call => `#${call.id}:${call.input}/${call.observedActivation}`).join(', ')}`);
            }
            return pending;
          };
          const urgentInput = async () => {
            filter = filter === 'A' ? 'B' : 'A';
            startNewActivation(false);
            steps.push(`urgent input(${filter},act=${modelActivation})`);
            view.rerender(renderCurrent());
            await flushStep();
            coverage.urgentActions.input += 1;
          };
          let settledBeforeRelease!: PendingCall;
          let startsBeforeRelease!: number;
          try {
            steps.push(`hold ${held}(input=${filter},act=${modelActivation})`);
            await deliverEvent(held, 'handler', () => {
              startTransition(async () => {
                if (held === 'restart') startNewActivation(true);
                else modelCancelled = true;
                expectedProps = { filter, enabled, modelActivation, modelCancelled };
                action();
                await blocker;
              });
            });
            coverage.heldActions[held] += 1;
            if (!beforeHeld.signal.aborted) fail(`held ${held} did not abort call#${beforeHeld.id} at the call`);
            if (held === 'restart') checkUrgentDemand();
            else if (!current.cancelled || calls.some(call => !call.signal.aborted && !call.settled)) {
              fail('held cancel did not leave the reader cancelled with zero live calls');
            }
            await urgentInput();
            checkUrgentDemand();
            for (const urgent of urgentOrder) {
              steps.push(`urgent ${urgent}(input=${filter},act=${modelActivation})`);
              coverage.urgentActions[urgent] += 1;
              if (urgent === 'restart') {
                startNewActivation(true);
                expectedProps = { filter, enabled, modelActivation, modelCancelled };
                await deliverEvent('restart', 'handler', current.refetch);
                checkUrgentDemand();
              } else {
                const pending = checkUrgentDemand();
                modelCancelled = true;
                expectedProps = { filter, enabled, modelActivation, modelCancelled };
                await deliverEvent('cancel', 'handler', current.cancel!);
                if (!pending.signal.aborted || current.cancelled !== true) {
                  fail(`urgent cancel left call#${pending.id} aborted=${pending.signal.aborted}, cancelled=${String(current.cancelled)}`);
                }
              }
            }
            await urgentInput();
            const pending = checkUrgentDemand();
            modelSettledActivation = modelActivation;
            steps.push(`settle live call#${pending.id} before release`);
            await deliverEvent('settle', 'handler', () => pending.settle('ok'));
            if (current.response?.data?.callId !== pending.id) {
              fail(`call#${pending.id} settled before release but status=${current.status}`);
            }
            settledBeforeRelease = pending;
            startsBeforeRelease = calls.length;
            steps.push(`release held ${held}`);
          } finally {
            await act(async () => { release(); });
          }
          if (commitViolations.length > 0) fail(commitViolations[0]!);
          if (calls.length !== startsBeforeRelease || current.response?.data?.callId !== settledBeforeRelease.id) {
            fail(`releasing held ${held} changed the urgent answer or started another call`);
          }
          if (calls.some(call => !call.signal.aborted && !call.settled)) fail('release left transport live after settlement');
          recordRetainedCancel();
        }

        for (let step = 0; step < stepsPerSequence; step++) {
          const callsBefore = calls.length;
          const roll = nextInt(100);
          let stepStartedDemand = false;

          if (roll < 12) {
            filter = filter === 'A' ? 'B' : 'A';
            startNewActivation(false);
            stepStartedDemand = enabled;
            steps.push(`input(${filter},act=${modelActivation},online=${online})`);
            view.rerender(renderCurrent());
            await flushStep();
          } else if (roll < 23) {
            epoch += 1;
            if (enabled) {
              startNewActivation(true);
              stepStartedDemand = true;
            }
            steps.push(`epoch(${epoch},act=${modelActivation},enabled=${enabled},online=${online})`);
            view.rerender(renderCurrent());
            await flushStep();
          } else if (roll < 32) {
            const wasEnabled = enabled;
            enabled = !enabled;
            if (enabled && !wasEnabled) {
              startNewActivation(false);
              stepStartedDemand = true;
            } else {
              modelCancelled = false;
              modelHasDemand = false;
            }
            steps.push(`gate(${enabled ? 'open' : 'close'},act=${modelActivation},online=${online})`);
            view.rerender(renderCurrent());
            await flushStep();
          } else if (roll < 44) {
            const useRetained = nextInt(2) === 0;
            const phase = choosePhase();
            const restart = useRetained ? retainedRefetch : current.refetch;
            const nextActivation = enabled ? modelActivation + 1 : modelActivation;
            steps.push(`${useRetained ? 'refetch(retained)' : 'refetch()'}(act=${nextActivation},enabled=${enabled},online=${online}) @ ${phase}`);
            await deliverEvent('restart', phase, () => {
              if (enabled) {
                startNewActivation(true);
                stepStartedDemand = true;
              }
              expectedProps = { filter, enabled, modelActivation, modelCancelled };
              restart();
            });
          } else if (roll < 52) {
            if (current.cancel) {
              modelCancelled = true;
              coverage.cancels += 1;
              const phase = choosePhase();
              steps.push(`cancelCurrent(in=${filter},act=${modelActivation}) @ ${phase}`);
              expectedProps = { filter, enabled, modelActivation, modelCancelled };
              await deliverEvent('cancel', phase, current.cancel);
            } else {
              steps.push('cancelCurrent(unavailable)');
            }
          } else if (roll < 60 && retainedCancels.length > 0) {
            const stale = retainedCancels.find(c => c.activation !== modelActivation);
            const chosen = nextInt(2) === 0 && stale ? stale : retainedCancels[nextInt(retainedCancels.length)]!;
            coverage.lateCancels += 1;
            const appliesToCurrent =
              enabled && !modelCancelled && chosen.activation === modelActivation && modelSettledActivation !== modelActivation;
            if (appliesToCurrent) {
              modelCancelled = true;
              coverage.cancels += 1;
            }
            const phase = choosePhase();
            steps.push(`cancelLate(${chosen.label},applies=${appliesToCurrent}) @ ${phase}`);
            expectedProps = { filter, enabled, modelActivation, modelCancelled };
            await deliverEvent('cancel', phase, chosen.fn);
          } else if (roll < 68) {
            online = !online;
            const phase = online ? choosePhase() : 'handler';
            // Reconnect can land inside the commit that changes the owner of an offline wait.
            if (phase !== 'handler' && enabled && !modelCancelled && modelHasDemand && !hasStartedCallForCurrent()) {
              filter = filter === 'A' ? 'B' : 'A';
              startNewActivation(false);
              steps.push(`input(${filter},act=${modelActivation}) in reconnect commit`);
            }
            if (online && enabled && !modelCancelled && modelHasDemand && !hasStartedCallForCurrent()) {
              stepStartedDemand = true;
            }
            steps.push(`network(${online ? 'online' : 'offline'}) @ ${phase}`);
            if (online) {
              await deliverEvent('reconnect', phase, () => onlineManager.setOnline(true));
            } else {
              act(() => onlineManager.setOnline(false));
              await flushStep();
            }
          } else {
            const unsettled = calls.filter(c => !c.settled);
            if (unsettled.length > 0) {
              const activeUnsettled = unsettled.find(c => c.observedActivation === modelActivation && !c.signal.aborted);
              const chosen = activeUnsettled && nextInt(2) === 0
                ? activeUnsettled
                : unsettled[nextInt(unsettled.length)]!;
              const kind = settlePool[nextInt(settlePool.length)]!;
              const settlesCurrent =
                enabled && !modelCancelled && chosen.observedActivation === modelActivation && !chosen.signal.aborted;
              const phase = choosePhase();
              steps.push(`settle(${kind},call#${chosen.id},in=${chosen.input},act=${chosen.observedActivation},aborted=${chosen.signal.aborted}) @ ${phase}`);
              if (settlesCurrent) {
                modelSettledActivation = modelActivation;
              }
              await deliverEvent('settle', phase, () => chosen.settle(kind));
              if (settlesCurrent) {
                recordOutcomeIfShown();
              }
            } else {
              steps.push('settle(none)');
            }
          }

          recordRetainedCancel();

          if (commitViolations.length > 0) {
            fail(commitViolations[0]!);
          }

          if (enabled && modelCancelled && !stepStartedDemand) {
            if (calls.length !== callsBefore) {
              fail(`cancelled read started adapter call#${calls.length} without new demand (was ${callsBefore})`);
            }
            if (current.cancelled !== true) {
              fail(`expected cancelled=true while cancelled, got status=${current.status} cancelled=${String(current.cancelled)}`);
            }
          }

          if (enabled && !modelCancelled && current.cancelled === true) {
            fail('unexpected cancelled=true when model expects active/uncancelled');
          }
        }

        if (!online) {
          online = true;
          steps.push('drain:network(online)');
          act(() => onlineManager.setOnline(true));
          await flushStep();
        }

        if (enabled && modelCancelled) {
          coverage.cancelStabilityChecks += 1;
          const countBeforeDrain = calls.length;
          for (const pending of calls.filter(c => !c.settled)) {
            steps.push(`drainCancelled(call#${pending.id})`);
            pending.settle('ok');
            await flushStep();
          }
          if (calls.length !== countBeforeDrain) {
            fail(`cancelled read started call after draining pending calls (${countBeforeDrain} -> ${calls.length})`);
          }
          if (current.cancelled !== true) {
            fail('cancelled state lost after draining pending calls');
          }
        } else if (enabled && !modelCancelled) {
          coverage.livenessChecks += 1;
          for (const pending of calls.filter(c => !c.settled)) {
            const settlesCurrent = pending.observedActivation === modelActivation && !pending.signal.aborted;
            steps.push(`drain(call#${pending.id},act=${pending.observedActivation})`);
            if (settlesCurrent) modelSettledActivation = modelActivation;
            pending.settle('ok');
          }
          await flushStep();
          if (current.status === 'loading') {
            fail(`stuck in loading while enabled, online, and uncancelled (calls=${calls.length}, act=${modelActivation})`);
          }
          if (current.cancelled !== undefined) {
            fail(`unexpected cancelled=${String(current.cancelled)} after drain`);
          }
          const response = current.response;
          if (response === null) {
            fail('response is null after drain while enabled, online, and uncancelled');
            return coverage;
          }
          const identity = parseTaggedIdentity(response);
          if (!identity) {
            fail(`final ${response.outcome} response lacked tracked identity`);
            return coverage;
          }
          if (identity.input !== filter) {
            fail(`shown ${response.outcome} answer for ${identity.input} instead of ${filter}`);
          }
          if (identity.activation !== modelActivation) {
            fail(`shown ${response.outcome} answer from activation ${identity.activation} instead of ${modelActivation}`);
          }
        }

        if (commitViolations.length > 0) {
          fail(commitViolations[0]!);
        }

        if (commitSchedule) {
          const { action, mode } = commitSchedule;
          online = true;
          enabled = true;
          epoch += 1;
          startNewActivation(false);
          phaseEvent = null;
          act(() => onlineManager.setOnline(true));
          view.rerender(renderCurrent());
          await flushStep();
          const prior = calls.at(-1)!;
          const priorCancel = current.cancel!;
          if (!priorCancel || prior.settled || prior.signal.aborted || prior.observedActivation !== modelActivation) {
            fail('commit schedule did not start with a live current invocation');
          }
          const checkLive = (call: PendingCall | undefined) => {
            const live = calls.filter(entry => !entry.signal.aborted && !entry.settled);
            if (live.length !== (call ? 1 : 0) || (call && live[0] !== call)) {
              fail(`expected ${call ? `only call#${call.id}` : 'zero calls'} live, saw ${live.map(entry => entry.id)}`);
            }
          };
          const settleCurrent = async () => {
            const call = calls.at(-1)!;
            if (call === prior || call.observedActivation !== modelActivation || call.input !== filter) {
              fail(`expected a new call for ${filter}/${modelActivation}, got call#${call.id}:${call.input}/${call.observedActivation}`);
            }
            checkLive(call);
            modelSettledActivation = modelActivation;
            await deliverEvent('settle', 'handler', () => call.settle('ok'));
            if (current.response?.data?.callId !== call.id) fail(`current call#${call.id} did not settle`);
            return call;
          };

          if (action === 'closed gate') {
            enabled = false;
            modelHasDemand = false;
            steps.push(`close gate with live call#${prior.id}`);
            view.rerender(renderCurrent());
            await flushStep();
            if (!prior.signal.aborted) fail('closing the gate did not abort its pending call');
            const starts = calls.length;
            const blocker = deferredCommit();
            const refetchAndCancel = () => { retainedRefetch(); priorCancel(); };
            steps.push(`${mode}: refetch and retained cancel while disabled`);
            await act(async () => {
              if (mode === 'transition') startTransition(async () => { refetchAndCancel(); await blocker.promise; });
              else refetchAndCancel();
            });
            try {
              if (calls.length !== starts) fail('closed gate started transport');
              checkLive(undefined);
              enabled = true;
              startNewActivation(false);
              steps.push(`reopen gate(act=${modelActivation})`);
              view.rerender(renderCurrent());
              await flushStep();
              if (calls.length !== starts + 1) fail('reopening the gate did not start exactly one call');
              await settleCurrent();
            } finally {
              steps.push(`release ${mode} gate schedule`);
              await act(async () => { blocker.resolve(); });
            }
            if (calls.length !== starts + 1 || current.response?.data?.callId !== calls.at(-1)?.id) {
              fail('disabled action outlived the closed gate and replaced the reopened result');
            }
          } else {
            const kind = settlePool[nextInt(settlePool.length)]!;
            const passive = deferredCommit();
            let delivered = false;
            observeLayout = (query, input) => {
              const committed = action === 'cancel' ? query.cancelled :
                action === 'input' ? input === filter : query.cancel && query.cancel !== priorCancel;
              if (!committed || delivered) return;
              delivered = true;
              steps.push(`own layout: settle(${kind},call#${prior.id},aborted=${prior.signal.aborted})`);
              coverage.phases.settle['own layout'] += 1;
              prior.settle(kind);
              queueMicrotask(() => { steps.push('completion microtask checkpoint'); });
            };
            observePassive = () => {
              if (!delivered) return;
              steps.push('passive effect of the owning commit');
              observePassive = undefined;
              passive.resolve();
            };
            const refetch = current.refetch;
            if (action === 'cancel') modelCancelled = true;
            else startNewActivation(action === 'restart');
            if (action === 'input') filter = filter === 'A' ? 'B' : 'A';
            expectedProps = { filter, enabled, modelActivation, modelCancelled };
            const commit = () => {
              if (action === 'cancel') priorCancel();
              else if (action === 'restart') refetch();
              else setScheduledInput(filter);
            };
            steps.push(`${mode}: commit ${action}(input=${filter},act=${modelActivation})`);
            await observeScheduledCommit(() => {
              if (mode === 'transition') startTransition(commit);
              else commit();
            }, passive.promise);
            observeLayout = undefined;
            if (commitViolations.length > 0) fail(commitViolations[0]!);
            if (action === 'cancel') {
              if (!current.cancelled || current.response !== null || !prior.signal.aborted) {
                fail('layout completion disturbed the cancelled reader');
              }
              checkLive(undefined);
            } else {
              await settleCurrent();
            }
          }
          if (commitViolations.length > 0) fail(commitViolations[0]!);
        }

        if (withSchedule === 'deletion') {
          online = false;
          act(() => onlineManager.setOnline(false));
          if (!enabled) {
            enabled = true;
            startNewActivation(false);
          } else {
            epoch += 1;
            startNewActivation(true);
          }
          phaseEvent = null;
          steps.push(`commit offline wait(input=${filter},act=${modelActivation})`);
          view.rerender(renderCurrent());
          await flushStep();
          if (hasStartedCallForCurrent() || !current.cancel) fail('reader did not wait offline before deletion');
          const startsBeforeDeletion = calls.length;
          const cleanedUp = new Promise<void>(resolve => { reportPassiveCleanup = resolve; });
          cleanupEvent = () => {
            deleting = true;
            steps.push('child layout cleanup: reconnect');
            online = true;
            onlineManager.setOnline(true);
            queueMicrotask(() => { steps.push('reconnect microtask checkpoint'); });
          };
          steps.push('transition: delete reader');
          await deleteBeforePassiveCleanup(removeReader, cleanedUp);
          if (!deleting || !onlineManager.isOnline()) fail('deletion did not deliver reconnect');
          if (steps.indexOf('reader passive cleanup') <= steps.indexOf('child layout cleanup: reconnect')) {
            fail('reconnect did not precede reader passive cleanup');
          }
          if (calls.length !== startsBeforeDeletion) fail('reconnect started transport for the deleted reader');
          coverage.reconnectingDeletions += 1;
        }

        view.unmount();
        await flushStep();
        if (protectedEntries(client).length > 0) {
          fail(`unmount left ${protectedEntries(client).length} protected cache entries`);
        }
      } finally {
        transportObserver.onStart = null;
        view.unmount();
      }
    }
  } finally {
    transportObserver.onStart = null;
    onlineManager.setOnline(true);
  }

  return coverage;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  onlineManager.setOnline(true);
  transportObserver.onStart = null;
  transportObserver.transformStart = null;
});

afterEach(() => {
  transportObserver.onStart = null;
  transportObserver.transformStart = null;
  onlineManager.setOnline(true);
  cleanup();
});

describe('useProtectedPlatformQuery — lifecycle and activation semantics (H1–H21)', () => {
  it('H1: refetch while running then cancel aborts A1 and A2, stays cancelled with no third call, later refetch settles A3', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      const commits: ProtectedSnapshot<{ n: number; input: string }>[] = [];
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ epoch = 0 }: { epoch?: number }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
          refreshEpoch: epoch,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([{ input: 'A', aborted: false }]);
      expect(protectedEntries(client)).toEqual([]);

      // Refetch while running -> A1 aborted, A2 starts.
      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      expectAllLoading(commits);
      expect(protectedEntries(client)).toEqual([]);

      // Cancel -> A2 aborted, done + cancelled, no third call.
      commits.length = 0;
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: true },
      ]);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);
      expect(current.cancel).toBeUndefined();
      expect(protectedEntries(client)).toEqual([]);

      // Late responses from A1 and A2 do not clear cancelled or start a third call.
      calls[0]!.resolve();
      calls[1]!.resolve();
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(protectedEntries(client)).toEqual([]);

      // Later refetch -> A3 settles fresh.
      commits.length = 0;
      vi.setSystemTime(2_000);
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(3);
      expect(calls[2]!.signal.aborted).toBe(false);
      expectAllLoading(commits);
      calls[2]!.resolve();
      await flush();
      expectTransitionTo(commits, {
        status: 'done',
        outcome: 'ok',
        data: { n: 3, input: 'A' },
        completedAt: 2_000,
        previousResult: undefined,
        cancelled: undefined,
      });
      expect(protectedEntries(client)).toEqual([]);

      // Epoch bump while running then cancel -> aborts both, later epoch settles.
      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(4);
      view.rerender(tree(adapter, <Probe epoch={1} />));
      await flush();
      expect(calls).toHaveLength(5);
      expect(calls[3]!.signal.aborted).toBe(true);
      expect(calls[4]!.signal.aborted).toBe(false);
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls[4]!.signal.aborted).toBe(true);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);

      commits.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(tree(adapter, <Probe epoch={2} />));
      await flush();
      expect(calls).toHaveLength(6);
      calls[5]!.resolve();
      await flush();
      expectTransitionTo(commits, {
        status: 'done',
        outcome: 'ok',
        data: { n: 6, input: 'A' },
        completedAt: 3_000,
        previousResult: undefined,
        cancelled: undefined,
      });

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('H2: retained cancel from A delivered after switch to B and B refetch leaves B2 live and settles B', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      const commits: ProtectedSnapshot<{ n: number; input: string }>[] = [];
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, filter), {
          pageInputs: filter,
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancelA = current.cancel!;

      // Switch to B.
      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'B', aborted: false },
      ]);

      // Refetch while B1 is running -> B1 aborted, B2 live.
      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'B', aborted: true },
        { input: 'B', aborted: false },
      ]);

      // Deliver retained cancel from A -> ignored, B2 signal stays live.
      act(() => { cancelA(); });
      await flush();
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'B', aborted: true },
        { input: 'B', aborted: false },
      ]);
      expect(current.cancelled).toBeUndefined();
      expectAllLoading(commits);
      expect(protectedEntries(client)).toEqual([]);

      // Late A/B1 resolves ignored; B2 settles cleanly.
      calls[0]!.resolve();
      calls[1]!.resolve();
      await flush();
      expectAllLoading(commits);

      vi.setSystemTime(2_000);
      calls[2]!.resolve();
      await flush();
      expectTransitionTo(commits, {
        status: 'done',
        outcome: 'ok',
        data: { n: 3, input: 'B' },
        completedAt: 2_000,
        previousResult: undefined,
        cancelled: undefined,
      });

      // Companion variant: late cancel from earlier input does not disturb cancelled state either.
      act(() => { current.refetch(); });
      await flush();
      act(() => { current.cancel?.(); });
      await flush();
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      act(() => { cancelA(); });
      await flush();
      expect(calls).toHaveLength(4);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(protectedEntries(client)).toEqual([]);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('H3: retained cancel from an earlier activation of the same input after refetch leaves state and call count unchanged', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe() {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancel1 = current.cancel!;

      // Variant 1: refetch while running, deliver cancel1 -> A2 stays live, count stays 2.
      act(() => { current.refetch(); });
      await flush();
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      act(() => { cancel1(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal.aborted).toBe(false);
      expect(snapshotOf(current)).toEqual(loadingSnapshot);
      vi.setSystemTime(2_000);
      calls[1]!.resolve();
      await flush();
      expect(snapshotOf(current)).toEqual({
        status: 'done',
        outcome: 'ok',
        data: { n: 2, input: 'A' },
        completedAt: 2_000,
        previousResult: undefined,
        cancelled: undefined,
      });

      // Variant 2: refetch after settle, cancel current, deliver cancel1 -> still cancelled, count stays 3.
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(3);
      act(() => { current.cancel?.(); });
      await flush();
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      act(() => { cancel1(); });
      await flush();
      expect(calls).toHaveLength(3);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(protectedEntries(client)).toEqual([]);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('H4: StrictMode mount with an adapter ignoring signal makes exactly 2 calls (first aborted) and drops first response', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      const commits: ProtectedSnapshot<{ n: number; input: string }>[] = [];
      let client!: QueryClient;
      let effectRuns = 0;

      function Probe() {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          commits.push(snapshotOf(query));
        });
        useEffect(() => { effectRuns += 1; }, []);
        return null;
      }

      const view = render(<StrictMode>{tree(adapter, <Probe />)}</StrictMode>);
      await flush();
      expect(effectRuns).toBe(2);
      expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      expectAllLoading(commits);
      expect(protectedEntries(client)).toEqual([]);

      // Adapter ignores signal and resolves the aborted first call anyway: must NEVER commit.
      const commitCountBeforeLate = commits.length;
      calls[0]!.resolve({ n: 999, input: 'STALE_FIRST' });
      await flush();
      expect(commits).toHaveLength(commitCountBeforeLate);
      expectAllLoading(commits);

      // Second (live) call resolves once.
      vi.setSystemTime(2_000);
      calls[1]!.resolve({ n: 2, input: 'A' });
      await flush();
      expect(commits.at(-1)).toEqual({
        status: 'done',
        outcome: 'ok',
        data: { n: 2, input: 'A' },
        completedAt: 2_000,
        previousResult: undefined,
        cancelled: undefined,
      });
      expect(commits.filter(c => c.status === 'done')).toHaveLength(1);
      expect(commits.some(c => c.data?.input === 'STALE_FIRST')).toBe(false);
      expect(protectedEntries(client)).toEqual([]);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('H5: StrictMode offline mount starts exactly 1 call on reconnect (one live listener)', async () => {
    onlineManager.setOnline(false);
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;
    let effectRuns = 0;

    function Probe() {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
      });
      useEffect(() => { effectRuns += 1; }, []);
      return null;
    }

    const view = render(<StrictMode>{tree(adapter, <Probe />)}</StrictMode>);
    await flush();
    expect(effectRuns).toBe(2);
    expect(calls).toHaveLength(0);
    expect(snapshotOf(current)).toEqual(loadingSnapshot);
    expect(current.cancel).toBeTypeOf('function');

    act(() => onlineManager.setOnline(true));
    await flush();
    expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
      { input: 'A', aborted: false },
    ]);
    calls[0]!.resolve();
    await flush();
    expect(current.status).toBe('done');
    expect(current.response?.data).toEqual({ n: 1, input: 'A' });
    expect(protectedEntries(client)).toEqual([]);

    view.unmount();
    await flush();
    expect(protectedEntries(client)).toEqual([]);
  });

  it('H6: layout-effect trail of full public state never exposes prior response/completedAt and keeps previousResult undefined', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      const trail: FullTrailSnapshot<{ n: number; input: string }>[] = [];
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ filter, epoch = 0, enabled = true }: { filter: string; epoch?: number; enabled?: boolean }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, filter), {
          pageInputs: filter,
          identity: 'session',
          refreshEpoch: epoch,
          enabled,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          trail.push(fullSnapshotOf(query));
        });
        return null;
      }

      const assertNoPriorLeak = (
        snapshots: readonly FullTrailSnapshot<{ n: number; input: string }>[],
        expectedHasCancelWhileLoading: boolean,
      ) => {
        expect(snapshots.length).toBeGreaterThan(0);
        for (const s of snapshots) {
          expect(s.previousResult).toBeUndefined();
          expect(s.missingCount).toBe(0);
          expect(s.status).toBe('loading');
          expect(s.outcome).toBeNull();
          expect(s.data).toBeNull();
          expect(s.completedAt).toBeNull();
          expect(s.cancelled).toBeUndefined();
          expect(s.hasCancel).toBe(expectedHasCancelWhileLoading);
        }
      };

      // 1. Mount A -> settle A#1 at t=1000
      vi.setSystemTime(1_000);
      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      assertNoPriorLeak(trail, true);
      expect(protectedEntries(client)).toEqual([]);

      trail.length = 0;
      calls[0]!.resolve();
      await flush();
      expect(trail).toEqual([{
        status: 'done', outcome: 'ok', data: { n: 1, input: 'A' }, completedAt: 1_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      }]);

      // Unrelated re-render keeps the settled answer without refetching.
      trail.length = 0;
      view.rerender(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      expect(trail).toEqual([{
        status: 'done', outcome: 'ok', data: { n: 1, input: 'A' }, completedAt: 1_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      }]);

      // 2. Input change A -> B
      trail.length = 0;
      vi.setSystemTime(2_000);
      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      assertNoPriorLeak(trail, true);
      calls[1]!.resolve();
      await flush();
      expect(trail.at(-1)).toEqual({
        status: 'done', outcome: 'ok', data: { n: 2, input: 'B' }, completedAt: 2_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      });

      // 3. Return to earlier input B -> A
      trail.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(tree(adapter, <Probe filter="A" />));
      await flush();
      assertNoPriorLeak(trail, true);
      calls[2]!.resolve();
      await flush();
      expect(trail.at(-1)).toEqual({
        status: 'done', outcome: 'ok', data: { n: 3, input: 'A' }, completedAt: 3_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      });

      // 4. Refetch
      trail.length = 0;
      vi.setSystemTime(4_000);
      act(() => { current.refetch(); });
      await flush();
      assertNoPriorLeak(trail, true);
      calls[3]!.resolve();
      await flush();
      expect(trail.at(-1)).toEqual({
        status: 'done', outcome: 'ok', data: { n: 4, input: 'A' }, completedAt: 4_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      });

      // 5. Epoch bump
      trail.length = 0;
      vi.setSystemTime(5_000);
      view.rerender(tree(adapter, <Probe filter="A" epoch={1} />));
      await flush();
      assertNoPriorLeak(trail, true);
      calls[4]!.resolve();
      await flush();
      expect(trail.at(-1)).toEqual({
        status: 'done', outcome: 'ok', data: { n: 5, input: 'A' }, completedAt: 5_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      });

      // 6. Gate close (enabled=false) -> hides immediately, hasCancel=false
      trail.length = 0;
      view.rerender(tree(adapter, <Probe filter="A" epoch={1} enabled={false} />));
      await flush();
      assertNoPriorLeak(trail, false);

      // 7. Gate reopen (enabled=true) -> loading with hasCancel=true, settles A#6
      trail.length = 0;
      vi.setSystemTime(6_000);
      view.rerender(tree(adapter, <Probe filter="A" epoch={1} enabled />));
      await flush();
      assertNoPriorLeak(trail, true);
      calls[5]!.resolve();
      await flush();
      expect(trail.at(-1)).toEqual({
        status: 'done', outcome: 'ok', data: { n: 6, input: 'A' }, completedAt: 6_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      });

      // 8. ok -> error: previousResult stays undefined, completedAt updates to error timestamp
      trail.length = 0;
      vi.setSystemTime(7_000);
      act(() => { current.refetch(); });
      await flush();
      assertNoPriorLeak(trail, true);
      calls[6]!.reject(new Error('boom'));
      await flush();
      expect(trail.at(-1)).toEqual({
        status: 'done', outcome: 'error', data: null, completedAt: 7_000,
        previousResult: undefined, cancelled: undefined, hasCancel: false, missingCount: 0,
      });
      expect(protectedEntries(client)).toEqual([]);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe.each(['own', 'child'] as const)('H7–H10 layout-effect callbacks (%s layout effect)', placement => {
    it('H7: input commit + retained refetch (and retained cancel) sends no retired call after commit and settles one live current call', async () => {
      // Variant 1: input commit + retained refetch
      const h = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view = render(tree(h.adapter, <h.Probe filter="A" trigger={0} />));
      await flush();
      expect(h.calls).toHaveLength(1);
      const retainedRefetch = h.current.refetch;

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="B" trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'B', aborted: true },
        { input: 'B', aborted: false },
      ]);

      h.calls[0]!.resolve();
      h.calls[1]!.resolve();
      await flush();
      expect(snapshotOf(h.current)).toEqual(loadingSnapshot);

      h.calls[2]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 3, input: 'B' });
      expect(protectedEntries(h.client)).toEqual([]);
      view.unmount();

      // Variant 2: input commit + retained cancel
      const h2 = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view2 = render(tree(h2.adapter, <h2.Probe filter="A" trigger={0} />));
      await flush();
      const cancelA = h2.current.cancel!;

      h2.scheduleOnNextCommit(cancelA);
      view2.rerender(tree(h2.adapter, <h2.Probe filter="B" trigger={1} />));
      await flush();

      expect(h2.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'B', aborted: false },
      ]);
      expect(h2.current.cancelled).toBeUndefined();
      h2.calls[1]!.resolve();
      await flush();
      expect(h2.current.status).toBe('done');
      expect(h2.current.response?.data).toEqual({ n: 2, input: 'B' });
      expect(protectedEntries(h2.client)).toEqual([]);
      view2.unmount();
    });

    it('H8: gate-close commit + retained refetch sends no call and stays loading; gate-close + retained cancel aborts without starting', async () => {
      // Variant 1: gate close + retained refetch
      const h = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view = render(tree(h.adapter, <h.Probe filter="A" enabled trigger={0} />));
      await flush();
      h.calls[0]!.resolve();
      await flush();
      const retainedRefetch = h.current.refetch;

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled={false} trigger={1} />));
      await flush();
      expect(h.calls).toHaveLength(1);
      expect(snapshotOf(h.current)).toEqual(loadingSnapshot);
      expect(protectedEntries(h.client)).toEqual([]);
      view.unmount();

      // Variant 2: gate close + retained cancel
      const h2 = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view2 = render(tree(h2.adapter, <h2.Probe filter="A" enabled trigger={0} />));
      await flush();
      const cancelA = h2.current.cancel!;

      h2.scheduleOnNextCommit(cancelA);
      view2.rerender(tree(h2.adapter, <h2.Probe filter="A" enabled={false} trigger={1} />));
      await flush();
      expect(h2.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
      ]);
      expect(snapshotOf(h2.current)).toEqual(loadingSnapshot);

      // Reopen still starts cleanly.
      view2.rerender(tree(h2.adapter, <h2.Probe filter="A" enabled trigger={2} />));
      await flush();
      expect(h2.calls).toHaveLength(2);
      h2.calls[1]!.resolve();
      await flush();
      expect(h2.current.response?.data).toEqual({ n: 2, input: 'A' });
      expect(protectedEntries(h2.client)).toEqual([]);
      view2.unmount();
    });

    it('H9: gate-reopen commit + retained refetch/cancel makes current-input calls only, ignores pre-close cancel, and settles', async () => {
      // Variant 1: gate reopen + retained refetch
      const h = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view = render(tree(h.adapter, <h.Probe filter="A" enabled trigger={0} />));
      await flush();
      const retainedRefetch = h.current.refetch;
      h.calls[0]!.resolve();
      await flush();

      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled={false} trigger={1} />));
      await flush();

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled trigger={2} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      h.calls[2]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 3, input: 'A' });
      expect(protectedEntries(h.client)).toEqual([]);
      view.unmount();

      // Variant 2: gate reopen + pre-close retained cancel
      const h2 = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view2 = render(tree(h2.adapter, <h2.Probe filter="A" enabled trigger={0} />));
      await flush();
      const cancelBeforeClose = h2.current.cancel!;

      view2.rerender(tree(h2.adapter, <h2.Probe filter="A" enabled={false} trigger={1} />));
      await flush();

      h2.scheduleOnNextCommit(cancelBeforeClose);
      view2.rerender(tree(h2.adapter, <h2.Probe filter="A" enabled trigger={2} />));
      await flush();

      expect(h2.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      expect(h2.current.cancelled).toBeUndefined();
      h2.calls[1]!.resolve();
      await flush();
      expect(h2.current.status).toBe('done');
      expect(h2.current.response?.data).toEqual({ n: 2, input: 'A' });
      expect(protectedEntries(h2.client)).toEqual([]);
      view2.unmount();
    });

    it('H10a: separate committed epoch and layout refetch produce A1(ab), A2(ab), A3 and settle A3; pre-epoch cancel is void', async () => {
      const h = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view = render(tree(h.adapter, <h.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const retainedRefetch = h.current.refetch;

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" epoch={1} trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);

      h.calls[0]!.resolve();
      h.calls[1]!.resolve();
      await flush();
      expect(snapshotOf(h.current)).toEqual(loadingSnapshot);

      h.calls[2]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 3, input: 'A' });
      expect(protectedEntries(h.client)).toEqual([]);
      view.unmount();

      // Earlier cancel probe: epoch commit on running read + retained pre-epoch cancel -> void, A2 settles.
      const hCancel = createLayoutHarness(useProtectedPlatformQuery, placement);
      const viewCancel = render(tree(hCancel.adapter, <hCancel.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const cancelBeforeEpoch = hCancel.current.cancel!;

      hCancel.scheduleOnNextCommit(cancelBeforeEpoch);
      viewCancel.rerender(tree(hCancel.adapter, <hCancel.Probe filter="A" epoch={1} trigger={1} />));
      await flush();
      expect(hCancel.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      expect(hCancel.current.cancelled).toBeUndefined();
      hCancel.calls[1]!.resolve();
      await flush();
      expect(hCancel.current.status).toBe('done');
      expect(hCancel.current.response?.data).toEqual({ n: 2, input: 'A' });
      expect(protectedEntries(hCancel.client)).toEqual([]);
      viewCancel.unmount();
    });

    it('H10b: epoch commit on settled read + retained refetch settles A3; settled epoch + retained cancel is a no-op', async () => {
      const h = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view = render(tree(h.adapter, <h.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const retainedRefetch = h.current.refetch;
      h.calls[0]!.resolve();
      await flush();

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" epoch={1} trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      h.calls[2]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 3, input: 'A' });
      expect(protectedEntries(h.client)).toEqual([]);
      view.unmount();

      // Epoch commit on settled read + retained cancel from A1 is a no-op and A2 settles.
      const h2 = createLayoutHarness(useProtectedPlatformQuery, placement);
      const view2 = render(tree(h2.adapter, <h2.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const cancel0 = h2.current.cancel!;
      h2.calls[0]!.resolve();
      await flush();

      h2.scheduleOnNextCommit(cancel0);
      view2.rerender(tree(h2.adapter, <h2.Probe filter="A" epoch={1} trigger={1} />));
      await flush();
      expect(h2.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
        { input: 'A', aborted: false },
      ]);
      expect(h2.current.cancelled).toBeUndefined();
      h2.calls[1]!.resolve();
      await flush();
      expect(h2.current.status).toBe('done');
      expect(h2.current.response?.data).toEqual({ n: 2, input: 'A' });
      expect(protectedEntries(h2.client)).toEqual([]);
      view2.unmount();
    });

    it('H10c: mount commit + layout cancel ends cancelled with one aborted call', async () => {
      const h = createLayoutHarness(useProtectedPlatformQuery, placement);
      h.cancelOnMount();
      const view = render(tree(h.adapter, <h.Probe filter="A" trigger={0} />));
      await flush();

      try {
        expect(snapshotOf(h.current)).toEqual(cancelledSnapshot);
        expect(protectedEntries(h.client)).toEqual([]);
        expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
          { input: 'A', aborted: true },
        ]);
      } finally {
        view.unmount();
      }
    });
  });

  it('H10a same-commit comparison: epoch bump and refetch in the same commit produce A1(ab), A2 and settle A2', async () => {
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;
    let bumpAndRefetch!: () => void;

    function SameCommitProbe() {
      const engine = useQueryEngine();
      const [epoch, setEpoch] = useState(0);
      const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
        refreshEpoch: epoch,
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
        bumpAndRefetch = () => {
          setEpoch(e => e + 1);
          query.refetch();
        };
      });
      return null;
    }

    const view = render(tree(adapter, <SameCommitProbe />));
    await flush();
    expect(calls).toHaveLength(1);

    act(() => { bumpAndRefetch(); });
    await flush();
    expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
      { input: 'A', aborted: true },
      { input: 'A', aborted: false },
    ]);

    calls[0]!.resolve();
    await flush();
    expect(snapshotOf(current)).toEqual(loadingSnapshot);

    calls[1]!.resolve();
    await flush();
    expect(current.status).toBe('done');
    expect(current.response?.data).toEqual({ n: 2, input: 'A' });
    expect(protectedEntries(client)).toEqual([]);
    view.unmount();
  });

  it('H11: abort-and-restart rule (refetch while running -> A1(ab) A2; k=3 separate -> 4 calls/3 aborted; 3 in one commit -> 1 call)', async () => {
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    const commits: ProtectedSnapshot<{ n: number; input: string }>[] = [];
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;

    function Probe({ epoch = 0 }: { epoch?: number }) {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
        refreshEpoch: epoch,
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
        commits.push(snapshotOf(query));
      });
      return null;
    }

    // 1. Refetch while running -> A1(ab) A2, only A2 shown.
    const view = render(tree(adapter, <Probe />));
    await flush();
    expect(calls).toHaveLength(1);
    act(() => { current.refetch(); });
    await flush();
    expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
      { input: 'A', aborted: true },
      { input: 'A', aborted: false },
    ]);
    commits.length = 0;
    calls[0]!.resolve();
    await flush();
    expect(commits).toEqual([]);
    calls[1]!.resolve();
    await flush();
    expect(current.response?.data).toEqual({ n: 2, input: 'A' });
    view.unmount();

    // 2. k=3 demands in separate commits during flight -> 4 calls, 3 aborted, one settled answer.
    const d2 = taggedDeferredAdapter();
    function Probe2({ epoch = 0 }: { epoch?: number }) {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => d2.run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
        refreshEpoch: epoch,
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
      });
      return null;
    }
    const view2 = render(tree(adapter, <Probe2 epoch={0} />));
    await flush();
    for (const nextEpoch of [1, 2, 3]) {
      view2.rerender(tree(adapter, <Probe2 epoch={nextEpoch} />));
      await flush();
    }
    expect(d2.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
      { input: 'A', aborted: true },
      { input: 'A', aborted: true },
      { input: 'A', aborted: true },
      { input: 'A', aborted: false },
    ]);
    for (const c of d2.calls.slice(0, 3)) c.resolve();
    await flush();
    expect(snapshotOf(current)).toEqual(loadingSnapshot);
    d2.calls[3]!.resolve();
    await flush();
    expect(current.status).toBe('done');
    expect(current.response?.data).toEqual({ n: 4, input: 'A' });
    view2.unmount();

    // 3. 3 demands in one commit -> 1 call (both from settled and while running).
    const d3 = taggedDeferredAdapter();
    function Probe3() {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => d3.run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
      });
      return null;
    }
    const view3 = render(tree(adapter, <Probe3 />));
    await flush();
    d3.calls[0]!.resolve();
    await flush();
    expect(d3.calls).toHaveLength(1);

    act(() => {
      current.refetch();
      current.refetch();
      current.refetch();
    });
    await flush();
    expect(d3.calls).toHaveLength(2);
    expect(d3.calls[1]!.signal.aborted).toBe(false);

    act(() => {
      current.refetch();
      current.refetch();
      current.refetch();
    });
    await flush();
    expect(d3.calls).toHaveLength(3);
    expect(d3.calls[1]!.signal.aborted).toBe(true);
    expect(d3.calls[2]!.signal.aborted).toBe(false);
    d3.calls[2]!.resolve();
    await flush();
    expect(current.response?.data).toEqual({ n: 3, input: 'A' });
    expect(protectedEntries(client)).toEqual([]);
    view3.unmount();
  });

  it('H12: offline mount A inside visible Suspense, suspend sibling, reconnect during fallback waits, reveal starts exactly one call A', async () => {
    onlineManager.setOnline(false);
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;
    let suspendSibling!: (promise: Promise<void> | null) => void;

    function Probe() {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
      });
      return <div data-testid="probe">{query.status}:{query.response?.data?.input ?? 'none'}</div>;
    }

    function Sibling() {
      const [pendingPromise, setPendingPromise] = useState<Promise<void> | null>(null);
      suspendSibling = setPendingPromise;
      if (pendingPromise) throw pendingPromise;
      return <div data-testid="sibling">ready</div>;
    }

    const view = render(
      tree(
        adapter,
        <Suspense fallback={<div data-testid="fallback">suspending</div>}>
          <Probe />
          <Sibling />
        </Suspense>,
      ),
    );
    await flush();
    expect(view.getByTestId('sibling')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    let releaseSibling!: () => void;
    const blocker = new Promise<void>(resolve => { releaseSibling = resolve; });
    act(() => { suspendSibling(blocker); });
    await flush();
    expect(view.getByTestId('fallback')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    act(() => onlineManager.setOnline(true));
    await flush();
    expect(view.getByTestId('fallback')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    act(() => {
      suspendSibling(null);
      releaseSibling();
    });
    await flush();
    expect(calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
      { input: 'A', aborted: false },
    ]);

    calls[0]!.resolve();
    await flush();
    expect(calls).toHaveLength(1);
    expect(current.status).toBe('done');
    expect(current.response?.data).toEqual({ n: 1, input: 'A' });
    expect(view.getByTestId('probe')).toHaveTextContent('done:A');
    expect(protectedEntries(client)).toEqual([]);

    view.unmount();
    await flush();
    expect(protectedEntries(client)).toEqual([]);
  });

  it('H13: Activity hide/reveal with run v1->v2 (no re-read on accepted activation; input change calls [v1, v2]; mid-flight run change keeps v1)', async () => {
    const { adapter } = harness();

    // Variant 1: settle with v1 -> hide -> set v2 with same identity -> reveal => no extra call, stays v1.
    {
      const seenVersions: string[] = [];
      const resolvers: Array<() => void> = [];
      let current!: QueryState<string>;
      let client!: QueryClient;

      function Probe({ version }: { version: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery<string>(
          () => new Promise<ApiResponse<string>>(resolve => {
            seenVersions.push(version);
            resolvers.push(() => resolve({ outcome: 'ok', data: version, assessments: [], trust: null, correlationId: version }));
          }),
          { pageInputs: 'A', identity: 'session' },
        );
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', version: string) =>
        tree(adapter, <Activity mode={mode}><Probe version={version} /></Activity>);

      const view = render(ui('visible', 'v1'));
      await flush();
      expect(seenVersions).toEqual(['v1']);
      resolvers[0]!();
      await flush();
      expect(current.response?.data).toBe('v1');

      view.rerender(ui('hidden', 'v1'));
      await flush();
      view.rerender(ui('hidden', 'v2'));
      await flush();
      view.rerender(ui('visible', 'v2'));
      await flush();

      expect(seenVersions).toEqual(['v1']);
      expect(current.status).toBe('done');
      expect(current.response?.data).toBe('v1');
      expect(protectedEntries(client)).toEqual([]);
      view.unmount();
    }

    // Variant 2: input change while hidden with run v1->v2 => calls [v1, v2], answer v2.
    {
      const seenVersions: string[] = [];
      const resolvers: Array<() => void> = [];
      let current!: QueryState<string>;
      let client!: QueryClient;

      function Probe({ filter, version }: { filter: string; version: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery<string>(
          () => new Promise<ApiResponse<string>>(resolve => {
            seenVersions.push(version);
            resolvers.push(() => resolve({ outcome: 'ok', data: version, assessments: [], trust: null, correlationId: version }));
          }),
          { pageInputs: filter, identity: 'session' },
        );
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', filter: string, version: string) =>
        tree(adapter, <Activity mode={mode}><Probe filter={filter} version={version} /></Activity>);

      const view = render(ui('visible', 'A', 'v1'));
      await flush();
      resolvers[0]!();
      await flush();
      expect(current.response?.data).toBe('v1');

      view.rerender(ui('hidden', 'A', 'v1'));
      await flush();
      view.rerender(ui('hidden', 'B', 'v2'));
      await flush();
      expect(seenVersions).toEqual(['v1']);

      view.rerender(ui('visible', 'B', 'v2'));
      await flush();
      expect(seenVersions).toEqual(['v1', 'v2']);
      resolvers[1]!();
      await flush();
      expect(current.response?.data).toBe('v2');
      expect(protectedEntries(client)).toEqual([]);
      view.unmount();
    }

    // Variant 3: changing run during a flight => no new call, answer from v1.
    {
      const seenVersions: string[] = [];
      const resolvers: Array<() => void> = [];
      let current!: QueryState<string>;
      let client!: QueryClient;

      function Probe({ version }: { version: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery<string>(
          () => new Promise<ApiResponse<string>>(resolve => {
            seenVersions.push(version);
            resolvers.push(() => resolve({ outcome: 'ok', data: version, assessments: [], trust: null, correlationId: version }));
          }),
          { pageInputs: 'A', identity: 'session' },
        );
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const view = render(tree(adapter, <Probe version="v1" />));
      await flush();
      expect(seenVersions).toEqual(['v1']);

      view.rerender(tree(adapter, <Probe version="v2" />));
      await flush();
      expect(seenVersions).toEqual(['v1']);

      resolvers[0]!();
      await flush();
      expect(current.response?.data).toBe('v1');
      expect(protectedEntries(client)).toEqual([]);
      view.unmount();
    }
  });

  it('H14: Activity reveal after input/epoch change while hidden sends #1:A #2:B with no retired call; gate closed sends no call', async () => {
    const { adapter } = harness();

    // Variant 1 & 2: input change while hidden AND on reveal render.
    for (const changeWhileHidden of [true, false]) {
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, filter), {
          pageInputs: filter,
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', filter: string) =>
        tree(adapter, <Activity mode={mode}><Probe filter={filter} /></Activity>);

      const view = render(ui('visible', 'A'));
      await flush();
      calls[0]!.resolve();
      await flush();
      expect(current.response?.data).toEqual({ n: 1, input: 'A' });

      view.rerender(ui('hidden', 'A'));
      await flush();
      if (changeWhileHidden) {
        view.rerender(ui('hidden', 'B'));
        await flush();
      }
      expect(calls.map(c => c.input)).toEqual(['A']);

      view.rerender(ui('visible', 'B'));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A', 'B']);
      expect(calls[1]!.signal.aborted).toBe(false);
      expect(snapshotOf(current)).toEqual(loadingSnapshot);

      calls[1]!.resolve();
      await flush();
      expect(current.response?.data).toEqual({ n: 2, input: 'B' });
      expect(protectedEntries(client)).toEqual([]);
      view.unmount();
    }

    // Variant 3: epoch bump while hidden.
    {
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ epoch }: { epoch: number }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, `A@${epoch}`), {
          pageInputs: 'A',
          identity: 'session',
          refreshEpoch: epoch,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', epoch: number) =>
        tree(adapter, <Activity mode={mode}><Probe epoch={epoch} /></Activity>);

      const view = render(ui('visible', 0));
      await flush();
      calls[0]!.resolve();
      await flush();
      expect(current.response?.data).toEqual({ n: 1, input: 'A@0' });

      view.rerender(ui('hidden', 0));
      await flush();
      view.rerender(ui('hidden', 1));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A@0']);

      view.rerender(ui('visible', 1));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A@0', 'A@1']);
      calls[1]!.resolve();
      await flush();
      expect(current.response?.data).toEqual({ n: 2, input: 'A@1' });
      expect(protectedEntries(client)).toEqual([]);
      view.unmount();
    }

    // Variant 4: gate closed while hidden -> no new call on reveal.
    {
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ enabled }: { enabled: boolean }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
          enabled,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', enabled: boolean) =>
        tree(adapter, <Activity mode={mode}><Probe enabled={enabled} /></Activity>);

      const view = render(ui('visible', true));
      await flush();
      calls[0]!.resolve();
      await flush();

      view.rerender(ui('hidden', true));
      await flush();
      view.rerender(ui('hidden', false));
      await flush();
      view.rerender(ui('visible', false));
      await flush();

      expect(calls).toHaveLength(1);
      expect(snapshotOf(current)).toEqual(loadingSnapshot);
      expect(protectedEntries(client)).toEqual([]);
      view.unmount();
    }
  });

  it('H15: held refetch starts at the committed epoch and an urgent epoch aborts it without showing its answer', async () => {
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    const observedCommits: Array<{ epoch: number; status: string; data: { n: number; input: string } | null }> = [];
    let current!: QueryState<{ n: number; input: string }>;
    let triggerTransitionRefetch!: () => void;
    let bumpUrgentEpoch!: () => void;
    let releaseTransition!: () => void;

    function Probe() {
      const [epoch, setEpoch] = useState(0);
      const [, startTransition] = useTransition();
      const query = useProtectedPlatformQuery(signal => run(signal, `A@${epoch}`), {
        pageInputs: 'A',
        identity: 'session',
        refreshEpoch: epoch,
      });

      useLayoutEffect(() => {
        current = query;
        observedCommits.push({ epoch, status: query.status, data: query.response?.data ?? null });
        triggerTransitionRefetch = () => {
          startTransition(async () => {
            query.refetch();
            await new Promise<void>(resolve => { releaseTransition = resolve; });
          });
        };
        bumpUrgentEpoch = () => setEpoch(prev => prev + 1);
      });
      return null;
    }

    const view = render(tree(adapter, <Probe />));
    await flush();
    expect(calls.map(c => c.input)).toEqual(['A@0']);
    calls[0]!.resolve();
    await flush();
    expect(current.response?.data).toEqual({ n: 1, input: 'A@0' });

    act(() => { triggerTransitionRefetch(); });
    await flush();
    const whileHeld = calls.map(c => ({ input: c.input, aborted: c.signal.aborted }));
    const held = calls[1];

    act(() => { bumpUrgentEpoch(); });
    await flush();
    const afterEpoch = calls.map(c => c.input);
    const heldAbortedAfterEpoch = held?.signal.aborted;

    for (const c of calls.filter(x => !x.settled)) c.resolve();
    await flush();

    act(() => { releaseTransition(); });
    await flush();
    for (const c of calls.filter(x => !x.settled)) c.resolve();
    await flush();

    expect(whileHeld).toEqual([{ input: 'A@0', aborted: false }, { input: 'A@0', aborted: false }]);
    expect(afterEpoch).toEqual(['A@0', 'A@0', 'A@1']);
    expect(heldAbortedAfterEpoch).toBe(true);
    for (const commit of observedCommits) {
      if (commit.epoch === 1 && commit.data !== null) {
        expect(commit.data.input).toBe('A@1');
      }
    }
    expect(calls.map(c => c.input)).toEqual(['A@0', 'A@0', 'A@1']);
    expect(current.status).toBe('done');
    expect(current.response?.data?.input).toBe('A@1');
    view.unmount();
  });

  it('H16: offline waiting then disable/cancel/unmount sends 0 calls and leaves 0 listeners; offline input switch, window events & latest run work', async () => {
    // 1-3: disable, cancel, unmount while waiting offline.
    for (const action of ['disable', 'cancel', 'unmount'] as const) {
      onlineManager.setOnline(false);
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;
      let tracker!: ReturnType<typeof trackOnlineSubscriptions>;

      function Probe({ enabled }: { enabled: boolean }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
          enabled,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const view = render(tree(adapter, null));
      await flush();
      tracker = trackOnlineSubscriptions();
      try {
        view.rerender(tree(adapter, <Probe enabled />));
        await flush();
        expect(calls).toHaveLength(0);
        expect(tracker.active).toBe(1);

        if (action === 'disable') {
          view.rerender(tree(adapter, <Probe enabled={false} />));
        } else if (action === 'cancel') {
          act(() => { current.cancel?.(); });
        } else {
          view.rerender(tree(adapter, null));
        }
        await flush();
        expect(tracker.active).toBe(0);

        act(() => onlineManager.setOnline(true));
        await flush();
        expect(calls).toHaveLength(0);
        expect(tracker.active).toBe(0);
        if (action === 'cancel') expect(snapshotOf(current)).toEqual(cancelledSnapshot);
        if (action === 'disable') expect(snapshotOf(current)).toEqual(loadingSnapshot);
        expect(protectedEntries(client)).toEqual([]);
      } finally {
        tracker.restore();
        view.unmount();
        await flush();
        expect(onlineManager.hasListeners()).toBe(false);
        onlineManager.setOnline(true);
      }
    }

    // 4: offline input switch sends only the current input on reconnect.
    {
      onlineManager.setOnline(false);
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, filter), {
          pageInputs: filter,
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const view = render(tree(adapter, null));
      await flush();
      const tracker = trackOnlineSubscriptions();
      try {
        view.rerender(tree(adapter, <Probe filter="A" />));
        await flush();
        expect(calls).toHaveLength(0);
        expect(tracker.active).toBe(1);

        view.rerender(tree(adapter, <Probe filter="B" />));
        await flush();
        expect(calls).toHaveLength(0);
        expect(tracker.active).toBe(1);

        act(() => onlineManager.setOnline(true));
        await flush();
        expect(calls.map(c => c.input)).toEqual(['B']);
        expect(tracker.active).toBe(0);
        calls[0]!.resolve();
        await flush();
        expect(current.response?.data).toEqual({ n: 1, input: 'B' });
        expect(protectedEntries(client)).toEqual([]);
      } finally {
        tracker.restore();
        view.unmount();
        await flush();
        onlineManager.setOnline(true);
      }
    }

    // 5: waiting read uses the latest committed `run` on reconnect.
    {
      onlineManager.setOnline(false);
      const { adapter } = harness();
      const seenTags: string[] = [];
      let current!: QueryState<string>;

      function Probe({ tag }: { tag: string }) {
        current = useProtectedPlatformQuery<string>(
          async () => {
            seenTags.push(tag);
            return { outcome: 'ok', data: tag, assessments: [], trust: null, correlationId: tag };
          },
          { pageInputs: 'same', identity: 'session' },
        );
        return null;
      }

      const view = render(tree(adapter, <Probe tag="v1" />));
      await flush();
      expect(seenTags).toEqual([]);

      view.rerender(tree(adapter, <Probe tag="v2" />));
      await flush();
      expect(seenTags).toEqual([]);

      act(() => onlineManager.setOnline(true));
      await flush();
      expect(seenTags).toEqual(['v2']);
      expect(current.response?.data).toBe('v2');
      view.unmount();
      onlineManager.setOnline(true);
    }

    // 6: browser window offline/online events wire through Provider client.mount() to onlineManager;
    // returning to earlier input, bumping epoch (to forbidden), and refetching offline never replay stale data.
    {
      const setBrowserOnline = (online: boolean) => {
        Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
        act(() => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });
      };
      const { adapter } = harness();
      let seq = 0;
      let nextOutcome: 'ok' | 'forbidden' = 'ok';
      const seen: string[] = [];
      let current!: QueryState<string>;

      function Probe({ filter, epoch = 0 }: { filter: string; epoch?: number }) {
        current = useProtectedPlatformQuery<string>(
          async () => {
            seq += 1;
            seen.push(`${filter}#${seq}`);
            return nextOutcome === 'forbidden'
              ? { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: `c-${seq}` }
              : { outcome: 'ok', data: `${filter}#${seq}`, assessments: [], trust: null, correlationId: `c-${seq}` };
          },
          { pageInputs: filter, identity: 'session', refreshEpoch: epoch },
        );
        return null;
      }

      try {
        setBrowserOnline(true);
        const view = render(tree(adapter, <Probe filter="A" />));
        await flush();
        expect(current.response?.data).toBe('A#1');

        view.rerender(tree(adapter, <Probe filter="B" />));
        await flush();
        expect(current.response?.data).toBe('B#2');

        setBrowserOnline(false);
        view.rerender(tree(adapter, <Probe filter="A" />));
        await flush();
        expect(seen).toEqual(['A#1', 'B#2']);
        expect(snapshotOf(current)).toEqual(loadingSnapshot);

        setBrowserOnline(true);
        await flush();
        expect(current.response?.data).toBe('A#3');

        setBrowserOnline(false);
        nextOutcome = 'forbidden';
        view.rerender(tree(adapter, <Probe filter="A" epoch={1} />));
        await flush();
        expect(snapshotOf(current)).toEqual(loadingSnapshot);

        setBrowserOnline(true);
        await flush();
        expect(current.response?.outcome).toBe('forbidden');
        expect(current.response?.data).toBeNull();

        setBrowserOnline(false);
        nextOutcome = 'ok';
        act(() => { current.refetch(); });
        await flush();
        expect(snapshotOf(current)).toEqual(loadingSnapshot);

        setBrowserOnline(true);
        await flush();
        expect(current.response?.data).toBe('A#5');
        view.unmount();
      } finally {
        setBrowserOnline(true);
      }
    }
  });

  it('H17: going offline mid-flight keeps signal live and accepts the response', async () => {
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;

    function Probe() {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
      });
      return null;
    }

    const view = render(tree(adapter, <Probe />));
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal.aborted).toBe(false);

    act(() => onlineManager.setOnline(false));
    await flush();
    expect(calls[0]!.signal.aborted).toBe(false);

    calls[0]!.resolve();
    await flush();
    expect(current.status).toBe('done');
    expect(current.response?.data).toEqual({ n: 1, input: 'A' });
    expect(protectedEntries(client)).toEqual([]);

    view.unmount();
    onlineManager.setOnline(true);
  });

  it('H18: generation change hides old answer in the same render, aborts old call, and drops late old response', async () => {
    const { adapter, bumpRevision, switchUser } = harness();
    const { calls, run } = taggedDeferredAdapter();
    const trail: ProtectedSnapshot<{ n: number; input: string }>[] = [];
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;

    function Probe() {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
        pageInputs: 'A',
        identity: 'session',
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
        trail.push(snapshotOf(query));
      });
      return null;
    }

    const view = render(tree(adapter, <Probe />));
    await flush();
    calls[0]!.resolve({ n: 1, input: 'GEN1' });
    await flush();
    expect(current.response?.data).toEqual({ n: 1, input: 'GEN1' });

    trail.length = 0;
    bumpRevision();
    await flush();
    expectAllLoading(trail);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.signal.aborted).toBe(false);

    trail.length = 0;
    switchUser('u2');
    await flush();
    expectAllLoading(trail);
    expect(calls).toHaveLength(3);
    expect(calls[1]!.signal.aborted).toBe(true);
    expect(calls[2]!.signal.aborted).toBe(false);

    const countBeforeLate = trail.length;
    calls[1]!.resolve({ n: 2, input: 'STALE_GEN2' });
    await flush();
    expect(trail).toHaveLength(countBeforeLate);
    expect(snapshotOf(current)).toEqual(loadingSnapshot);

    calls[2]!.resolve({ n: 3, input: 'GEN3' });
    await flush();
    expect(current.status).toBe('done');
    expect(current.response?.data).toEqual({ n: 3, input: 'GEN3' });
    expect(protectedEntries(client)).toEqual([]);

    view.unmount();
  });

  it('H19: sync throw -> error envelope; rejection after kernel abort -> dropped; adapter AbortError without kernel abort -> error envelope', async () => {
    const { adapter } = harness();

    // 1. Sync throw -> error envelope.
    {
      let current!: QueryState<string>;
      let client!: QueryClient;
      function Probe() {
        const engine = useQueryEngine();
        current = useProtectedPlatformQuery<string>(() => {
          throw new Error('sync-boom');
        }, { pageInputs: 'sync', identity: 'session' });
        useLayoutEffect(() => { client = engine.client; });
        return null;
      }
      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(current.status).toBe('done');
      expect(current.response?.outcome).toBe('error');
      expect(current.response?.message).toContain('sync-boom');
      expect(current.previousResult).toBeUndefined();
      expect(protectedEntries(client)).toEqual([]);
      view.unmount();
    }

    // 2. Rejection after kernel abort -> dropped.
    {
      const { calls, run } = taggedDeferredAdapter();
      const commits: ProtectedSnapshot<{ n: number; input: string }>[] = [];
      let current!: QueryState<{ n: number; input: string }>;
      function Probe() {
        const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
        });
        useLayoutEffect(() => {
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }
      const view = render(tree(adapter, <Probe />));
      await flush();
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls[0]!.signal.aborted).toBe(true);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);

      const countBeforeReject = commits.length;
      calls[0]!.reject(new DOMException('aborted', 'AbortError'));
      await flush();
      expect(commits).toHaveLength(countBeforeReject);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      view.unmount();
    }

    // 3. Adapter AbortError while signal is NOT aborted -> error envelope (#183).
    {
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      function Probe() {
        current = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
        });
        return null;
      }
      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(calls[0]!.signal.aborted).toBe(false);
      calls[0]!.reject(new DOMException('adapter-internal-timeout', 'AbortError'));
      await flush();
      expect(current.status).toBe('done');
      expect(current.response?.outcome).toBe('error');
      expect(current.response?.message).toContain('adapter-internal-timeout');
      view.unmount();
    }

    // 4. Transient NetworkError -> error envelope with retryable recovery.
    {
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      function Probe() {
        current = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
        });
        return null;
      }
      const view = render(tree(adapter, <Probe />));
      await flush();
      calls[0]!.reject(new DOMException('net-down', 'NetworkError'));
      await flush();
      expect(current.status).toBe('done');
      expect(current.response?.outcome).toBe('error');
      expect(current.response?.recovery).toEqual({ retryable: true });
      view.unmount();
    }
  });

  it('H20: two instances with identical inputs never share; context vs session identity scoping', async () => {
    const { adapter, switchUser, bumpRevision } = harness();
    const { calls: callsCtx1, run: runCtx1 } = taggedDeferredAdapter();
    const { calls: callsCtx2, run: runCtx2 } = taggedDeferredAdapter();
    const { calls: callsSess, run: runSess } = taggedDeferredAdapter();
    let stateCtx1!: QueryState<{ n: number; input: string }>;
    let stateCtx2!: QueryState<{ n: number; input: string }>;
    let stateSess!: QueryState<{ n: number; input: string }>;
    let setGlobal!: ReturnType<typeof useHostPlatform>['setGlobal'];
    let client!: QueryClient;

    function Probe() {
      const platform = useHostPlatform();
      const engine = useQueryEngine();
      const c1 = useProtectedPlatformQuery(signal => runCtx1(signal, 'same'), { pageInputs: 'same', identity: 'context' });
      const c2 = useProtectedPlatformQuery(signal => runCtx2(signal, 'same'), { pageInputs: 'same', identity: 'context' });
      const s = useProtectedPlatformQuery(signal => runSess(signal, 'same'), { pageInputs: 'same', identity: 'session' });
      useLayoutEffect(() => {
        setGlobal = platform.setGlobal;
        client = engine.client;
        stateCtx1 = c1;
        stateCtx2 = c2;
        stateSess = s;
      });
      return null;
    }

    const view = render(tree(adapter, <Probe />));
    await flush();
    expect(callsCtx1).toHaveLength(1);
    expect(callsCtx2).toHaveLength(1);
    expect(callsSess).toHaveLength(1);

    callsCtx1[0]!.resolve({ n: 10, input: 'C1' });
    callsCtx2[0]!.resolve({ n: 11, input: 'C2' });
    callsSess[0]!.resolve({ n: 20, input: 'S1' });
    await flush();
    expect(stateCtx1.response?.data).toEqual({ n: 10, input: 'C1' });
    expect(stateCtx2.response?.data).toEqual({ n: 11, input: 'C2' });
    expect(stateSess.response?.data).toEqual({ n: 20, input: 'S1' });

    act(() => setGlobal({ scopeId: 's2' }));
    await flush();
    expect(callsCtx1).toHaveLength(2);
    expect(callsCtx2).toHaveLength(2);
    expect(callsSess).toHaveLength(1);
    expect(stateCtx1.status).toBe('loading');
    expect(stateCtx2.status).toBe('loading');
    expect(stateSess.response?.data).toEqual({ n: 20, input: 'S1' });

    callsCtx1[1]!.resolve({ n: 12, input: 'C1b' });
    callsCtx2[1]!.resolve({ n: 13, input: 'C2b' });
    await flush();

    bumpRevision();
    await flush();
    expect(callsCtx1).toHaveLength(3);
    expect(callsCtx2).toHaveLength(3);
    expect(callsSess).toHaveLength(2);

    switchUser('u2');
    await flush();
    expect(callsCtx1[2]!.signal.aborted).toBe(true);
    expect(callsCtx2[2]!.signal.aborted).toBe(true);
    expect(callsSess[1]!.signal.aborted).toBe(true);
    expect(protectedEntries(client)).toEqual([]);

    view.unmount();
  });

  it('H21: refetch reference stays stable across activations; cancel defined only while pending; retained cancel after settle is a no-op', async () => {
    const { adapter, bumpRevision } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;

    function Probe({ filter, enabled = true, epoch = 0 }: { filter: string; enabled?: boolean; epoch?: number }) {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => run(signal, filter), {
        pageInputs: filter,
        identity: 'session',
        enabled,
        refreshEpoch: epoch,
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
      });
      return null;
    }

    const view = render(tree(adapter, <Probe filter="A" />));
    await flush();
    const initialRefetch = current.refetch;
    expect(current.cancel).toBeTypeOf('function');
    const cancel1 = current.cancel!;

    // Settle -> cancel becomes undefined; calling retained cancel1 after settle is a no-op.
    calls[0]!.resolve();
    await flush();
    expect(current.status).toBe('done');
    expect(current.cancel).toBeUndefined();
    expect(current.refetch).toBe(initialRefetch);

    act(() => { cancel1(); });
    await flush();
    expect(current.status).toBe('done');
    expect(current.cancelled).toBeUndefined();
    expect(current.response?.data).toEqual({ n: 1, input: 'A' });
    expect(calls).toHaveLength(1);

    // Waiting offline -> cancel is defined, refetch stays identical.
    onlineManager.setOnline(false);
    act(() => { current.refetch(); });
    await flush();
    expect(current.refetch).toBe(initialRefetch);
    expect(current.cancel).toBeTypeOf('function');
    expect(calls).toHaveLength(1);

    // Cancel while waiting offline -> cancel becomes undefined, refetch stays identical.
    act(() => { current.cancel?.(); });
    await flush();
    expect(current.cancel).toBeUndefined();
    expect(snapshotOf(current)).toEqual(cancelledSnapshot);
    expect(current.refetch).toBe(initialRefetch);
    onlineManager.setOnline(true);

    // Input change, epoch bump, gate close/reopen, generation change -> refetch stays identical;
    // retained refetch on a closed gate is a no-op.
    view.rerender(tree(adapter, <Probe filter="B" />));
    await flush();
    expect(current.refetch).toBe(initialRefetch);
    view.rerender(tree(adapter, <Probe filter="B" epoch={1} />));
    await flush();
    expect(current.refetch).toBe(initialRefetch);
    view.rerender(tree(adapter, <Probe filter="B" epoch={1} enabled={false} />));
    await flush();
    expect(current.cancel).toBeUndefined();
    expect(current.refetch).toBe(initialRefetch);
    const callsWhileClosed = calls.length;
    act(() => { initialRefetch(); });
    await flush();
    expect(calls).toHaveLength(callsWhileClosed);
    view.rerender(tree(adapter, <Probe filter="B" epoch={1} enabled />));
    await flush();
    expect(current.refetch).toBe(initialRefetch);
    bumpRevision();
    await flush();
    expect(current.refetch).toBe(initialRefetch);
    expect(protectedEntries(client)).toEqual([]);

    view.unmount();
  });
});

describe('useProtectedPlatformQuery — K7 commit timing', () => {
  describe.each(['own layout', 'child layout', 'child layout cleanup'] as const)('reconnect in %s', phase => {
    describe.each(['sync', 'transition'] as const)('%s update', update => {
      it.each(['input', 'gate', 'callback'] as const)('uses the committed %s', async change => {
        onlineManager.setOnline(false);
        const { adapter } = harness();
        const { calls, run } = taggedDeferredAdapter();
        let advance!: () => void;
        let current!: QueryState<{ n: number; input: string }>;
        const reconnect = () => onlineManager.setOnline(true);
        const event: PhaseEvent = { phase, fire: reconnect };
        let cleanupEvent: (() => void) | undefined;
        const deliverCleanup = () => {
          const fire = cleanupEvent;
          cleanupEvent = undefined;
          fire?.();
        };

        function Probe({ changed }: { changed: boolean }) {
          const input = changed && change === 'input' ? 'B' : 'A';
          let tag: string = input;
          if (change === 'callback') tag = changed ? 'v2' : 'v1';
          const query = useProtectedPlatformQuery(signal => run(signal, tag), {
            pageInputs: input,
            identity: 'session',
            enabled: !(changed && change === 'gate'),
          });
          useLayoutEffect(() => { current = query; });
          const activeEvent = changed ? event : null;
          useOwnPhaseEvent(activeEvent);
          return <ChildPhaseEvent event={activeEvent} deliverCleanup={deliverCleanup} />;
        }

        function App() {
          const [changed, setChanged] = useState(false);
          useLayoutEffect(() => { advance = () => setChanged(true); }, []);
          return <Probe changed={changed} />;
        }

        render(tree(adapter, <App />));
        expect(calls).toHaveLength(0);
        const retiredCancel = current.cancel;
        if (phase === 'child layout cleanup') cleanupEvent = reconnect;
        if (update === 'transition') {
          await act(async () => { startTransition(advance); });
        } else {
          await act(async () => { advance(); });
        }

        if (change === 'gate') {
          expect(calls).toEqual([]);
          expect(snapshotOf(current)).toEqual(loadingSnapshot);
          expect(current.cancel).toBeUndefined();
          return;
        }

        const expectedTag = change === 'input' ? 'B' : 'v2';
        expect(calls.map(call => [call.input, call.signal.aborted])).toEqual([[expectedTag, false]]);
        if (change === 'input') {
          // With the request still pending, a retired effect would have aborted its own signal
          // on cleanup even if it borrowed B's callback. A's retained cancel must also be inert.
          expect(retiredCancel).toBeTypeOf('function');
          act(() => { retiredCancel?.(); });
          expect(calls[0]!.signal.aborted).toBe(false);
          expect(snapshotOf(current)).toEqual(loadingSnapshot);
        }
        calls[0]!.resolve();
        await flush();
        expect(current.response?.data).toEqual({ n: 1, input: expectedTag });
      });
    });
  });

  it('does not start during a same-tick online/offline flap', async () => {
    onlineManager.setOnline(false);
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    function Probe() {
      useProtectedPlatformQuery(signal => run(signal, 'A'));
      return null;
    }

    render(tree(adapter, <Probe />));
    await act(async () => {
      onlineManager.setOnline(true);
      onlineManager.setOnline(false);
    });
    expect(calls).toEqual([]);
    await act(async () => { onlineManager.setOnline(true); });
    expect(calls.map(call => [call.input, call.signal.aborted])).toEqual([['A', false]]);
  });

  it('ignores a synchronous throw from the retired StrictMode setup', async () => {
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    const signals: AbortSignal[] = [];
    let current!: QueryState<{ n: number; input: string }>;
    function Probe() {
      const query = useProtectedPlatformQuery(signal => {
        signals.push(signal);
        if (signals.length === 1) throw new Error('first setup');
        return run(signal, 'A');
      });
      useLayoutEffect(() => { current = query; });
      return null;
    }

    render(<StrictMode>{tree(adapter, <Probe />)}</StrictMode>);
    await flush();
    expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
    expect(snapshotOf(current)).toEqual(loadingSnapshot);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve();
    await flush();
    expect(current.response?.data).toEqual({ n: 1, input: 'A' });
  });

  it('keeps the committed read while an input change shows a Suspense fallback', async () => {
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    const blocker = new Promise<void>(() => {});
    let advance!: () => void;
    function BlockedSibling({ blocked }: { blocked: boolean }) {
      if (blocked) use(blocker);
      return null;
    }
    function Probe({ input }: { input: string }) {
      useProtectedPlatformQuery(signal => run(signal, input), { pageInputs: input });
      return null;
    }
    function App() {
      const [blocked, setBlocked] = useState(false);
      useLayoutEffect(() => { advance = () => setBlocked(true); }, []);
      return (
        <Suspense fallback="waiting for sibling">
          <Probe input={blocked ? 'B' : 'A'} />
          <BlockedSibling blocked={blocked} />
        </Suspense>
      );
    }

    const view = render(tree(adapter, <App />));
    await flush();
    expect(calls.map(call => call.input)).toEqual(['A']);
    calls[0]!.resolve();
    await flush();
    await act(async () => { advance(); });
    expect(view.getByText('waiting for sibling')).toBeInTheDocument();
    expect(calls.map(call => [call.input, call.signal.aborted])).toEqual([['A', false]]);
  });
});

describe('useProtectedPlatformQuery — K8 activation ownership', () => {
  function mountDeferredReader() {
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let advance!: (input: string) => void;
    let current!: QueryState<{ n: number; input: string }>;
    function App() {
      const [input, setInput] = useState('A');
      const query = useProtectedPlatformQuery(signal => run(signal, input), { pageInputs: input });
      useLayoutEffect(() => { advance = setInput; }, []);
      useLayoutEffect(() => { current = query; });
      return null;
    }
    render(tree(adapter, <App />));
    return {
      calls,
      advance: (input: string) => act(async () => { advance(input); }),
      get current() { return current; },
    };
  }

  function holdAction(action: () => void) {
    let release!: () => void;
    const blocker = new Promise<void>(resolve => { release = resolve; });
    return {
      start: () => act(async () => {
        startTransition(async () => { action(); await blocker; });
      }),
      release: () => act(async () => { release(); }),
    };
  }

  describe.each(['cancel', 'refetch'] as const)('held %s', action => {
    it.each([
      { inputs: ['B'] },
      { inputs: ['B', 'C'] },
      { inputs: ['B', 'A'] },
    ])('keeps the current read after urgent inputs $inputs', async ({ inputs }) => {
      const reader = mountDeferredReader();
      const { calls } = reader;
      const held = holdAction(reader.current[action]!);
      await held.start();
      try {
        for (const input of inputs) await reader.advance(input);
        const last = calls.at(-1)!;
        expect([last.input, last.signal.aborted]).toEqual([inputs.at(-1), false]);
        expect(calls.filter(call => !call.signal.aborted)).toHaveLength(1);
        if (action === 'cancel') {
          await act(async () => { last.resolve(); });
          expect(reader.current.response?.data).toEqual({ n: last.id, input: last.input });
        }
      } finally {
        await held.release();
      }
      const last = calls.at(-1)!;
      if (action === 'refetch') await act(async () => { last.resolve(); });
      expect(reader.current.response?.data).toEqual({ n: last.id, input: last.input });
    });
  });

  it('does not send if reconnect lands between deletion and passive cleanup', async () => {
    onlineManager.setOnline(false);
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let remove!: () => void;
    let reportCleanup!: () => void;
    const cleanedUp = new Promise<void>(resolve => { reportCleanup = resolve; });
    function Probe() {
      useProtectedPlatformQuery(signal => run(signal, 'A'));
      useLayoutEffect(() => () => { onlineManager.setOnline(true); }, []);
      useEffect(() => reportCleanup, []);
      return null;
    }
    function App() {
      const [mounted, setMounted] = useState(true);
      useLayoutEffect(() => { remove = () => setMounted(false); }, []);
      return mounted ? <Probe /> : null;
    }
    render(tree(adapter, <App />));
    expect(calls).toEqual([]);
    await deleteBeforePassiveCleanup(remove, cleanedUp);
    expect(onlineManager.isOnline()).toBe(true);
    expect(calls).toEqual([]);
  });

  it('leaves C cancelled when the held cancel from A is released', async () => {
    const reader = mountDeferredReader();
    const held = holdAction(reader.current.cancel!);
    let countAfterCancel: number;
    await held.start();
    try {
      await reader.advance('C');
      await act(async () => { reader.current.cancel!(); });
      expect(snapshotOf(reader.current)).toEqual(cancelledSnapshot);
      countAfterCancel = reader.calls.length;
    } finally {
      await held.release();
    }
    expect(snapshotOf(reader.current)).toEqual(cancelledSnapshot);
    expect(reader.calls).toHaveLength(countAfterCancel);
    expect(reader.calls.every(call => call.signal.aborted)).toBe(true);
  });
});

describe('useProtectedPlatformQuery — K9 directed regressions', () => {
  function mountReader(onCommit?: (query: QueryState<{ n: number; input: string }>) => void, onPassive?: () => void) {
    const { adapter, switchUser } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let current!: QueryState<{ n: number; input: string }>;
    let commits = 0;
    function Probe({ enabled, input }: { enabled: boolean; input: string }) {
      const query = useProtectedPlatformQuery(signal => run(signal, input), { enabled, pageInputs: input });
      useLayoutEffect(() => {
        current = query;
        commits += 1;
        onCommit?.(query);
      });
      useEffect(() => { onPassive?.(); });
      return null;
    }
    const view = render(tree(adapter, <Probe enabled input="A" />));
    return {
      calls,
      switchUser,
      update: (enabled: boolean, input = 'A') => { view.rerender(tree(adapter, <Probe enabled={enabled} input={input} />)); },
      get current() { return current; },
      get commits() { return commits; },
    };
  }

  it.each(['direct', 'transition'] as const)('C6: a %s cancel rejects a completion from its own layout effect', async mode => {
    const passive = deferredCommit();
    let delivered = false;
    const reader = mountReader(query => {
      if (!query.cancelled || delivered) return;
      delivered = true;
      reader.calls[0]!.resolve();
    }, () => { if (delivered) passive.resolve(); });
    expect(reader.calls).toHaveLength(1);
    const cancel = reader.current.cancel!;
    await observeScheduledCommit(() => {
      if (mode === 'transition') startTransition(cancel);
      else cancel();
    }, passive.promise);
    expect(snapshotOf(reader.current)).toEqual(cancelledSnapshot);
    expect(reader.calls[0]!.signal.aborted).toBe(true);
  });

  it('C7: a session rotation releases the retired payload while the reader remains mounted', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const reader = mountReader();
    const weak = (() => {
      const payload = { n: 41, input: 'synthetic retired payload' };
      reader.calls.pop()!.resolve(payload);
      return new WeakRef(payload);
    })();
    await flush();
    expect(reader.current.response?.data?.n).toBe(41);

    onlineManager.setOnline(false);
    reader.switchUser('u2');
    expect(snapshotOf(reader.current)).toEqual(loadingSnapshot);
    // Let React replace its alternate snapshots while keeping the same offline activation.
    reader.update(true);
    reader.update(true);
    await flush();
    expect(reader.calls).toHaveLength(0);
    gc();
    expect(weak.deref()).toBeUndefined();
  });

  it('C8: refetch in a held transition while disabled cannot restart the reopened reader', async () => {
    const reader = mountReader();
    const { calls } = reader;
    const refetch = reader.current.refetch;
    reader.update(false);
    const blocker = deferredCommit();
    await act(async () => { startTransition(async () => { refetch(); await blocker.promise; }); });
    try {
      expect(calls).toHaveLength(1);
      reader.update(true);
      expect(calls).toHaveLength(2);
      await act(async () => { calls[1]!.resolve(); });
      expect(reader.current.response?.data).toEqual({ n: 2, input: 'A' });
    } finally {
      await act(async () => { blocker.resolve(); });
    }
    expect(calls).toHaveLength(2);
    expect(reader.current.response?.data).toEqual({ n: 2, input: 'A' });
  });

  it('C9: retired and repeated cancels produce no commits and cannot affect the active invocation', async () => {
    const reader = mountReader();
    const retired = reader.current.cancel!;
    reader.update(true, 'B');
    const cancel = reader.current.cancel!;
    const commitsBeforeRetired = reader.commits;
    await act(async () => { for (let i = 0; i < 1_000; i++) retired(); });
    expect(reader.commits).toBe(commitsBeforeRetired);
    expect(reader.calls[1]!.signal.aborted).toBe(false);
    await act(async () => { cancel(); });
    expect(snapshotOf(reader.current)).toEqual(cancelledSnapshot);
    const commitsBeforeRepeated = reader.commits;
    await act(async () => { for (let i = 0; i < 1_000; i++) cancel(); });
    expect(reader.commits).toBe(commitsBeforeRepeated);
    expect(reader.calls[1]!.signal.aborted).toBe(true);
  });
});

describe('useProtectedPlatformQuery — generated oracle (O1–O5)', () => {
  describe.each(['direct', 'transition'] as const)('K9 generator: %s scheduling', mode => {
    it.each(['cancel', 'restart', 'input', 'closed gate'] as const)('preserves ownership across %s commits', async action => {
      await runGeneratedOracle({
        useHook: useProtectedPlatformQuery,
        seed: 0x4164_0009,
        withPhases: true,
        commitSchedule: { action, mode },
        sequences: 12,
      });
    });
  });

  it('K7: fixed-seed generated events preserve activation ownership across React phases', async () => {
    const coverage = await runGeneratedOracle({ useHook: useProtectedPlatformQuery, withPhases: true });
    for (const event of oracleEvents) {
      for (const phase of eventPhases) {
        expect(coverage.phases[event][phase], `${event} @ ${phase}`).toBeGreaterThan(0);
      }
    }
  });

  it('K8 generator: held transitions preserve ownership across urgent commits', async () => {
    const coverage = await runGeneratedOracle({
      useHook: useProtectedPlatformQuery,
      withPhases: true,
      withSchedule: 'held',
      sequences: 12,
    });
    for (const count of Object.values(coverage.heldActions)) expect(count).toBeGreaterThan(0);
    for (const count of Object.values(coverage.urgentActions)) expect(count).toBeGreaterThan(0);
  });

  it('K8 generator: deleting offline readers before passive cleanup prevents reconnect transport', async () => {
    const coverage = await runGeneratedOracle({
      useHook: useProtectedPlatformQuery,
      withPhases: true,
      withSchedule: 'deletion',
      sequences: 12,
    });
    expect(coverage.reconnectingDeletions).toBe(coverage.sequences);
  });

  it('O1, O2, O4, O5: fixed-seed generator verifies independent observed transport identity, all 6 outcomes + rejection, and coverage', async () => {
    const coverage = await runGeneratedOracle({
      useHook: useProtectedPlatformQuery,
      seed: 0x4164_0005,
      sequences: 48,
      stepsPerSequence: 24,
    });

    for (const outcome of OUTCOMES) {
      expect(coverage.outcomes[outcome], `expected outcome ${outcome} >= 1`).toBeGreaterThanOrEqual(1);
    }
    expect(coverage.outcomes.errorEnvelope).toBeGreaterThanOrEqual(1);
    expect(coverage.outcomes.errorRejection).toBeGreaterThanOrEqual(1);

    expect(coverage.restarts).toBeGreaterThanOrEqual(1);
    expect(coverage.inFlightRestarts).toBeGreaterThanOrEqual(1);
    expect(coverage.cancels).toBeGreaterThanOrEqual(1);
    expect(coverage.offlineWaits).toBeGreaterThanOrEqual(1);
    expect(coverage.livenessChecks).toBeGreaterThanOrEqual(1);
    expect(coverage.cancelStabilityChecks).toBeGreaterThanOrEqual(1);
  });

  it('O3: unchanged oracle rejects test-only retired-activation restart and stale-error faults, and passes restored green', async () => {
    // Test-only fault 1: restarts transport while reporting the retired activation id.
    function useFaultyRetiredActivationRestart<T>(
      run: (signal: AbortSignal) => Promise<ApiResponse<T>>,
      options: PlatformQueryOptions = {},
    ): QueryState<T> {
      const retiredActivationRef = useRef<number | null>(null);
      const lastObservedRef = useRef<number>(1);
      useLayoutEffect(() => {
        transportObserver.transformStart = event => {
          if (retiredActivationRef.current !== null) {
            return { activation: retiredActivationRef.current };
          }
          lastObservedRef.current = event.activation;
          return event;
        };
        return () => { transportObserver.transformStart = null; };
      }, []);
      const state = useProtectedPlatformQuery(run, options);
      const faultyRefetch = useCallback(() => {
        retiredActivationRef.current = lastObservedRef.current;
        state.refetch();
      }, [state]);
      return { ...state, refetch: faultyRefetch };
    }

    let fault1Message = '';
    try {
      await runGeneratedOracle({
        useHook: useFaultyRetiredActivationRestart,
        seed: 0x4164_0005,
        sequences: 48,
        stepsPerSequence: 24,
      });
    } catch (error) {
      fault1Message = error instanceof Error ? error.message.split('\n')[0]! : String(error);
    }
    expect(fault1Message).toMatch(/core activation|reused retired core activation/);

    // Test-only fault 2: exposes a superseded call's error envelope/rejection into committed state.
    function useFaultyStaleError<T>(
      run: (signal: AbortSignal) => Promise<ApiResponse<T>>,
      options: PlatformQueryOptions = {},
    ): QueryState<T> {
      const [staleError, setStaleError] = useState<ApiResponse<T> | null>(null);
      const wrappedRun = useCallback((signal: AbortSignal) => {
        const promise = run(signal);
        promise.then(
          res => {
            if (signal.aborted && res.outcome === 'error') {
              setStaleError(res);
            }
          },
          error => {
            if (signal.aborted) {
              setStaleError({
                outcome: 'error',
                data: null,
                assessments: [],
                trust: null,
                correlationId: 'fault-stale',
                message: String(error),
              });
            }
          },
        );
        return promise;
      }, [run]);
      const state = useProtectedPlatformQuery(wrappedRun, options);
      if (staleError && options.enabled !== false && !state.cancelled) {
        return { ...state, status: 'done', response: staleError };
      }
      return state;
    }

    let fault2Message = '';
    try {
      await runGeneratedOracle({
        useHook: useFaultyStaleError,
        seed: 0x4164_0005,
        sequences: 48,
        stepsPerSequence: 24,
      });
    } catch (error) {
      fault2Message = error instanceof Error ? error.message.split('\n')[0]! : String(error);
    }
    expect(fault2Message).toMatch(/shown stale error|shown error from input|does not match live call/);

    // Restored green with the exact same oracle and real hook.
    const restored = await runGeneratedOracle({
      useHook: useProtectedPlatformQuery,
      seed: 0x4164_0005,
      sequences: 12,
      stepsPerSequence: 20,
    });
    expect(restored.totalCalls).toBeGreaterThan(0);
  });
});

describe('useProtectedPlatformQuery — structural absence (S1–S4)', () => {
  it('S1: activation core and protected hook contain zero queue state identifiers', () => {
    const coreSrc = readFileSync(resolve(queryDir, 'activation-read.ts'), 'utf8');
    const hookSrc = readFileSync(resolve(queryDir, 'protected-query.ts'), 'utf8');
    const pattern = /\b(queued|discardThrough|lastProtectedRequest)\b/g;
    expect(coreSrc.match(pattern)).toBeNull();
    expect(hookSrc.match(pattern)).toBeNull();
  });

  it('S2: PlatformQueryOptions rejects freshOnActivation at compile time and protected source has no freshOnActivation', () => {
    // @ts-expect-error freshOnActivation was removed in favor of useProtectedPlatformQuery
    const rejected: PlatformQueryOptions = { freshOnActivation: true };
    expect(rejected).toBeDefined();

    const coreSrc = readFileSync(resolve(queryDir, 'activation-read.ts'), 'utf8');
    const hookSrc = readFileSync(resolve(queryDir, 'protected-query.ts'), 'utf8');
    expect(coreSrc.match(/\bfreshOnActivation\b/g)).toBeNull();
    expect(hookSrc.match(/\bfreshOnActivation\b/g)).toBeNull();
  });

  it('S3: no useQuery import and zero QueryClient protected entries including K5-C3 offline Activity sequence', async () => {
    const coreSrc = readFileSync(resolve(queryDir, 'activation-read.ts'), 'utf8');
    const hookSrc = readFileSync(resolve(queryDir, 'protected-query.ts'), 'utf8');
    expect(coreSrc.match(/\buseQuery\b/g)).toBeNull();
    expect(hookSrc.match(/\buseQuery\b/g)).toBeNull();

    // K5-C3 offline Activity sequence: settle A -> hide -> offline -> input B -> reveal -> reconnect -> unmount.
    const { adapter } = harness();
    const { calls, run } = taggedDeferredAdapter();
    let current!: QueryState<{ n: number; input: string }>;
    let client!: QueryClient;

    function Probe({ filter }: { filter: string }) {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery(signal => run(signal, filter), {
        pageInputs: filter,
        identity: 'session',
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
      });
      return null;
    }

    const ui = (mode: 'visible' | 'hidden', filter: string) =>
      tree(adapter, <Activity mode={mode}><Probe filter={filter} /></Activity>);

    const view = render(ui('visible', 'A'));
    await flush();
    expect(protectedEntries(client)).toEqual([]);
    calls[0]!.resolve();
    await flush();
    expect(current.response?.data).toEqual({ n: 1, input: 'A' });
    expect(protectedEntries(client)).toEqual([]);

    view.rerender(ui('hidden', 'A'));
    await flush();
    expect(protectedEntries(client)).toEqual([]);

    onlineManager.setOnline(false);
    view.rerender(ui('hidden', 'B'));
    await flush();
    expect(protectedEntries(client)).toEqual([]);

    view.rerender(ui('visible', 'B'));
    await flush();
    expect(calls.map(c => c.input)).toEqual(['A']);
    expect(protectedEntries(client)).toEqual([]);

    act(() => onlineManager.setOnline(true));
    await flush();
    expect(calls.map(c => c.input)).toEqual(['A', 'B']);
    expect(protectedEntries(client)).toEqual([]);

    calls[1]!.resolve();
    await flush();
    expect(current.response?.data).toEqual({ n: 2, input: 'B' });
    expect(protectedEntries(client)).toEqual([]);

    view.unmount();
    await flush();
    expect(protectedEntries(client)).toEqual([]);
  });

  it('S4: test file defines exactly one shared typed cancelled-state expectation', () => {
    const testSrc = readFileSync(resolve(testDir, 'protected-query.test.tsx'), 'utf8');
    const needle = new RegExp(`const ${'cancelledSnapshot'}\\b`, 'g');
    const matches = testSrc.match(needle) ?? [];
    expect(matches).toHaveLength(1);
  });
});
