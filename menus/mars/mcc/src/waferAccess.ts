import type { ApiResponse, ColumnarRows } from '@ap/contracts';

export type WaferAccessState =
  | { readonly status: 'open'; readonly epoch: number }
  | {
      readonly status: 'refused';
      readonly response: ApiResponse<ColumnarRows>;
      readonly visitsOwed: boolean;
      readonly linksOwed: readonly string[];
      readonly linksSettled: readonly string[];
      readonly awaiting: boolean;
      readonly needsSummaryRefresh: boolean;
      readonly epoch: number;
    };
// The epoch never goes back, so a read asked before a refusal cannot answer for one asked after it.

export type WaferAccessEvent =
  | { readonly type: 'refuse-visits'; readonly response: ApiResponse<ColumnarRows> }
  | { readonly type: 'refuse-links'; readonly response: ApiResponse<ColumnarRows>; readonly askedKeys: readonly string[] }
  | { readonly type: 'retry' }
  | { readonly type: 'refresh' }
  | { readonly type: 'answer-visits'; readonly summaryKeys: readonly string[] }
  | { readonly type: 'fail-visits' }
  | { readonly type: 'answer-link'; readonly key: string; readonly summaryKeys: readonly string[] }
  | { readonly type: 'fail-link'; readonly key: string; readonly versionChanged: boolean; readonly summaryKeys: readonly string[] };

export const INITIAL_WAFER_ACCESS: WaferAccessState = { status: 'open', epoch: 0 };

function mergeKeys(existing: readonly string[], added: readonly string[]): readonly string[] {
  const seen = new Set(existing);
  const result = [...existing];
  for (const key of added) {
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

export function effectiveOwedLinks(linksOwed: readonly string[], summaryKeys: readonly string[]): readonly string[] {
  if (!linksOwed.length) return [];
  const present = new Set(summaryKeys);
  const remaining = linksOwed.filter(key => present.has(key));
  if (remaining.length > 0) return remaining;
  const first = summaryKeys[0];
  return first !== undefined ? [first] : [];
}

export function requiredWaferReads(
  state: WaferAccessState,
  summaryKeys: readonly string[],
): { readonly visits: boolean; readonly links: readonly string[] } {
  if (state.status === 'open') return { visits: false, links: [] };
  if (state.visitsOwed) return { visits: true, links: [] };
  return { visits: false, links: effectiveOwedLinks(state.linksOwed, summaryKeys) };
}

export function reduceWaferAccess(state: WaferAccessState, event: WaferAccessEvent): WaferAccessState {
  switch (event.type) {
    case 'refuse-visits': {
      const epoch = state.epoch + 1;
      const linksOwed = state.status === 'refused' ? state.linksOwed : [];
      return {
        status: 'refused',
        response: event.response,
        visitsOwed: true,
        linksOwed,
        linksSettled: [],
        awaiting: false,
        needsSummaryRefresh: false,
        epoch,
      };
    }

    case 'refuse-links': {
      const epoch = state.epoch + 1;
      const visitsOwed = state.status === 'refused' ? state.visitsOwed : false;
      const linksOwed = mergeKeys(state.status === 'refused' ? state.linksOwed : [], event.askedKeys);
      return {
        status: 'refused',
        response: event.response,
        visitsOwed,
        linksOwed,
        linksSettled: [],
        awaiting: false,
        needsSummaryRefresh: false,
        epoch,
      };
    }

    case 'retry': {
      if (state.status === 'open' || state.awaiting) return state;
      return {
        ...state,
        linksSettled: [],
        awaiting: true,
        needsSummaryRefresh: false,
        epoch: state.epoch + 1,
      };
    }

    case 'refresh': {
      if (state.status === 'open') return state;
      return {
        ...state,
        linksSettled: [],
        awaiting: true,
        needsSummaryRefresh: false,
        epoch: state.epoch + 1,
      };
    }

    case 'answer-visits': {
      if (state.status === 'open' || !state.visitsOwed) return state;
      if (state.linksOwed.length === 0) return { status: 'open', epoch: state.epoch };
      return {
        ...state,
        visitsOwed: false,
        linksSettled: [],
        awaiting: true,
        needsSummaryRefresh: false,
        epoch: state.epoch + 1,
      };
    }

    case 'fail-visits': {
      if (state.status === 'open' || !state.visitsOwed) return state;
      if (!state.awaiting) return state;
      return { ...state, awaiting: false };
    }

    case 'answer-link': {
      if (state.status === 'open' || state.visitsOwed) return state;
      const effective = effectiveOwedLinks(state.linksOwed, event.summaryKeys);
      if (!effective.includes(event.key)) return state;
      const nextSettled = state.linksSettled.includes(event.key)
        ? state.linksSettled
        : [...state.linksSettled, event.key];
      if (effective.length > 0 && effective.every(key => nextSettled.includes(key))) {
        return { status: 'open', epoch: state.epoch };
      }
      if (nextSettled === state.linksSettled) return state;
      return { ...state, linksSettled: nextSettled };
    }

    case 'fail-link': {
      if (state.status === 'open' || state.visitsOwed) return state;
      const effective = effectiveOwedLinks(state.linksOwed, event.summaryKeys);
      if (!effective.includes(event.key)) return state;
      const nextSettled = state.linksSettled.filter(key => key !== event.key);
      const nextNeedsRefresh = state.needsSummaryRefresh || event.versionChanged;
      if (!state.awaiting && nextNeedsRefresh === state.needsSummaryRefresh && nextSettled.length === state.linksSettled.length) {
        return state;
      }
      return {
        ...state,
        linksSettled: nextSettled,
        awaiting: false,
        needsSummaryRefresh: nextNeedsRefresh,
      };
    }
  }
}
