import {
  RereadFailedNotice,
  type RereadFailure,
} from '../../../components/RereadFailedNotice';
import { useMeBridge } from '../../../lib/api/me';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { COVERAGE_METRIC_LABELS } from '../../../lib/copy/coverage';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { CLUSTER_SUGGESTION_COPY as SUGGESTIONS } from '../../../lib/copy/voc-cluster';
import {
  WORKSPACE_SETTINGS_COVERAGE_COPY,
  WORKSPACE_SETTINGS_SELF_APPROVAL_COPY,
  coverageBandFieldLabel,
} from '../../../lib/copy/workspace-settings';
import { useHostSeam } from '../../../lib/host/host-seam';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import {
  clusterSuggestionActorContext,
  useClusterSuggestions,
} from '../../voc-cluster/hooks/useClusterSuggestions';

import {
  Button,
  Callout,
  Input,
  PageShell,
  PanelSectionTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ap/ui';
import { AlertTriangle, Check, LockKeyhole } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import {
  COVERAGE_METRIC_IDS,
  type CoverageMetricId,
  type CoverageThresholdPair,
  type CoverageThresholdPairPatch,
  type CoverageThresholds,
  type CoverageThresholdsPatch,
} from '@ap/feature-shared';

import {
  type PermissionSelfApproval,
  type UpdateWorkspaceSettings,
  type WorkspaceSettings,
  useUpdateWorkspaceSettings,
  useWorkspaceSettings,
} from './use-workspace-settings.js';

type EditableKey = keyof WorkspaceSettings;
type BandField = 'good_min_percent' | 'warn_min_percent';
type CoverageEdits = Partial<Record<CoverageMetricId, Partial<Record<BandField, string>>>>;
type CoverageMetricError = 'range' | 'order';

interface SettingsEdits {
  permission_self_approval?: PermissionSelfApproval;
  survey_anonymity_threshold?: string;
  voc_cluster_suggestions_enabled?: boolean;
  coverage_thresholds?: CoverageEdits;
}

interface SavedOverlay {
  edits: SettingsEdits;
  fromReadCount: number;
}

interface FormState {
  edits: SettingsEdits;
  submitted: SettingsEdits | null;
  saved: SavedOverlay | null;
  editing: EditableKey | CoverageMetricId | null;
}

interface LockedSetting {
  label: string;
  description: string;
  value: string;
  valueTone?: 'red';
}

const lockedPermissionSettings: LockedSetting[] = [
  {
    label: '시스템 간 연결',
    description:
      '다른 시스템의 항목을 참조하거나 연결할 수 있는지 결정합니다. 접근할 수 없는 항목에는 차단 안내가 표시됩니다.',
    value: '차단 (요청만 가능)',
  },
  {
    label: '권한 요청 재신청 기간',
    description:
      '명시 거부 이후 재요청을 허용하는 기간입니다. 0이면 정책 갱신 전까지 재요청할 수 없습니다.',
    value: '0일',
  },
];

const lockedSurveySettings: LockedSetting[] = [
  {
    label: '설문 응답 → VOC',
    description:
      '설문 응답을 VOC로 자동 변환하는 것은 정책으로 금지됩니다. Finding 생성, 근거 연결, Task 요청, 기존 VOC에 근거 연결만 허용됩니다.',
    value: '금지',
    valueTone: 'red',
  },
];

const lockedScopeSettings: LockedSetting[] = [
  {
    label: '개발자의 기본 시스템 범위',
    description: WORKSPACE_SETTINGS_SELF_APPROVAL_COPY.developerDefaultScope,
    value: '내 담당 시스템만',
  },
  {
    label: 'all = 전체',
    description: WORKSPACE_SETTINGS_SELF_APPROVAL_COPY.allScope,
    value: '관리자만',
  },
];

const subtitle =
  '권한 정책 · 익명성 임계값 · 시스템 간 연결 정책 등 플랫폼 전역 동작을 정하는 설정입니다.';

const settingLabels: Record<EditableKey, string> = {
  voc_cluster_suggestions_enabled: SUGGESTIONS.optInLabel,
  coverage_thresholds: WORKSPACE_SETTINGS_COVERAGE_COPY.sectionTitle,
  permission_self_approval: '권한 요청 직접 승인',
  survey_anonymity_threshold: '익명성 임계값',
};

// Band inputs keep the raw string while editing (#1087 UX); a cleared field
// parses as invalid instead of writing Number('') = 0 back into the draft.
function parseBandPercent(raw: string): number | null {
  if (raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null;
}

function parseAnonymityThreshold(raw: string): number | null {
  if (raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 5 && parsed <= 50 ? parsed : null;
}

function buildPatch(server: WorkspaceSettings, edits: SettingsEdits): UpdateWorkspaceSettings {
  const patch: UpdateWorkspaceSettings = {};
  if (
    edits.voc_cluster_suggestions_enabled !== undefined &&
    edits.voc_cluster_suggestions_enabled !== server.voc_cluster_suggestions_enabled
  ) {
    patch.voc_cluster_suggestions_enabled = edits.voc_cluster_suggestions_enabled;
  }
  if (
    edits.permission_self_approval !== undefined &&
    edits.permission_self_approval !== server.permission_self_approval
  ) {
    patch.permission_self_approval = edits.permission_self_approval;
  }
  if (edits.survey_anonymity_threshold !== undefined) {
    const parsed = parseAnonymityThreshold(edits.survey_anonymity_threshold);
    if (parsed !== null && parsed !== server.survey_anonymity_threshold) {
      patch.survey_anonymity_threshold = parsed;
    }
  }
  const coverage: CoverageThresholdsPatch = {};
  for (const metric of COVERAGE_METRIC_IDS) {
    const metricEdits = edits.coverage_thresholds?.[metric];
    if (!metricEdits) continue;
    const serverPair = server.coverage_thresholds[metric];
    const pairPatch: CoverageThresholdPairPatch = {};
    if (metricEdits.good_min_percent !== undefined) {
      const good = parseBandPercent(metricEdits.good_min_percent);
      if (good !== null && good !== serverPair.good_min_percent) {
        pairPatch.good_min_percent = good;
      }
    }
    if (metricEdits.warn_min_percent !== undefined) {
      const warn = parseBandPercent(metricEdits.warn_min_percent);
      if (warn !== null && warn !== serverPair.warn_min_percent) {
        pairPatch.warn_min_percent = warn;
      }
    }
    if (Object.keys(pairPatch).length > 0) {
      coverage[metric] = pairPatch;
    }
  }
  if (Object.keys(coverage).length > 0) {
    patch.coverage_thresholds = coverage;
  }
  return patch;
}

function isCoverageMetricDirty(
  server: CoverageThresholds,
  edits: CoverageEdits | undefined,
  submitted: CoverageEdits | undefined,
  metric: CoverageMetricId,
): boolean {
  if (submitted?.[metric] !== undefined) return true;
  const metricEdits = edits?.[metric];
  if (!metricEdits) return false;
  const serverPair = server[metric];
  const goodDirty =
    metricEdits.good_min_percent !== undefined &&
    parseBandPercent(metricEdits.good_min_percent) !== serverPair.good_min_percent;
  const warnDirty =
    metricEdits.warn_min_percent !== undefined &&
    parseBandPercent(metricEdits.warn_min_percent) !== serverPair.warn_min_percent;
  return goodDirty || warnDirty;
}

function getCoverageMetricError(
  server: CoverageThresholds,
  edits: CoverageEdits | undefined,
  metric: CoverageMetricId,
): CoverageMetricError | null {
  const serverPair = server[metric];
  const metricEdits = edits?.[metric];
  const good = parseBandPercent(metricEdits?.good_min_percent ?? String(serverPair.good_min_percent));
  const warn = parseBandPercent(metricEdits?.warn_min_percent ?? String(serverPair.warn_min_percent));
  if (good === null || warn === null) return 'range';
  if (warn >= good) return 'order';
  return null;
}

function mergeEdits(base: SettingsEdits | null, overlay: SettingsEdits): SettingsEdits {
  if (!base) return overlay;
  const next: SettingsEdits = {};
  const suggestions =
    overlay.voc_cluster_suggestions_enabled !== undefined
      ? overlay.voc_cluster_suggestions_enabled
      : base.voc_cluster_suggestions_enabled;
  if (suggestions !== undefined) next.voc_cluster_suggestions_enabled = suggestions;
  const selfApproval = overlay.permission_self_approval ?? base.permission_self_approval;
  if (selfApproval !== undefined) next.permission_self_approval = selfApproval;
  const anonymity = overlay.survey_anonymity_threshold ?? base.survey_anonymity_threshold;
  if (anonymity !== undefined) next.survey_anonymity_threshold = anonymity;
  if (base.coverage_thresholds || overlay.coverage_thresholds) {
    const nextCoverage: CoverageEdits = {};
    for (const metric of COVERAGE_METRIC_IDS) {
      const baseMetric = base.coverage_thresholds?.[metric];
      const overlayMetric = overlay.coverage_thresholds?.[metric];
      if (!baseMetric && !overlayMetric) continue;
      const mergedMetric: Partial<Record<BandField, string>> = {};
      const good = overlayMetric?.good_min_percent ?? baseMetric?.good_min_percent;
      const warn = overlayMetric?.warn_min_percent ?? baseMetric?.warn_min_percent;
      if (good !== undefined) mergedMetric.good_min_percent = good;
      if (warn !== undefined) mergedMetric.warn_min_percent = warn;
      if (Object.keys(mergedMetric).length > 0) nextCoverage[metric] = mergedMetric;
    }
    if (Object.keys(nextCoverage).length > 0) next.coverage_thresholds = nextCoverage;
  }
  return next;
}

function pruneMatchingEdits(edits: SettingsEdits, server: WorkspaceSettings): SettingsEdits {
  const next: SettingsEdits = {};
  if (
    edits.voc_cluster_suggestions_enabled !== undefined &&
    edits.voc_cluster_suggestions_enabled !== server.voc_cluster_suggestions_enabled
  ) {
    next.voc_cluster_suggestions_enabled = edits.voc_cluster_suggestions_enabled;
  }
  if (
    edits.permission_self_approval !== undefined &&
    edits.permission_self_approval !== server.permission_self_approval
  ) {
    next.permission_self_approval = edits.permission_self_approval;
  }
  if (
    edits.survey_anonymity_threshold !== undefined &&
    parseAnonymityThreshold(edits.survey_anonymity_threshold) !== server.survey_anonymity_threshold
  ) {
    next.survey_anonymity_threshold = edits.survey_anonymity_threshold;
  }
  if (edits.coverage_thresholds) {
    const nextCoverage: CoverageEdits = {};
    for (const metric of COVERAGE_METRIC_IDS) {
      const curMetric = edits.coverage_thresholds[metric];
      if (!curMetric) continue;
      const serverPair = server.coverage_thresholds[metric];
      const remaining: Partial<Record<BandField, string>> = {};
      if (
        curMetric.good_min_percent !== undefined &&
        parseBandPercent(curMetric.good_min_percent) !== serverPair.good_min_percent
      ) {
        remaining.good_min_percent = curMetric.good_min_percent;
      }
      if (
        curMetric.warn_min_percent !== undefined &&
        parseBandPercent(curMetric.warn_min_percent) !== serverPair.warn_min_percent
      ) {
        remaining.warn_min_percent = curMetric.warn_min_percent;
      }
      if (Object.keys(remaining).length > 0) {
        nextCoverage[metric] = remaining;
      }
    }
    if (Object.keys(nextCoverage).length > 0) {
      next.coverage_thresholds = nextCoverage;
    }
  }
  return next;
}

function applySavedEdits(
  server: WorkspaceSettings,
  saved: SettingsEdits | null,
): WorkspaceSettings {
  if (!saved) return server;
  const anonymity =
    saved.survey_anonymity_threshold !== undefined
      ? (parseAnonymityThreshold(saved.survey_anonymity_threshold) ??
        server.survey_anonymity_threshold)
      : server.survey_anonymity_threshold;
  let coverage = server.coverage_thresholds;
  if (saved.coverage_thresholds) {
    const nextCoverage: CoverageThresholds = { ...server.coverage_thresholds };
    for (const metric of COVERAGE_METRIC_IDS) {
      const savedMetric = saved.coverage_thresholds[metric];
      if (!savedMetric) continue;
      const serverPair = server.coverage_thresholds[metric];
      nextCoverage[metric] = {
        good_min_percent:
          savedMetric.good_min_percent !== undefined
            ? (parseBandPercent(savedMetric.good_min_percent) ?? serverPair.good_min_percent)
            : serverPair.good_min_percent,
        warn_min_percent:
          savedMetric.warn_min_percent !== undefined
            ? (parseBandPercent(savedMetric.warn_min_percent) ?? serverPair.warn_min_percent)
            : serverPair.warn_min_percent,
      };
    }
    coverage = nextCoverage;
  }
  return {
    voc_cluster_suggestions_enabled:
      saved.voc_cluster_suggestions_enabled ?? server.voc_cluster_suggestions_enabled,
    permission_self_approval: saved.permission_self_approval ?? server.permission_self_approval,
    survey_anonymity_threshold: anonymity,
    coverage_thresholds: coverage,
  };
}

function hasEditFor(edits: SettingsEdits, target: EditableKey | CoverageMetricId): boolean {
  if ((COVERAGE_METRIC_IDS as readonly string[]).includes(target)) {
    return edits.coverage_thresholds?.[target as CoverageMetricId] !== undefined;
  }
  return edits[target as EditableKey] !== undefined;
}

export function WorkspaceSettingsScreen({ section }: { section?: string | null }) {
  const settingsQuery = useWorkspaceSettings();
  const { hostOwnsTitle } = useHostSeam();
  const screenRef = useRef<HTMLDivElement | null>(null);
  const refused = settingsQuery.isError && withdrawsRecord(settingsQuery.error);
  const rereadFailed = settingsQuery.data !== undefined && settingsQuery.isError && !refused;
  const [readTracker, setReadTracker] = useState({
    fetching: settingsQuery.isFetching,
    data: settingsQuery.data,
    updatedAt: settingsQuery.dataUpdatedAt,
    seq: settingsQuery.data !== undefined ? 1 : 0,
  });
  if (
    readTracker.fetching !== settingsQuery.isFetching ||
    readTracker.data !== settingsQuery.data ||
    readTracker.updatedAt !== settingsQuery.dataUpdatedAt
  ) {
    const fetchSucceeded =
      readTracker.fetching && !settingsQuery.isFetching && settingsQuery.isSuccess;
    const dataChanged =
      settingsQuery.data !== undefined &&
      (readTracker.data !== settingsQuery.data ||
        readTracker.updatedAt !== settingsQuery.dataUpdatedAt);
    setReadTracker({
      fetching: settingsQuery.isFetching,
      data: settingsQuery.data,
      updatedAt: settingsQuery.dataUpdatedAt,
      seq: fetchSucceeded || dataChanged ? readTracker.seq + 1 : readTracker.seq,
    });
  }
  const rereadFailureState: RereadFailure | null = rereadFailed
    ? {
        count: settingsQuery.errorUpdateCount,
        retrying: settingsQuery.isFetching,
        onRetry: () => {
          void settingsQuery.refetch();
        },
      }
    : null;

  return (
    <PageShell {...(hostOwnsTitle ? {} : { header: { title: '플랫폼 설정', subtitle } })}>
      {settingsQuery.isPending ? (
        <p className="text-sm text-text-muted" data-testid="workspace-settings-loading">
          불러오는 중…
        </p>
      ) : refused || !settingsQuery.data ? (
        <div className="flex items-center gap-2">
          <p className="text-sm text-accent-danger" data-testid="workspace-settings-error">
            플랫폼 설정을 불러오지 못했습니다.
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void settingsQuery.refetch()}
          >
            다시 시도
          </Button>
        </div>
      ) : (
        <div ref={screenRef} tabIndex={-1} className="outline-none">
          {rereadFailureState && (
            <RereadFailedNotice
              failure={rereadFailureState}
              detailRef={screenRef}
              surface="canvas"
            />
          )}
          <WorkspaceSettingsForm
            initialSettings={settingsQuery.data}
            serverReadCount={readTracker.seq}
            rereadFailed={rereadFailed}
            {...(section === undefined ? {} : { section })}
          />
        </div>
      )}
    </PageShell>
  );
}

export function WorkspaceSettingsForm({
  initialSettings,
  serverReadCount,
  rereadFailed = false,
  section,
}: {
  initialSettings: WorkspaceSettings;
  serverReadCount?: number;
  rereadFailed?: boolean;
  section?: string | null;
}) {
  const updateMutation = useUpdateWorkspaceSettings();
  const { data: me } = useMeBridge();
  const suggestionsQuery = useClusterSuggestions(
    undefined,
    clusterSuggestionActorContext(me),
    !!me?.actor,
  );
  const suggestionsAvailable =
    suggestionsQuery.isSuccess && suggestionsQuery.data?.available === true;
  const serverSettings = initialSettings;
  const readCount = serverReadCount ?? 0;
  const [formState, setFormState] = useState<FormState>({
    edits: {},
    submitted: null,
    saved: null,
    editing: null,
  });
  const [prevSync, setPrevSync] = useState({
    server: serverSettings,
    readCount,
    pending: formState.submitted !== null,
    serverChangedWhilePending: false,
  });
  const isPending = formState.submitted !== null;
  const savedReadyToClear =
    formState.saved !== null &&
    !isPending &&
    !rereadFailed &&
    (readCount > formState.saved.fromReadCount ||
      (serverReadCount === undefined && prevSync.server !== serverSettings));
  if (
    prevSync.server !== serverSettings ||
    prevSync.readCount !== readCount ||
    prevSync.pending !== isPending ||
    savedReadyToClear
  ) {
    const serverChanged = prevSync.server !== serverSettings || prevSync.readCount !== readCount;
    const shouldPrune =
      !isPending &&
      (serverChanged ||
        savedReadyToClear ||
        (prevSync.pending && prevSync.serverChangedWhilePending));
    setPrevSync({
      server: serverSettings,
      readCount,
      pending: isPending,
      serverChangedWhilePending: isPending
        ? prevSync.serverChangedWhilePending || serverChanged
        : false,
    });
    if (shouldPrune) {
      const nextSaved = savedReadyToClear ? null : formState.saved;
      const nextBase = applySavedEdits(serverSettings, nextSaved?.edits ?? null);
      const pruned = pruneMatchingEdits(formState.edits, nextBase);
      const keepEditing = formState.editing !== null && hasEditFor(pruned, formState.editing);
      setFormState((current) => ({
        ...current,
        edits: pruned,
        saved: savedReadyToClear ? null : current.saved,
        editing: prevSync.pending && !keepEditing ? null : current.editing,
      }));
    }
  }
  const { edits, submitted, saved, editing } = formState;
  const baseSettings = applySavedEdits(serverSettings, saved?.edits ?? null);
  const effectiveEdits = mergeEdits(submitted, edits);

  // #1087 UX: 커버리지 기준 편집 links to /admin/settings#coverage; scroll the
  // section into view after the settings data renders it.
  useEffect(() => {
    if (
      section !== 'coverage' &&
      !(section === undefined && window.location.hash === '#coverage')
    ) {
      return;
    }
    document.getElementById('coverage')?.scrollIntoView();
  }, [section]);

  const patch = buildPatch(baseSettings, effectiveEdits);
  const patchKeys = Object.keys(patch) as EditableKey[];
  const thresholdRaw =
    effectiveEdits.survey_anonymity_threshold ?? String(baseSettings.survey_anonymity_threshold);
  const thresholdParsed = parseAnonymityThreshold(thresholdRaw);
  const thresholdValid = thresholdParsed !== null;
  const thresholdDirty =
    submitted?.survey_anonymity_threshold !== undefined ||
    (effectiveEdits.survey_anonymity_threshold !== undefined &&
      thresholdParsed !== baseSettings.survey_anonymity_threshold);
  const dirtyCoverageMetrics = COVERAGE_METRIC_IDS.filter((metric) =>
    isCoverageMetricDirty(
      baseSettings.coverage_thresholds,
      effectiveEdits.coverage_thresholds,
      submitted?.coverage_thresholds,
      metric,
    ),
  );
  const coverageErrors = COVERAGE_METRIC_IDS.flatMap((metric) => {
    const error = getCoverageMetricError(
      baseSettings.coverage_thresholds,
      effectiveEdits.coverage_thresholds,
      metric,
    );
    return error ? [{ metric, error }] : [];
  });
  const coverageValid = coverageErrors.length === 0;
  const selfApprovalValue =
    effectiveEdits.permission_self_approval ?? baseSettings.permission_self_approval;
  const selfApprovalDirty =
    submitted?.permission_self_approval !== undefined ||
    (effectiveEdits.permission_self_approval !== undefined &&
      effectiveEdits.permission_self_approval !== baseSettings.permission_self_approval);
  const suggestionsValue =
    effectiveEdits.voc_cluster_suggestions_enabled ?? baseSettings.voc_cluster_suggestions_enabled;
  const suggestionsDirty =
    submitted?.voc_cluster_suggestions_enabled !== undefined ||
    (effectiveEdits.voc_cluster_suggestions_enabled !== undefined &&
      effectiveEdits.voc_cluster_suggestions_enabled !==
        baseSettings.voc_cluster_suggestions_enabled);

  const barKeys: EditableKey[] = [];
  if (suggestionsDirty) barKeys.push('voc_cluster_suggestions_enabled');
  if (selfApprovalDirty) barKeys.push('permission_self_approval');
  if (thresholdDirty) barKeys.push('survey_anonymity_threshold');
  if (dirtyCoverageMetrics.length > 0) barKeys.push('coverage_thresholds');

  const canSave =
    patchKeys.length > 0 && thresholdValid && coverageValid && !updateMutation.isPending;
  // The save bar names what blocks it instead of a silently disabled button (#2574).
  const saveBlockedReasonId = useId();
  const coverageBlockedReason =
    coverageErrors.length > 0
      ? coverageErrors
          .map(({ metric, error }) => {
            const rule =
              error === 'range'
                ? WORKSPACE_SETTINGS_COVERAGE_COPY.rangeInvalid
                : WORKSPACE_SETTINGS_COVERAGE_COPY.orderInvalid;
            return `${COVERAGE_METRIC_LABELS[metric]}: ${rule}`;
          })
          .join(' · ')
      : undefined;
  const saveBlockedReason = !thresholdValid
    ? '익명성 임계값을 5에서 50 사이의 정수로 고치면 저장할 수 있습니다.'
    : coverageBlockedReason
      ? coverageBlockedReason
      : updateMutation.isPending
        ? '저장 중입니다.'
        : undefined;
  const dirtyCoverageCount = dirtyCoverageMetrics.length;
  const settingLabel = (key: EditableKey): string =>
    key === 'coverage_thresholds' && dirtyCoverageCount > 1
      ? `${settingLabels[key]} (${dirtyCoverageCount})`
      : settingLabels[key];
  const selfApprovalWarningTitle =
    selfApprovalValue === 'forbidden'
      ? '소급 영향: 기존 데이터는 그대로 유지됩니다'
      : '소급 영향: 백로그 일부가 자동 해제될 수 있습니다';
  const selfApprovalWarningLines =
    selfApprovalValue === 'forbidden'
      ? [
          WORKSPACE_SETTINGS_SELF_APPROVAL_COPY.pastRecordsKept,
          '활성 직접 승인 권한은 만료일까지 유지되며 갱신 시 새 정책 기준으로 평가됩니다.',
          '대기 중인 직접 승인 요청은 저장 시점부터 검토자가 배정되어야 하며 요청자에게 알림이 발송됩니다.',
          ADMIN_PERMISSIONS_COPY.selfDenyLiftForbidden,
        ]
      : [
          '활성 권한 부여는 유지됩니다. 새 직접 승인은 권한 없이도 허용되며 감사 라벨은 동일합니다.',
        ];

  function setEditing(target: EditableKey | CoverageMetricId | null) {
    setFormState((current) => ({ ...current, editing: target }));
  }

  function updateSelfApproval(value: PermissionSelfApproval) {
    setFormState((current) => {
      const { permission_self_approval: _removed, ...rest } = current.edits;
      const pending = current.submitted?.permission_self_approval !== undefined;
      const nextEdits: SettingsEdits =
        !pending && value === baseSettings.permission_self_approval
          ? rest
          : { ...rest, permission_self_approval: value };
      return { ...current, edits: nextEdits };
    });
  }

  function updateThresholdRaw(raw: string) {
    setFormState((current) => {
      const { survey_anonymity_threshold: _removed, ...rest } = current.edits;
      const pending = current.submitted?.survey_anonymity_threshold !== undefined;
      const nextEdits: SettingsEdits =
        !pending && parseAnonymityThreshold(raw) === baseSettings.survey_anonymity_threshold
          ? rest
          : { ...rest, survey_anonymity_threshold: raw };
      return { ...current, edits: nextEdits };
    });
  }

  function updateSuggestionsEnabled(value: boolean) {
    setFormState((current) => {
      const { voc_cluster_suggestions_enabled: _removed, ...rest } = current.edits;
      const pending = current.submitted?.voc_cluster_suggestions_enabled !== undefined;
      const nextEdits: SettingsEdits =
        !pending && value === baseSettings.voc_cluster_suggestions_enabled
          ? rest
          : { ...rest, voc_cluster_suggestions_enabled: value };
      return { ...current, edits: nextEdits };
    });
  }

  function updateCoverageBand(metric: CoverageMetricId, field: BandField, raw: string) {
    setFormState((current) => {
      const serverValue = baseSettings.coverage_thresholds[metric][field];
      const pending = current.submitted?.coverage_thresholds?.[metric]?.[field] !== undefined;
      const { coverage_thresholds: currentCoverage, ...restEdits } = current.edits;
      const { [metric]: currentMetric, ...restCoverage } = currentCoverage ?? {};
      const { [field]: _removedField, ...restMetric } = currentMetric ?? {};
      const nextMetric: Partial<Record<BandField, string>> =
        !pending && parseBandPercent(raw) === serverValue
          ? restMetric
          : { ...restMetric, [field]: raw };
      const nextCoverage: CoverageEdits =
        Object.keys(nextMetric).length === 0
          ? restCoverage
          : { ...restCoverage, [metric]: nextMetric };
      const nextEdits: SettingsEdits =
        Object.keys(nextCoverage).length === 0
          ? restEdits
          : { ...restEdits, coverage_thresholds: nextCoverage };
      return { ...current, edits: nextEdits };
    });
  }

  async function save() {
    if (!canSave) return;
    const sentPatch = patch;
    const readCountAtSubmit = readCount;
    setFormState((current) => ({
      ...current,
      submitted: mergeEdits(current.submitted, current.edits),
      edits: {},
    }));
    try {
      await updateMutation.mutateAsync(sentPatch);
      setFormState((current) => {
        const keepEditing = current.editing !== null && hasEditFor(current.edits, current.editing);
        const mergedSaved = mergeEdits(current.saved?.edits ?? null, current.submitted ?? {});
        return {
          edits: current.edits,
          submitted: null,
          saved:
            Object.keys(mergedSaved).length > 0
              ? { edits: mergedSaved, fromReadCount: readCountAtSubmit }
              : current.saved,
          editing: keepEditing ? current.editing : null,
        };
      });
    } catch {
      // Keep the local edits intact so the Admin can retry or discard them.
      setFormState((current) => ({
        ...current,
        edits: mergeEdits(current.submitted, current.edits),
        submitted: null,
      }));
    }
  }

  function discard() {
    setFormState((current) => ({ ...current, edits: {}, editing: null }));
  }

  return (
    <div className="space-y-6" data-testid="workspace-settings-screen">
      <section>
        <PanelSectionTitle>권한 정책</PanelSectionTitle>
        <div className="overflow-hidden rounded-md border border-border-subtle bg-surface-card">
          <EditableOptionRow
            editing={editing === 'permission_self_approval'}
            isDirty={selfApprovalDirty}
            label="권한 요청 직접 승인"
            description={WORKSPACE_SETTINGS_SELF_APPROVAL_COPY.settingDescription}
            value={selfApprovalValue}
            savedValue={baseSettings.permission_self_approval}
            onChange={updateSelfApproval}
            onEdit={() => setEditing('permission_self_approval')}
            onDone={() => setEditing(null)}
          />
          {lockedPermissionSettings.map((setting, index) => (
            <LockedRow
              key={setting.label}
              {...setting}
              last={index === lockedPermissionSettings.length - 1}
            />
          ))}
        </div>
        <p className="mt-2 text-xs text-text-muted">
          {WORKSPACE_SETTINGS_SELF_APPROVAL_COPY.taskRequestNote}
        </p>
        {selfApprovalDirty && (
          <Callout
            className="mt-3"
            tone="amber"
            icon={<AlertTriangle className="h-4 w-4" />}
            title={selfApprovalWarningTitle}
          >
            <p>
              정책 변경은 <strong>비소급</strong>입니다. 저장 시점부터 적용되며, 과거 데이터는
              표시된 규칙에 따라 처리됩니다.
            </p>
            <div className="mt-2 space-y-1.5">
              {selfApprovalWarningLines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </Callout>
        )}
      </section>

      <section>
        <PanelSectionTitle>설문 정책</PanelSectionTitle>
        <div className="overflow-hidden rounded-md border border-border-subtle bg-surface-card">
          <EditableThresholdRow
            editing={editing === 'survey_anonymity_threshold'}
            isDirty={thresholdDirty}
            rawValue={thresholdRaw}
            displayValue={
              thresholdParsed !== null
                ? String(thresholdParsed)
                : String(baseSettings.survey_anonymity_threshold)
            }
            savedValue={baseSettings.survey_anonymity_threshold}
            valid={thresholdValid}
            onChange={updateThresholdRaw}
            onEdit={() => setEditing('survey_anonymity_threshold')}
            onDone={() => setEditing(null)}
          />
          {lockedSurveySettings.map((setting) => (
            <LockedRow key={setting.label} {...setting} last />
          ))}
        </div>
      </section>

      <section id="coverage">
        <PanelSectionTitle>{WORKSPACE_SETTINGS_COVERAGE_COPY.sectionTitle}</PanelSectionTitle>
        <p className="mb-2 text-xs text-text-muted">
          {WORKSPACE_SETTINGS_COVERAGE_COPY.sectionDescription}
        </p>
        <div className="overflow-hidden rounded-md border border-border-subtle bg-surface-card">
          {COVERAGE_METRIC_IDS.map((metric, index) => {
            const serverPair = baseSettings.coverage_thresholds[metric];
            const metricEdits = effectiveEdits.coverage_thresholds?.[metric];
            const goodRaw = metricEdits?.good_min_percent ?? String(serverPair.good_min_percent);
            const warnRaw = metricEdits?.warn_min_percent ?? String(serverPair.warn_min_percent);
            const metricError = getCoverageMetricError(
              baseSettings.coverage_thresholds,
              effectiveEdits.coverage_thresholds,
              metric,
            );
            const displayPair: CoverageThresholdPair = {
              good_min_percent: parseBandPercent(goodRaw) ?? serverPair.good_min_percent,
              warn_min_percent: parseBandPercent(warnRaw) ?? serverPair.warn_min_percent,
            };
            return (
              <CoverageBandRow
                key={metric}
                metric={metric}
                editing={editing === metric}
                isDirty={isCoverageMetricDirty(
                  baseSettings.coverage_thresholds,
                  effectiveEdits.coverage_thresholds,
                  submitted?.coverage_thresholds,
                  metric,
                )}
                error={metricError}
                value={displayPair}
                savedValue={serverPair}
                goodRaw={goodRaw}
                warnRaw={warnRaw}
                onChangeBand={(field, raw) => updateCoverageBand(metric, field, raw)}
                onEdit={() => setEditing(metric)}
                onDone={() => setEditing(null)}
                last={index === COVERAGE_METRIC_IDS.length - 1}
              />
            );
          })}
        </div>
      </section>

      <section>
        <PanelSectionTitle>범위 기본값</PanelSectionTitle>
        <div className="overflow-hidden rounded-md border border-border-subtle bg-surface-card">
          {lockedScopeSettings.map((setting, index) => (
            <LockedRow
              key={setting.label}
              {...setting}
              last={index === lockedScopeSettings.length - 1}
            />
          ))}
        </div>
      </section>

      {suggestionsAvailable && (
        <section data-testid="cluster-suggestions-setting">
          <PanelSectionTitle>{SUGGESTIONS.tab}</PanelSectionTitle>
          <div className="overflow-hidden rounded-md border border-border-subtle bg-surface-card">
            <EditableOptionRow
              editing={editing === 'voc_cluster_suggestions_enabled'}
              isDirty={suggestionsDirty}
              label={SUGGESTIONS.optInLabel}
              description={SUGGESTIONS.optInHelp}
              value={String(suggestionsValue)}
              savedValue={String(baseSettings.voc_cluster_suggestions_enabled)}
              choices={[
                { value: 'true', label: SUGGESTIONS.enabled },
                { value: 'false', label: SUGGESTIONS.disabled },
              ]}
              fieldLabel={SUGGESTIONS.optInLabel}
              onChange={(value) => updateSuggestionsEnabled(value === 'true')}
              onEdit={() => setEditing('voc_cluster_suggestions_enabled')}
              onDone={() => setEditing(null)}
            />
          </div>
        </section>
      )}

      {barKeys.length > 0 && (
        <div
          className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 flex-col gap-1.5 rounded-md border border-border-strong bg-surface-popover px-4 py-3 shadow-lg"
          data-testid="workspace-settings-save-bar"
        >
          {/* The reason sits on its own line above the bar row, so the row keeps one line (#2574). */}
          {!canSave && saveBlockedReason && (
            <p id={saveBlockedReasonId} className="text-xs text-text-muted">
              {saveBlockedReason}
            </p>
          )}
          <div className="flex items-center gap-3 whitespace-nowrap">
            <AlertTriangle className="h-4 w-4 text-text-warning" aria-hidden="true" />
            <span className="text-sm text-text-primary">
              {barKeys.length === 1
                ? '저장되지 않은 변경 1건'
                : `저장되지 않은 변경 ${barKeys.length}건`}
            </span>
            <span className="text-xs text-text-muted">
              {barKeys.map((key) => settingLabel(key)).join(' · ')}
            </span>
            <Button variant="subtle" size="sm" onClick={discard}>
              버리기
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!canSave}
              aria-describedby={!canSave && saveBlockedReason ? saveBlockedReasonId : undefined}
              onClick={() => void save()}
            >
              <Check className="h-4 w-4" />
              변경사항 {GLOSSARY.save}
            </Button>
          </div>
        </div>
      )}
      {updateMutation.isError && (
        <p className="text-sm text-accent-danger" role="alert">
          플랫폼 설정 저장에 실패했습니다.
        </p>
      )}
    </div>
  );
}

function SettingRow({
  label,
  description,
  children,
  last = false,
  dirty = false,
  previousValue,
}: {
  label: string;
  description: string;
  children: ReactNode;
  last?: boolean;
  dirty?: boolean;
  previousValue?: ReactNode;
}) {
  return (
    <div
      className={`grid items-start gap-4 px-4 py-3.5 md:grid-cols-[minmax(0,1fr)_220px_88px] ${last ? '' : 'border-b border-border-subtle'} ${dirty ? 'bg-surface-row-selected' : ''}`}
    >
      <div>
        <div className="flex items-center gap-1.5">
          <p className="text-sm font-medium text-text-primary">{label}</p>
          {dirty && (
            <span className="rounded-sm bg-accent-primary/15 px-1.5 py-0.5 text-caption font-medium text-accent-primary-label">
              변경됨
            </span>
          )}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-text-muted">{description}</p>
        {dirty && (
          <p className="mt-1 text-xs text-text-warning-label">
            이전 값: <strong>{previousValue}</strong>
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

function EditableOptionRow<Value extends string = PermissionSelfApproval>({
  editing,
  isDirty,
  label,
  description,
  value,
  savedValue,
  onChange,
  onEdit,
  onDone,
  choices = [
    { value: 'allowed', label: '허용' },
    { value: 'forbidden', label: '금지' },
  ],
  fieldLabel = '직접 승인',
}: {
  editing: boolean;
  isDirty: boolean;
  label: string;
  description: string;
  value: Value;
  savedValue: Value;
  choices?: Array<{ value: string; label: string }>;
  fieldLabel?: string;
  onChange: (value: Value) => void;
  onEdit: () => void;
  onDone: () => void;
}) {
  return (
    <SettingRow
      label={label}
      description={description}
      dirty={isDirty}
      previousValue={choices.find((choice) => choice.value === savedValue)?.label}
    >
      <div className="flex items-start justify-end">
        {editing ? (
          <Select value={value} onValueChange={(nextValue) => onChange(nextValue as Value)}>
            <SelectTrigger aria-label={fieldLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choices.map((choice) => (
                <SelectItem key={choice.value} value={choice.value}>
                  {choice.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-sm font-medium text-text-primary">
            {choices.find((choice) => choice.value === value)?.label}
          </span>
        )}
      </div>
      <div className="flex h-5 items-center justify-end">
        <Button variant="secondary" size="sm" onClick={editing ? onDone : onEdit}>
          {editing ? '완료' : GLOSSARY.edit}
        </Button>
      </div>
    </SettingRow>
  );
}

function EditableThresholdRow({
  editing,
  isDirty,
  rawValue,
  displayValue,
  savedValue,
  valid,
  onChange,
  onEdit,
  onDone,
}: {
  editing: boolean;
  isDirty: boolean;
  rawValue: string;
  displayValue: string;
  savedValue: number;
  valid: boolean;
  onChange: (raw: string) => void;
  onEdit: () => void;
  onDone: () => void;
}) {
  const hintId = useId();
  return (
    <SettingRow
      label="익명성 임계값"
      description="결과 요약·필터에서 가시 응답이 이 값 미만으로 줄어들면 버킷이 자동으로 머지·가려집니다."
      dirty={isDirty}
      previousValue={`응답 ${savedValue}건`}
    >
      <div className="text-right">
        {editing ? (
          <>
            <Input
              aria-label="익명성 임계값"
              aria-describedby={hintId}
              {...(valid ? {} : { 'aria-invalid': true })}
              type="number"
              min={5}
              max={50}
              value={rawValue}
              onChange={(event) => onChange(event.target.value)}
            />
            <p
              id={hintId}
              className={valid ? 'mt-1 text-xs text-text-muted' : 'mt-1 text-xs text-accent-danger'}
            >
              {valid ? '최소 5 (익명성 보호 기준)' : '5에서 50 사이의 정수를 입력하세요.'}
            </p>
          </>
        ) : (
          <>
            <span className="text-sm font-medium text-text-primary">응답 {displayValue}건</span>
            {!valid && (
              <p id={hintId} className="mt-1 text-xs text-accent-danger">
                5에서 50 사이의 정수를 입력하세요.
              </p>
            )}
          </>
        )}
      </div>
      <div className="flex h-5 items-center justify-end">
        <Button variant="secondary" size="sm" onClick={editing ? onDone : onEdit}>
          {editing ? '완료' : GLOSSARY.edit}
        </Button>
      </div>
    </SettingRow>
  );
}

function CoverageBandRow({
  metric,
  editing,
  isDirty,
  error,
  value,
  savedValue,
  goodRaw,
  warnRaw,
  onChangeBand,
  onEdit,
  onDone,
  last,
}: {
  metric: CoverageMetricId;
  editing: boolean;
  isDirty: boolean;
  error: CoverageMetricError | null;
  value: CoverageThresholdPair;
  savedValue: CoverageThresholdPair;
  goodRaw: string;
  warnRaw: string;
  onChangeBand: (field: BandField, raw: string) => void;
  onEdit: () => void;
  onDone: () => void;
  last: boolean;
}) {
  const hintId = `coverage-band-hint-${metric}`;
  // Distinct invalid states (#1087 UX): name the broken rule, flag the
  // offending input, and point both inputs at the hint.
  const good = parseBandPercent(goodRaw);
  const warn = parseBandPercent(warnRaw);
  const rangeInvalid = error === 'range';
  const orderInvalid = error === 'order';
  const hintText = rangeInvalid
    ? WORKSPACE_SETTINGS_COVERAGE_COPY.rangeInvalid
    : orderInvalid
      ? WORKSPACE_SETTINGS_COVERAGE_COPY.orderInvalid
      : WORKSPACE_SETTINGS_COVERAGE_COPY.hint;
  return (
    <SettingRow
      label={COVERAGE_METRIC_LABELS[metric]}
      description={WORKSPACE_SETTINGS_COVERAGE_COPY.rowDescription(metric)}
      dirty={isDirty}
      previousValue={WORKSPACE_SETTINGS_COVERAGE_COPY.savedPair(savedValue)}
      last={last}
    >
      <div className="text-right">
        {editing ? (
          <>
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 text-xs text-text-muted">
                {WORKSPACE_SETTINGS_COVERAGE_COPY.goodPrefix}
              </span>
              <Input
                aria-label={coverageBandFieldLabel(metric, 'good')}
                aria-describedby={hintId}
                {...(good === null ? { 'aria-invalid': true } : {})}
                data-testid={`coverage-band-good-${metric}`}
                type="number"
                min={1}
                max={100}
                value={goodRaw}
                onChange={(event) => onChangeBand('good_min_percent', event.target.value)}
              />
              <span className="shrink-0 text-xs text-text-muted">%</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5">
              <span className="shrink-0 text-xs text-text-muted">
                {WORKSPACE_SETTINGS_COVERAGE_COPY.warnPrefix}
              </span>
              <Input
                aria-label={coverageBandFieldLabel(metric, 'warn')}
                aria-describedby={hintId}
                {...(warn === null || orderInvalid ? { 'aria-invalid': true } : {})}
                data-testid={`coverage-band-warn-${metric}`}
                type="number"
                min={0}
                max={99}
                value={warnRaw}
                onChange={(event) => onChangeBand('warn_min_percent', event.target.value)}
              />
              <span className="shrink-0 text-xs text-text-muted">%</span>
            </div>
            <p
              id={hintId}
              className={`mt-1 break-keep text-xs ${
                rangeInvalid || orderInvalid ? 'text-accent-danger' : 'text-text-muted'
              }`}
            >
              {hintText}
            </p>
          </>
        ) : (
          <>
            <span
              className="text-sm font-medium text-text-primary"
              data-testid={`coverage-band-value-${metric}`}
            >
              {WORKSPACE_SETTINGS_COVERAGE_COPY.savedPair(value)}
            </span>
            {error !== null && (
              <p id={hintId} className="mt-1 break-keep text-xs text-accent-danger">
                {hintText}
              </p>
            )}
          </>
        )}
      </div>
      <div className="flex h-5 items-center justify-end">
        <Button variant="secondary" size="sm" onClick={editing ? onDone : onEdit}>
          {editing ? '완료' : GLOSSARY.edit}
        </Button>
      </div>
    </SettingRow>
  );
}

function LockedRow({
  label,
  description,
  value,
  valueTone,
  last,
}: LockedSetting & { last: boolean }) {
  return (
    <SettingRow label={label} description={description} last={last}>
      <div className="flex items-start justify-end">
        <span
          className={`text-sm font-medium ${valueTone === 'red' ? 'text-accent-danger' : 'text-text-primary'}`}
          data-testid={
            label === '설문 응답 → VOC' ? 'locked-value-survey-response-to-voc' : undefined
          }
        >
          {value}
        </span>
      </div>
      <div className="flex h-5 items-center justify-end text-right">
        <span className="inline-flex items-center gap-1 rounded-sm bg-surface-row-hover px-2 py-1 text-xs text-text-muted">
          <LockKeyhole className="h-3 w-3" aria-hidden="true" /> 잠김
        </span>
      </div>
    </SettingRow>
  );
}
