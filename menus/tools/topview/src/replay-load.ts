import type { ApiResponse, Assessment, Trust } from '@ap/contracts';
import {
  assertReplayInput, verifyBindingContext,
  type OccurrenceBatch, type ReplayInput,
} from '@eqv/core';
import type { HostProps } from './host-props.js';
import type { TopviewContextParams, TopviewEventsParams } from './endpoints.js';
import { REPLAY_TOO_LARGE_KO, REPLAY_UNIMPLEMENTED_BODY_KO, REPLAY_UNIMPLEMENTED_TITLE_KO } from './messages.js';

/** Structured `outcome: 'error'` code emitted by `platform-api` menu-dispatch for declared unimplemented endpoints. */
export const ENDPOINT_NOT_IMPLEMENTED_CODE = 'endpoint_not_implemented';

/** Leading machine code before a colon or middle-dot separator (same rule as `@ap/kernel`'s `errorGuidance`). */
const errorCodeOf = (raw: string | undefined): string =>
  raw?.split(' · ', 1)[0]?.split(':', 1)[0]?.trim() ?? '';

/** What the reads said about the data (EV#187): shown as the one Data Trust line, never as stacked notices. `unknown` stays `unknown`, never `clear`. */
export type Trusted = { trust: Trust | null; assessments: Assessment[] };
/** `errorId` is the server's correlation id when the failure came from a response; a failure raised on the client has none. */
export type LoadFailure = { kind: 'failed'; tone: 'danger' | 'warning'; title: string; message: string; errorId: string | null } & Trusted;
/** Replay endpoints are intentionally unimplemented on this server (`endpoint_not_implemented`). */
export type LoadUnsupported = { kind: 'unsupported'; title: string; message: string; errorId: string | null } & Trusted;
/** What one load settles to. `forbidden` and `empty` carry no data; `ready` is a verified, complete `ReplayInput`. `notices` are the Binding-context checks only. */
export type Settled =
  | ({ kind: 'ready'; input: ReplayInput; notices: string[] } & Trusted)
  | ({ kind: 'empty' } & Trusted)
  | { kind: 'forbidden'; response: ApiResponse<unknown> }
  | LoadUnsupported
  | LoadFailure;

/** The two declared reads, as the Kernel's `useMenuFetch` gives them (each projects the applied Context itself). */
export type ReplayReads = {
  context: (params: TopviewContextParams, signal?: AbortSignal) => Promise<ApiResponse<Omit<ReplayInput, 'batch'>>>;
  events: (params: TopviewEventsParams, signal?: AbortSignal) => Promise<ApiResponse<OccurrenceBatch>>;
};
/** Assessments of every response so far and the last Trust a response carried. */
type Acc = Trusted;

type Step<T> = { ok: true; data: T } | { ok: false; settled: Settled };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The visible `text` is ours; the server's raw (often English) message is never shown. */
function failure(tone: LoadFailure['tone'], title: string, text: string, acc: Acc, correlationId?: string): LoadFailure {
  return { kind: 'failed', tone, title, message: text, errorId: correlationId ?? null, trust: acc.trust, assessments: [...acc.assessments] };
}

/**
 * Outcome → screen (decided deliberately, not by default):
 *   ok                       → render `data` (a null `data` is a data error)
 *   empty                    → the screen's empty state
 *   forbidden                → preserve the response for the screen's access notice
 *   error                    → screen-local danger state with `message` and the response's correlation id
 *   timeout, too_large       → screen-local warning state, same fields
 */
function step<T>(response: ApiResponse<T>, acc: Acc): Step<T> {
  // The two reads (and every page) repeat the same checks: one line per distinct assessment.
  for (const assessment of response.assessments) if (!acc.assessments.some((seen) => JSON.stringify(seen) === JSON.stringify(assessment))) acc.assessments.push(assessment);
  acc.trust = response.trust ?? acc.trust;
  const text = response.message ?? '';
  switch (response.outcome) {
    case 'ok':
      return response.data === null
        ? { ok: false, settled: failure('danger', '데이터 오류', '응답이 ok인데 data가 없습니다', acc, response.correlationId) }
        : { ok: true, data: response.data };
    case 'empty': return { ok: false, settled: { kind: 'empty', trust: acc.trust, assessments: [...acc.assessments] } };
    case 'forbidden': return { ok: false, settled: { kind: 'forbidden', response } };
    case 'timeout': return { ok: false, settled: failure('warning', '응답 시간 초과', '서버가 제때 응답하지 않았습니다', acc, response.correlationId) };
    case 'too_large': return { ok: false, settled: failure('warning', '구간이 너무 큽니다', REPLAY_TOO_LARGE_KO, acc, response.correlationId) };
    case 'error':
      if (errorCodeOf(response.message) === ENDPOINT_NOT_IMPLEMENTED_CODE) {
        return { ok: false, settled: { kind: 'unsupported', title: REPLAY_UNIMPLEMENTED_TITLE_KO, message: REPLAY_UNIMPLEMENTED_BODY_KO, errorId: response.correlationId ?? null, trust: acc.trust, assessments: [...acc.assessments] } };
      }
      return { ok: false, settled: failure('danger', '불러오지 못했습니다', text || '서버 오류', acc, response.correlationId) };
  }
}

const greater = (a: OccurrenceBatch['watermark'], b: OccurrenceBatch['watermark']) => b.seq > a.seq || (b.seq === a.seq && b.at > a.at) ? b : a;
const SCALARS = ['equipmentId', 'from', 'to', 'timeDomain', 'parserContractVersion', 'dataGeneration'] as const;

/**
 * Pages → one batch. `occurrences` and `issues` are concatenated in server page order (EV ADR-0002: never paired or reordered here);
 * the window scalars come from the first page and a later page that disagrees is a data error; `watermark` is the greatest
 * `(seq, at)`; the merged batch has no `continuationToken` (`assertReplayInput` requires a complete batch).
 */
export function mergePages(pages: readonly OccurrenceBatch[]): OccurrenceBatch {
  const [first, ...rest] = pages;
  if (!first) throw new RangeError('no page');
  for (const [index, page] of rest.entries()) {
    const differs = SCALARS.find((key) => page[key] !== first[key]);
    if (differs) throw new RangeError(`page ${index + 2}의 ${differs}(${page[differs]})가 첫 page(${first[differs]})와 다릅니다`);
  }
  const head = { ...first };
  delete head.continuationToken;
  return {
    ...head,
    watermark: pages.reduce((best, page) => greater(best, page.watermark), first.watermark),
    occurrences: pages.flatMap((page) => page.occurrences),
    issues: pages.flatMap((page) => page.issues),
  };
}

/** Server data is not trusted to be self-consistent (EV ADR-0011): every Mapping Version and Layout is content-checked against its Binding. */
export async function verifyContext(context: Omit<ReplayInput, 'batch'>, equipmentId: string): Promise<{ input: Omit<ReplayInput, 'batch'>; notices: string[] }> {
  const verified = await verifyBindingContext(context.bindings.bindings, {
    mapping: async (binding) => context.mappings.find((m) => m.hash === binding.mappingHash),
    layout: async (layoutId, revision) => revision === undefined ? context.layouts.find((l) => l.id === layoutId) : context.layoutRevisions?.[revision],
  }, equipmentId);
  if (!verified.ok) {
    const { at, problem } = verified;
    if (at.kind === 'mapping') {
      throw new RangeError(`Mapping Version ${at.binding.mappingHash}${problem === null ? '이(가) 응답에 없습니다' : `: ${problem}`}`);
    }
    throw new RangeError(problem === null
      ? `Layout ${at.layoutId}${at.revision === undefined ? ' (초안)' : ` ${at.revision}`}이(가) 응답에 없습니다`
      : `Layout ${at.layoutId}: ${problem}`);
  }
  const { mappings, layouts, layoutRevisions, notices } = verified;
  return { input: { bindings: context.bindings, mappings, layouts, layoutRevisions }, notices };
}

/**
 * Loads the context and every events page for `equipmentId` through the declared endpoints only. The loop ends when a page has no
 * `continuationToken`; it is bounded by the server's `maxHours` window, a token seen twice (a cycle is a data error), and `signal`.
 * Resolves null when `signal` aborted: the caller drops the result.
 */
export async function loadReplayInput(reads: ReplayReads, equipmentId: string, signal: AbortSignal, window: Pick<Extract<HostProps['time'], { kind: 'applied' }>, 'from' | 'to'>): Promise<Settled | null> {
  const acc: Acc = { trust: null, assessments: [] };
  try {
    const contextResponse = await reads.context({ equipmentId }, signal);
    if (signal.aborted) return null;
    const context = step(contextResponse, acc);
    if (!context.ok) return context.settled;
    const pages: OccurrenceBatch[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    do {
      const response = await reads.events(token === undefined ? { equipmentId } : { equipmentId, continuationToken: token }, signal);
      if (signal.aborted) return null;
      const page = step(response, acc);
      if (!page.ok) {
        // An empty first page is an empty window; an empty later page leaves the batch incomplete.
        return pages.length > 0 && page.settled.kind === 'empty'
          ? failure('danger', '데이터 오류', '연속 page 비어 있음 · 불완전한 batch', acc, response.correlationId)
          : page.settled;
      }
      pages.push(page.data);
      token = page.data.continuationToken;
      if (token !== undefined && seen.has(token)) return failure('danger', '데이터 오류', 'continuationToken이 반복되어 page를 끝낼 수 없습니다', acc);
      if (token !== undefined) seen.add(token);
    } while (token !== undefined);
    try {
      const batch = mergePages(pages);
      if (batch.equipmentId !== equipmentId) throw new RangeError(`batch.equipmentId(${batch.equipmentId})가 ${equipmentId}와 다릅니다`);
      if (batch.from !== window.from || batch.to !== window.to) throw new RangeError('응답 구간이 적용된 조회 구간과 다릅니다');
      const verified = await verifyContext(context.data, equipmentId);
      const input: ReplayInput = { ...verified.input, batch };
      assertReplayInput(input);
      return { kind: 'ready', input, notices: verified.notices, trust: acc.trust, assessments: [...acc.assessments] };
    } catch (error) {
      return signal.aborted ? null : failure('danger', '데이터 오류', message(error), acc);
    }
  } catch (error) {
    return signal.aborted ? null : failure('danger', '불러오지 못했습니다', message(error), acc);
  }
}
