import type { ApiResponse, ColumnarRows } from '@ap/contracts';

export type WaferReadKind = 'visits' | 'links';

export type WaferAccessState =
  | { readonly status: 'open'; readonly epoch: number }
  | {
      readonly status: 'refused';
      readonly response: ApiResponse<ColumnarRows>;
      /** Whether `mcc.waferVisits` owes a success in the current epoch. */
      readonly visits: boolean;
      /** Whether `mcc.waferLinks` owes a success in the current epoch. */
      readonly links: boolean;
      readonly awaiting: boolean;
      readonly needsSummaryRefresh: boolean;
      readonly epoch: number;
    };
// The epoch never goes back, so a read asked before a refusal cannot answer for one asked after it.

export type WaferAccessEvent =
  | { readonly type: 'refuse'; readonly read: WaferReadKind; readonly response: ApiResponse<ColumnarRows> }
  | { readonly type: 'ask'; readonly kind: 'retry' | 'refresh' }
  | { readonly type: 'answer'; readonly read: WaferReadKind }
  | { readonly type: 'fail'; readonly read: WaferReadKind; readonly versionChanged: boolean; readonly pending?: boolean };

export const INITIAL_WAFER_ACCESS: WaferAccessState = { status: 'open', epoch: 0 };

export function reduceWaferAccess(state: WaferAccessState, event: WaferAccessEvent): WaferAccessState {
  switch (event.type) {
    case 'refuse': {
      const epoch = state.epoch + 1;
      const visits = (state.status === 'refused' ? state.visits : false) || event.read === 'visits';
      const links = (state.status === 'refused' ? state.links : false) || event.read === 'links';
      return {
        status: 'refused',
        response: event.response,
        visits,
        links,
        awaiting: false,
        needsSummaryRefresh: false,
        epoch,
      };
    }

    case 'ask': {
      if (state.status === 'open') return state;
      if (event.kind === 'retry' && state.awaiting) return state;
      return {
        ...state,
        awaiting: true,
        needsSummaryRefresh: false,
        epoch: state.epoch + 1,
      };
    }

    case 'answer': {
      if (state.status === 'open' || !state.awaiting) return state;
      if (event.read === 'visits') {
        if (!state.visits) return state;
        if (!state.links) return { status: 'open', epoch: state.epoch };
        return {
          ...state,
          visits: false,
          awaiting: true,
          needsSummaryRefresh: false,
          epoch: state.epoch + 1,
        };
      }
      if (state.visits || !state.links) return state;
      return { status: 'open', epoch: state.epoch };
    }

    case 'fail': {
      if (state.status === 'open') return state;
      if (event.read === 'visits') {
        if (!state.visits || !state.awaiting) return state;
        return { ...state, awaiting: false };
      }
      if (state.visits || !state.links) return state;
      const nextAwaiting = event.pending ? state.awaiting : false;
      const nextNeedsRefresh = state.needsSummaryRefresh || event.versionChanged;
      if (nextAwaiting === state.awaiting && nextNeedsRefresh === state.needsSummaryRefresh) return state;
      return {
        ...state,
        awaiting: nextAwaiting,
        needsSummaryRefresh: nextNeedsRefresh,
      };
    }
  }
}

export type WaferAccessRecovery = {
  readonly message: string;
  readonly busy: boolean;
  readonly retryLabel: string;
  readonly onRetry: () => void;
  readonly refreshLabel?: string;
  readonly onRefreshSummary?: () => void;
};

/** One shared recovery description for every refusal surface (timeline notice, highlight window, comparison). */
export function waferAccessRecovery(
  state: WaferAccessState,
  options: {
    readonly message: string;
    readonly retryLabel: string;
    readonly refreshLabel: string;
    readonly onRetry: () => void;
    readonly onRefreshSummary: () => void;
    readonly summaryRefreshing?: boolean;
  },
): WaferAccessRecovery | null {
  if (state.status !== 'refused') return null;
  const busy = state.awaiting || Boolean(options.summaryRefreshing);
  return {
    message: options.message,
    busy,
    retryLabel: options.retryLabel,
    onRetry: options.onRetry,
    ...(state.needsSummaryRefresh
      ? { refreshLabel: options.refreshLabel, onRefreshSummary: options.onRefreshSummary }
      : {}),
  };
}
