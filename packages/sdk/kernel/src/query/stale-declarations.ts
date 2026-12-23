import type { ActionResponse, ApiResponse, PlatformAdapter } from '@ap/contracts';
import type { HostPlatform } from '../platform/types';

/** Adapters whose stale answer went out. The host makes one adapter per loaded page, so this is once per page. */
const reported = new WeakSet<PlatformAdapter>();

/**
 * Sends one client-error report when the server says this page was built with other menu declarations than it holds
 * (`http-adapter-contract.md` §8). A page of many queries gets that answer to each of them, and one row says it all.
 */
export function reportStaleDeclarations(response: ApiResponse<unknown> | ActionResponse<unknown>, { adapter, reportShellError }: Pick<HostPlatform, 'adapter' | 'reportShellError'>, onScreen: boolean): void {
  if (response.outcome !== 'error' || response.message?.split(':', 1)[0] !== 'declarations_stale' || reported.has(adapter)) return;
  // A report names the screen: without one nothing is sent, and the next stale answer still may.
  if (!onScreen) return;
  reported.add(adapter);
  const error = new Error();
  error.name = 'declarations_stale';
  reportShellError(error);
}
