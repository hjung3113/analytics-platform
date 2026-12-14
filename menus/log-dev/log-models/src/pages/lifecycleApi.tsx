import { useCallback, useState } from 'react';
import { OutcomeView, useOutcomeLabel } from '@ap/components';
import { useActorLabels, useEndpointRefreshEpoch, useI18n, useMenuAction, useMenuFetch, useMenuQuery, usePeopleNames, usePlatform, usePlatformQuery, useScreenReadRetry } from '@ap/kernel';
import { defineEndpoint, isAnswered, isUuid, shortId, shortUuidsIn, type ApiResponse, type EndpointSpec, type Text } from '@ap/contracts';
import { vfText, type Action, type LifecycleApi, type Params } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { actionNamed, endpointNamed, endpoints, roundLogEntryPreviewEndpoint, roundWorkspaceEndpoint } from '../endpoints';
import { lifecycleMessages } from '../messages';
import type { IssueApi, IssueRead } from './issue/issueApi';

export const lifecycleIds = { isUuid, shortId, shortUuidsIn };

// Lookup mirrors only; these are owned and implemented by log-knowledge, never contributed a second time.
const lookupEndpoints: Record<string, EndpointSpec<Params, unknown>> = Object.fromEntries(['vendors', 'processes'].map(name => [name, defineEndpoint<Params, unknown>({ id: `logKnowledge.${name}`, menuId: 'log-knowledge-catalog', permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { q: true, page: true, pageSize: true, sorting: true, filters: true } })]));

/** Source excerpts/evidence states and human validation records (#1808 N3: issue bodies, activity, Round discussion, titles). */
const PROTECTED_READS = new Set(['roundLogEntryPreview', 'excerpt', 'evidenceStates', 'diagnostics', 'diagnosticItem', 'validationIssues', 'validationIssueDetail', 'validationIssueActivity', 'roundDiscussion', 'vfReviewItems']);
const previewSpec = defineEndpoint<Params, unknown>(roundLogEntryPreviewEndpoint);
const workspaceSpec = defineEndpoint<Params, unknown>(roundWorkspaceEndpoint);
// Request creation and item decisions bump the reads owned by their own menus.
const workspaceReads = [roundWorkspaceEndpoint.id, endpointNamed('requests').id, endpointNamed('vfReviewItems').id, endpointNamed('projectDetail').id];
const ROUND_EMPTY_TEXT: Partial<Record<string, Text>> = { rounds: lifecycleMessages.roundsEmpty, vfReviewItems: vfText.noSnapshot };
/** A read's outcome by its short SDK name, rendered in the reader's current language wherever the element is shown. */
function OutcomeName({ response }: { response: ApiResponse<unknown> }) { return useOutcomeLabel(response); }
function useRead<T>(name: string, params: Params, enabled = true, readKey?: string): IssueRead<T> {
  const { pageParam, route } = usePlatform();
  const { lang } = useI18n();
  const listRead = name === 'models' && route?.menu.id === 'log-models' && !pageParam('register');
  const modelId = listRead ? pageParam('modelId') : null;
  const projected = listRead ? { ...params, filters: [
    ...((params.filters ?? []) as { id: string; op: string; value?: string[] }[]).map(f => f.id === 'processes' && f.value?.includes('none') ? { id: 'processes', op: 'isEmpty' } : f),
    ...(modelId ? [{ id: 'id', op: 'in', value: [modelId] }] : []),
  ] } : params;
  const workspace = name === 'roundWorkspace';
  const spec = endpoints[name] ?? lookupEndpoints[name] ?? (workspace ? workspaceSpec : undefined) ?? (name === 'roundLogEntryPreview' ? previewSpec : undefined);
  if (!spec) throw new Error(`Unknown lifecycle read: ${name}`);
  // Protected reads run on a per-instance query (the #1815 A3 mechanism): each mount (drawer open, page, list), endpoint
  // refresh epoch (#3477) and retry keys a new query instance so a cached body never outlives a close, invalidation or
  // revoked right — including when a refetch pauses offline (TanStack keeps `data` with `fetchStatus: 'paused'`).
  // Every other read stays on the shared menu query.
  const gated = workspace || PROTECTED_READS.has(name) || readKey !== undefined;
  const shared = useMenuQuery(spec, projected, { enabled: enabled && !gated });
  const { ready, fetch } = useMenuFetch(spec);
  const watched = gated ? [spec.id] : [];
  const epoch = useEndpointRefreshEpoch(workspace ? workspaceReads : watched);
  const [retryCount, setRetryCount] = useState(0);
  const retryOwn = useCallback(() => setRetryCount(count => count + 1), []);
  const own = usePlatformQuery(signal => fetch(projected, signal), { pageInputs: [spec.id, projected, epoch, retryCount, readKey], enabled: enabled && gated && ready });
  const query = gated ? own : shared;
  // Within one instance a re-read (retry, write refresh) never shows the prior answer either: a revoked right must not re-show it.
  // A closed read gate (Scope revalidation, drill gap, period change; contract §19) hides it too: the disabled query keeps
  // the answer it accepted, so the gate decides here, as `classifyProtectedCursorRead` does for the cursor lists (#3565).
  const response = (gated && (!enabled || !ready || query.status === 'refreshing') ? null : query.response) as ApiResponse<T> | null;
  const answered = response ? isAnswered(response.outcome) : false;
  const retry = gated ? retryOwn : query.refetch;
  const retryFromNotice = useScreenReadRetry(retry, enabled && (gated ? ready : query.status !== 'idle'));
  // The Round header and VF panel also surface answered empty outcomes at their read sites.
  const emptyText = route?.menu.id === 'log-model-round' ? ROUND_EMPTY_TEXT[name]?.[lang] : undefined;
  const notice = response && (!answered || (emptyText && response.outcome === 'empty'))
    ? <OutcomeView response={response} onRetry={retryFromNotice} emptyText={emptyText} compact>{() => null}</OutcomeView> : undefined;
  return { response, refreshing: enabled && ready && (workspace ? !response : query.status === 'refreshing'), status: response ? answered ? 'done' : 'error' : 'loading', completedAt: gated && !response ? null : query.completedAt, data: response?.data ?? null, denied: response?.outcome === 'forbidden', code: response && !answered ? response.message : undefined, notice, noticeLabel: notice && response ? <OutcomeName response={response} /> : undefined, retry };
}
function useAction(name: string): Action {
  return useMenuAction(actionNamed(name));
}
// People's labels join the page's one lookup (`PeopleNamesScope` below), so a screen asks for its names once, not per row.
export const lifecycleApi: LifecycleApi & IssueApi = { useRead, useAction, useActorLabels, useActorNames: usePeopleNames };
const adapterEpochs = new WeakMap<object, number>();
let nextAdapterEpoch = 1;
export function adapterEpoch(adapter: object): number {
  let id = adapterEpochs.get(adapter);
  if (id === undefined) { id = nextAdapterEpoch++; adapterEpochs.set(adapter, id); }
  return id;
}
