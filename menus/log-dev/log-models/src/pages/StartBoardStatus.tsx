import type { ReactNode } from 'react';
import { formatNumber, isUuid, type EndpointSpec } from '@ap/contracts';
import { isClosedProjectStage, STAGE_TEXT, STATE_TEXT, type Model } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { useI18n, useMenuQuery, useProtectedCursorList, type MenuQueryState } from '@ap/kernel';
import { StatusBadge } from '@ap/ui';
import { endpointNamed } from '../endpoints';
import { startBoardText as text } from '../messages';
import { startBoardReviewSource, type StartBoardReviewSource } from '../start-board-review-slot';

type ModelPage = { rows: Model[]; total: number };
type ModelParams = Record<string, unknown>;
export type ModelsQuery = MenuQueryState<ModelParams, ModelPage>;
export const models = endpointNamed('models') as EndpointSpec<ModelParams, ModelPage>;
export const MODEL_PICKER_PAGE_SIZE = 10;

export function visibleRoundValidation(model: Model) {
  return model.project?.latestRound && Object.hasOwn(STATE_TEXT, model.validation) ? STATE_TEXT[model.validation] : undefined;
}

export function modelPickerParams({ q, index }: { q: string; index: number }, { upload }: { upload: boolean }): ModelParams {
  return {
    q: q || null, page: index, pageSize: MODEL_PICKER_PAGE_SIZE,
    ...(upload ? { includeClosedProjects: false, filters: [{ id: 'stage', op: 'isNotEmpty' }] } : {}),
  };
}

function StatusArea({ children }: { children: ReactNode }) {
  return <div role="status" className="border-t border-border-subtle pt-2 t-caption text-text-secondary">{children}</div>;
}

function SummaryRow({ name, roundSeq, badge, additional }: { name: string; roundSeq?: number; badge: string; additional: number }) {
  const { tx, lang } = useI18n();
  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
    <strong className="min-w-0 break-words">{name}</strong>
    {roundSeq !== undefined && <span>{tx(text.round(formatNumber(roundSeq, lang)))}</span>}
    <StatusBadge tone="neutral">{badge}</StatusBadge>
    {additional > 0 && <span>{tx(text.more(formatNumber(additional, lang)))}</span>}
  </div>;
}

export function BoardProjectStatus({ query }: { query: ModelsQuery }) {
  const { tx } = useI18n();
  const response = query.response;
  const data = response?.outcome === 'ok' ? response.data : null;
  const model = data?.rows.find(row => row.project && !isClosedProjectStage(row.project.stage));
  let content: ReactNode;
  if (query.status !== 'done') {
    content = tx(text.statusLoading);
  } else if (response?.outcome === 'empty' || data?.total === 0) {
    content = <><p>{tx(text.noProjects)}</p><p>{tx(text.noProjectsNext)}</p></>;
  } else if (model?.project && data) {
    const { stage, latestRound } = model.project;
    const validation = visibleRoundValidation(model);
    const badge = [Object.hasOwn(STAGE_TEXT, stage) && tx(STAGE_TEXT[stage]),
      validation && tx(validation)].filter(Boolean).join(' · ');
    content = <SummaryRow name={model.name} roundSeq={latestRound?.seq} badge={badge} additional={data.total - 1} />;
  } else {
    content = tx(text.statusError);
  }
  return <StatusArea>{content}</StatusArea>;
}

export function BoardReviewStatus() {
  const { tx } = useI18n();
  const source = startBoardReviewSource();
  return <StatusArea>{source ? <ReviewSummary source={source} /> : tx(text.statusError)}</StatusArea>;
}

function ReviewSummary({ source }: { source: StartBoardReviewSource }) {
  const { tx } = useI18n();
  const list = useProtectedCursorList(source.endpoint, {
    stacks: ['queue'],
    empty: { rows: [], total: 0 },
    alsoInvalidatedBy: source.alsoInvalidatedBy,
    params: () => ({ order: 'oldest', limit: 1 }),
  });
  const row = list.status === 'answered' ? list.data.rows[0] : undefined;
  // The queue supplies a model code. Look up its name with the exact catalog ID.
  const modelId = row && isUuid(row.modelId) ? row.modelId : null;
  const modelQuery = useMenuQuery(models, {
    page: 0, pageSize: 1, filters: [{ id: 'id', op: 'in', value: [modelId] }],
  }, { enabled: modelId !== null });
  const model = modelQuery.response?.outcome === 'ok' ? modelQuery.response.data?.rows.find(model => model.id === modelId) : undefined;
  const waiting = row && source.waitingText(row.waitingReason);
  if (list.status === 'loading' || list.status === 'idle' || (modelId && modelQuery.status !== 'done')) {
    return tx(text.statusLoading);
  }
  if (list.status === 'answered' && list.data.total === 0) {
    return <><p>{tx(text.noReviews)}</p><p>{tx(text.noReviewsNext)}</p></>;
  }
  if (list.status === 'answered' && row && model && waiting) {
    return <SummaryRow name={model.name} roundSeq={row.roundSeq} badge={tx(waiting)} additional={list.data.total - 1} />;
  }
  return tx(text.statusError);
}
