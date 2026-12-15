import { OutcomeView, useOutcomeLabel } from '@ap/components';
import { useActorLabels, useEndpointRefreshEpoch, useI18n, useMenuAction, useMenuFetch, useMenuQuery, usePeopleNames, usePlatform, useProtectedPlatformQuery, useScreenReadRetry } from '@ap/kernel';
import { defineEndpoint, isAnswered, isUuid, shortId, shortUuidsIn, type ApiResponse, type EndpointSpec, type Text } from '@ap/contracts';
import { vfText, type Action, type Params, type ProtectedLifecycleApi, type ReadState, type SharedLifecycleRead } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { actionNamed, endpointNamed, endpoints, roundLogEntryPreviewEndpoint, roundWorkspaceEndpoint } from '../endpoints';
import { lifecycleMessages } from '../messages';
import type { IssueApi, IssueRead } from './issue/issueApi';

export const lifecycleIds = { isUuid, shortId, shortUuidsIn };

// Lookup mirrors only; these are owned and implemented by log-knowledge, never contributed a second time.
const lookupEndpoints: Record<string, EndpointSpec<Params, unknown>> = Object.fromEntries(['vendors', 'processes'].map(name => [name, defineEndpoint<Params, unknown>({ id: `logKnowledge.${name}`, menuId: 'log-knowledge-catalog', permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { q: true, page: true, pageSize: true, sorting: true, filters: true } })]));

const previewSpec = defineEndpoint<Params, unknown>(roundLogEntryPreviewEndpoint);
const workspaceSpec = defineEndpoint<Params, unknown>(roundWorkspaceEndpoint);
// Request creation and item decisions bump the reads owned by their own menus.
const workspaceReads = [roundWorkspaceEndpoint.id, endpointNamed('requests').id, endpointNamed('vfReviewItems').id, endpointNamed('projectDetail').id];
const ROUND_EMPTY_TEXT: Partial<Record<string, Text>> = { rounds: lifecycleMessages.roundsEmpty, vfReviewItems: vfText.noSnapshot };
/** A read's outcome by its short SDK name, rendered in the reader's current language wherever the element is shown. */
function OutcomeName({ response }: { response: ApiResponse<unknown> }) { return useOutcomeLabel(response); }
function useReadInputs(name: string, params: Params, { projectModelsRoute = true } = {}) {
  const { pageParam, route } = usePlatform();
  const listRead = projectModelsRoute && name === 'models' && route?.menu.id === 'log-models' && !pageParam('register');
  const rawModelId = listRead ? pageParam('modelId') : null;
  const modelId = rawModelId && isUuid(rawModelId) ? rawModelId.toLowerCase() : rawModelId;
  const projected = listRead ? { ...params, filters: [
    ...((params.filters ?? []) as { id: string; op: string; value?: string[] }[]).map(f => f.id === 'processes' && f.value?.includes('none') ? { id: 'processes', op: 'isEmpty' } : f),
    ...(modelId ? [{ id: 'id', op: 'in', value: [modelId] }] : []),
  ] } : params;
  const workspace = name === 'roundWorkspace';
  const spec = endpoints[name] ?? lookupEndpoints[name] ?? (workspace ? workspaceSpec : undefined) ?? (name === 'roundLogEntryPreview' ? previewSpec : undefined);
  if (!spec) throw new Error(`Unknown lifecycle read: ${name}`);
  return { route, projected, spec, workspace };
}

const sharedLookups: Record<SharedLifecycleRead, true> = { vendors: true, processes: true, queueStatus: true, opinionScale: true };

function useSharedRead<T>(name: SharedLifecycleRead, params: Params, enabled = true): ReadState<T> {
  if (!Object.hasOwn(sharedLookups, name)) throw new Error(`Unknown shared lifecycle read: ${name}`);
  const { spec, projected } = useReadInputs(name, params);
  const query = useMenuQuery(spec, projected, { enabled });
  return presentRead(enabled ? query.response as ApiResponse<T> | null : null, enabled ? query.completedAt : null,
    useScreenReadRetry(query.refetch, enabled && query.status !== 'idle'));
}

function presentRead<T>(response: ApiResponse<T> | null, completedAt: number | null, retry: () => void, emptyText?: string): ReadState<T> {
  const answered = response !== null && isAnswered(response.outcome);
  const renderNotice = response && (!answered || (emptyText && response.outcome === 'empty'))
    ? (onRetry: () => void) => <OutcomeView response={response} onRetry={onRetry} emptyText={emptyText} compact>{() => null}</OutcomeView>
    : undefined;
  const notice = renderNotice?.(retry);
  return {
    status: response ? answered ? 'done' : 'error' : 'loading',
    completedAt, data: answered ? response.data : null, denied: response?.outcome === 'forbidden',
    code: response && !answered ? response.message : undefined,
    notice, ...(renderNotice ? { renderNotice } : {}), noticeLabel: notice && response ? <OutcomeName response={response} /> : undefined, retry,
  };
}

function useProtectedRead<T>(
  name: string, params: Params, enabled = true, readKey?: string, refreshIds?: readonly string[],
): IssueRead<T> & { protection: NonNullable<ReadState<T>['protection']> } {
  const { route, spec, projected, workspace } = useReadInputs(name, params, { projectModelsRoute: readKey === undefined });
  const { lang } = useI18n();
  const { fetch, ready } = useMenuFetch(spec);
  const refreshEpoch = useEndpointRefreshEpoch(refreshIds ?? (workspace ? workspaceReads : [spec.id]));
  const admitted = enabled && ready;
  const pageInputs = [spec.id, projected, readKey];
  const query = useProtectedPlatformQuery(signal => fetch(projected, signal), {
    enabled: admitted, pageInputs, refreshEpoch,
  });
  const retry = useScreenReadRetry(query.refetch, admitted);
  const response = admitted ? query.response as ApiResponse<T> | null : null;
  const emptyText = route?.menu.id === 'log-model-round' ? ROUND_EMPTY_TEXT[name]?.[lang] : undefined;
  const read = presentRead(response, query.completedAt, retry, emptyText);
  let outcome: NonNullable<ReadState<T>['protection']>['outcome'] = 'pending';
  if (response) {
    if (response.outcome === 'ok') outcome = 'answered';
    else if (response.outcome === 'empty') outcome = 'empty';
    else if (response.outcome === 'forbidden' || response.message === 'http_404' || response.message === 'not_found'
      || response.outcome === 'too_large' || response.recovery?.retryable === false) outcome = 'lost';
    else outcome = 'blocked';
  } else if (query.cancelled) {
    outcome = 'blocked';
    read.status = 'error';
  }
  return {
    ...read, response, refreshing: admitted && outcome === 'pending',
    protection: { key: JSON.stringify(pageInputs), gateClosed: enabled && !ready, outcome, refreshEpoch },
  };
}

function useAction(name: string): Action {
  return useMenuAction(actionNamed(name));
}
// People's labels join the page's one lookup (`PeopleNamesScope` below), so a screen asks for its names once, not per row.
export const protectedLifecycleApi = {
  useRead: useProtectedRead, useSharedRead, useAction, useActorLabels, useActorNames: usePeopleNames,
} satisfies ProtectedLifecycleApi & IssueApi;
const adapterEpochs = new WeakMap<object, number>();
let nextAdapterEpoch = 1;
export function adapterEpoch(adapter: object): number {
  let id = adapterEpochs.get(adapter);
  if (id === undefined) { id = nextAdapterEpoch++; adapterEpochs.set(adapter, id); }
  return id;
}
