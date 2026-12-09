import type { ApiResponse } from '@ap/contracts';
import type { Params, ReadState } from '@ap/feature-screens/operator-screens/log-lifecycle';

export type IssueRead<T> = ReadState<T> & { response?: ApiResponse<T> | null };

/** The lifecycle host's read hook, as the item detail uses it (the SDK `useCursorWalk` pages through it). */
export type IssueApi = {
  useRead<T>(name: string, params: Params, enabled?: boolean, readKey?: string): IssueRead<T>;
};
