import { useContext } from 'react';
import type { ActionResponse, ApiResponse } from '@ap/contracts';
import { useHostPlatformSelector } from '../platform/subscriptions';
import type { HostPlatform } from '../platform/types';
import { LentPanelQueryContext } from './lent-panel-context';

/**
 * Loaded pages whose stale answer went out, by the refresh counters of their `PlatformProvider`: made once per provider and shared with
 * every screen under it. The adapter is no key, because a read-only preview copies it.
 */
const reported = new WeakSet<HostPlatform['refreshEpochs']>();

/**
 * Sends one client-error report when the server says this page was built with other menu declarations than it holds
 * (`http-adapter-contract.md` §8). A page of many queries gets that answer to each of them, and one row says it all.
 */
export function reportStaleDeclarations(response: ApiResponse<unknown> | ActionResponse<unknown>, { refreshEpochs, reportShellError }: Pick<HostPlatform, 'refreshEpochs' | 'reportShellError'>, onScreen: boolean): void {
  if (response.outcome !== 'error' || response.message?.split(':', 1)[0] !== 'declarations_stale' || reported.has(refreshEpochs)) return;
  // A report names the screen: without one nothing is sent, and the next stale answer still may.
  if (!onScreen) return;
  reported.add(refreshEpochs);
  const error = new Error();
  error.name = 'declarations_stale';
  reportShellError(error);
}

/** A read its caller runs through the adapter, outside `menuRequest`: its stale answer is reported too. */
export function useReportedRead<T>(run: (signal: AbortSignal) => Promise<ApiResponse<T>>): (signal: AbortSignal) => Promise<ApiResponse<T>> {
  const inputs = useHostPlatformSelector(({ refreshEpochs, reportShellError, route }) => ({ refreshEpochs, reportShellError, route }), 'shallow');
  const lent = useContext(LentPanelQueryContext) !== null;
  return async signal => {
    const response = await run(signal);
    reportStaleDeclarations(response, inputs, inputs.route !== null || lent);
    return response;
  };
}
