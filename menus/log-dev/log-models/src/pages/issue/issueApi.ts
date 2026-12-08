import type { Params, ReadState } from '@ap/feature-screens/operator-screens/log-lifecycle';

/** The lifecycle host's read hook, as the item detail uses it (the SDK `useCursorWalk` pages through it). */
export type IssueApi = {
  useRead<T>(name: string, params: Params, enabled?: boolean, readKey?: string): ReadState<T>;
};
