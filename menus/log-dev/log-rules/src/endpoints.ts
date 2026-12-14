/** Client-safe snapshot declarations. Server mirror: log-rules/{catalog,coverage}-endpoints.ts (ADR-0122). */
import { defineAction, menuPermission, type EndpointSpec, type ActionSpec, defineEndpoint, type ColumnFilter, type ColumnFilterSpec, type PageResult, type PageSort, type Text } from '@ap/contracts';
import type { SuiteReadData } from '@ap/feature-screens/operator-screens/log-datasets';
import { rulesMessages } from './messages';

/** The Korean face of a bilingual table: the wire-time declarations and the Korean tests read it; screens read `rulesMessages` through `useI18n()` (#3761). */
const koOf = <T extends Record<string, { readonly ko: string }>>(texts: T) => Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, text.ko])) as { [K in keyof T]: string };

export const LOG_RULES_MENU_ID = 'log-rules';
export const SUPPORTS = ['supported', 'partial', 'unsupported', 'unknown'] as const;
export type Support = typeof SUPPORTS[number];
export const SUPPORT_LABEL: Record<Support, string> = koOf(rulesMessages.support);
export const COVERAGE_STATES = ['no_rule', 'unsupported', 'unknown', 'partial', 'covered'] as const;
export type CoverageState = typeof COVERAGE_STATES[number];
export const COVERAGE_LABEL: Record<CoverageState, string> = koOf(rulesMessages.coverage);
export const NOT_COMPUTABLE_REASONS = ['model_unknown', 'ambiguous_key', 'no_spec', 'no_catalog', 'no_requirement_ids'] as const;
export type CoverageReason = typeof NOT_COMPUTABLE_REASONS[number];
export const REASON_COPY: Record<CoverageReason, string> = koOf(rulesMessages.reason);
export { isUuid } from '@ap/contracts';
export const isCatalogKey = (s: string): boolean => s.length > 0 && s.length <= 200 && s === s.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(s);
export const RULE_SET_SORT_IDS = ['ruleSetKey', 'sourceSystem', 'revisionCount', 'ruleCount', 'reportedAt'] as const;
export const RULE_SORT_IDS = ['ruleSetKey', 'ruleKey', 'title', 'support', 'revision', 'targetCount', 'requirementIdCount'] as const;
const textSpec: ColumnFilterSpec = { kind: 'enum', options: [], ops: ['in', 'notIn'] };
const presenceSpec: ColumnFilterSpec = { kind: 'enum', options: [], ops: ['isEmpty', 'isNotEmpty'], multiple: false };
export const ruleSetFilterSpecs: Readonly<Record<string, ColumnFilterSpec>> = { ruleSetKey: textSpec, sourceSystem: textSpec };
export const ruleWireFilterSpecs = {
  support: { kind: 'enum', options: SUPPORTS.map(value => ({ value, label: SUPPORT_LABEL[value] })), ops: ['in', 'notIn'] },
  ruleSetKey: textSpec, scope: presenceSpec, requirementIds: presenceSpec,
} satisfies Readonly<Record<string, ColumnFilterSpec>>;
/** UI-only target text condition is translated to the existing server targetQ parameter. */
export const ruleFilterSpecs = {
  ...ruleWireFilterSpecs, targetCount: { kind: 'text', ops: ['contains'] },
} satisfies Readonly<Record<string, ColumnFilterSpec>>;
export type CatalogParams = { q?: string | null; page?: number; pageSize?: number; sorting?: PageSort[]; filters?: ColumnFilter[] };
export type RuleParams = CatalogParams & { targetQ?: string | null };
export type SupportCounts = Record<Support, number> & { total: number };
export type Scope = { logTypes?: string[]; processes?: string[]; modelIds?: string[]; softwareRange?: string; inputFormats?: string[] };
export type Target = { format: string; target: string };
export type RuleRow = {
  ruleSetKey: string; revision: string; ruleKey: string; title: string; summary: string; support: Support;
  scope: Scope | null; requiredDefault: boolean | null; targetCount: number; requirementIdCount: number; firstTarget: Target | null;
};
export type CurrentRevision = { revision: string; resultRef: string; supersedes: string | null };
export type RuleSetRow = {
  ruleSetKey: string; sourceSystem: string; validatorVersion: string; lastReportedAt: string; revisionCount: number;
  currentRevision: CurrentRevision | null; ambiguousCurrent: boolean; supportCounts: SupportCounts;
};
export type RevisionChanges = { added: string[]; removed: string[]; supportChanged: { ruleKey: string; from: Support; to: Support }[]; addedCount: number; removedCount: number; supportChangedCount: number; truncated: boolean };
export type RuleSetDetail = Omit<RuleSetRow, 'revisionCount' | 'supportCounts' | 'currentRevision'> & {
  currentRevision: string | null;
  revisions: { revision: string; resultRef: string; status: 'active' | 'retired'; retired: boolean; supersedes: string | null; isCurrent: boolean; ruleCount: number; supportCounts: SupportCounts; previousRevision: string | null; changes: RevisionChanges | null }[];
};
export type RuleDetail = Omit<RuleRow, 'firstTarget' | 'targetCount' | 'requirementIdCount'> & {
  inCurrentRevision: boolean; sourceSystem: string; lastReportedAt: string;
  targets: (Target & { position: number; requirementIds: string[] })[];
  revisions: { revision: string; status: 'active' | 'retired'; retired: boolean; isCurrent: boolean; support: Support | null }[];
};
export type CatalogStatus = {
  received: boolean; lastReportedAt: string | null; sourceSystem: string | null; validatorVersion: string | null;
  sources: { sourceSystem: string; validatorVersion: string; reportedAt: string }[]; ruleSetCount: number; ruleCount: number; requirementIdsDeclared: boolean | null;
};
export type SpecPin = { revisionId: string; changeSetDigest: string };
export type DeclaringRule = { ruleSetKey: string; revision: string; ruleKey: string; support: Support };
export type RequirementRow = { key: string; state: CoverageState; declaredCount: number; declaredBy: DeclaringRule[] };
export type CoverageCounts = Record<CoverageState, number> & { total: number };
export type CoverageData = { computable: false; reason: CoverageReason; specPin: SpecPin | null; ambiguousKeys?: string[] } | {
  computable: true; specPin: SpecPin; coverageDigest: string; counts: CoverageCounts;
  ruleSetRevisions: { ruleSetKey: string; revision: string; resultRef: string; revisionDigest: string }[];
  rows: RequirementRow[]; total: number; page: number; pageSize: number;
};
export type CoverageParams = { modelId: string; softwareId?: string | null; page?: number; pageSize?: number };
export type CoverageSummaryRow = { modelId: string } & ({ computable: false; reason: CoverageReason } | { computable: true; counts: CoverageCounts; coverageDigest: string });
export type ModelOption = { id: string; code: string; name: string; vendorName: string; active: boolean };
export type SoftwareOption = { id: string; versionLabel: string; name: string; active: boolean };
export type ModelOptionParams = { q?: string | null; page?: number; pageSize?: number };
const listKeys = { q: true, page: true, pageSize: true, sorting: true, filters: true } as const;
const read = <P, T>(name: string, paramKeys: { [K in keyof P]-?: true }) => defineEndpoint<P, T>({
  id: `logRules.${name}`, menuId: LOG_RULES_MENU_ID, paramKeys, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
});
export const ruleSetsEndpoint = read<CatalogParams, PageResult<RuleSetRow>>('ruleSets', listKeys);
export const ruleSetDetailEndpoint = read<{ ruleSetKey: string }, RuleSetDetail | null>('ruleSetDetail', { ruleSetKey: true });
export const rulesEndpoint = read<RuleParams, PageResult<RuleRow>>('rules', { ...listKeys, targetQ: true });
export const ruleDetailEndpoint = read<{ ruleSetKey: string; ruleKey: string }, RuleDetail | null>('ruleDetail', { ruleSetKey: true, ruleKey: true });
export const catalogStatusEndpoint = read<Record<string, never>, CatalogStatus>('catalogStatus', {});
export const coverageEndpoint = read<CoverageParams, CoverageData | null>('coverage', { modelId: true, softwareId: true, page: true, pageSize: true });
export const coverageSummaryEndpoint = read<{ modelIds: string[] }, { rows: CoverageSummaryRow[] }>('coverageSummary', { modelIds: true });
/** Picker options (#1496 R-f): ids + display text of models / a model's SW versions. Server mirror: log-rules/coverage-endpoints.ts. */
export const modelOptionsEndpoint = read<ModelOptionParams, { rows: ModelOption[]; total: number; page: number; pageSize: number }>('modelOptions', { q: true, page: true, pageSize: true });
export const softwareOptionsEndpoint = read<{ modelId: string }, { rows: SoftwareOption[] }>('softwareOptions', { modelId: true });
export const endpointSpecs = [ruleSetsEndpoint, ruleSetDetailEndpoint, rulesEndpoint, ruleDetailEndpoint, catalogStatusEndpoint, coverageEndpoint, coverageSummaryEndpoint, modelOptionsEndpoint, softwareOptionsEndpoint] as const;

/** Dataset menu-dispatch mirror (#1481). The server is authoritative for session-only capability and Source-owner ACL checks. */
export const DATASET_MANAGE = menuPermission('dataset:manage');
export const DATASET_APPROVE = menuPermission('dataset:baseline-approve');
export const DATASET_RUN = menuPermission('dataset:suite-run');
type DatasetParams = Record<string, unknown>;
type SuitesParams = {
  q?: string | null;
  page?: number;
  pageSize?: number;
  sorting?: { id: 'updatedAt' | 'name' | 'createdAt'; desc: boolean }[];
  filters?: [];
  datasetId?: string;
};
type SuiteDetailParams = { suiteId: string };
type SuiteRunsParams = SuiteDetailParams & { page?: number; pageSize?: number };
const datasetKeys = (names: string[]) => Object.fromEntries(names.map(n => [n, true as const]));
const datasetRead = <P, T>(name: string, paramKeys: { [K in keyof P]-?: true }) => defineEndpoint<P, T>({
  id: `logDataset.${name}`, menuId: 'log-datasets', permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys,
});
const legacyDatasetRead = (name: string, keys: string[]) => datasetRead<DatasetParams, unknown>(name, datasetKeys(keys));
export const datasetEndpoints = {
  datasets: legacyDatasetRead('datasets', ['q', 'page', 'pageSize', 'sorting', 'filters']),
  datasetDetail: legacyDatasetRead('datasetDetail', ['datasetId']),
  baselines: legacyDatasetRead('baselines', ['datasetRevisionId']),
  baselineDetail: legacyDatasetRead('baselineDetail', ['baselineId']),
  suites: datasetRead<SuitesParams, SuiteReadData['suites']>('suites', { ...listKeys, datasetId: true }),
  suiteDetail: datasetRead<SuiteDetailParams, SuiteReadData['suiteDetail']>('suiteDetail', { suiteId: true }),
  suiteRuns: datasetRead<SuiteRunsParams, SuiteReadData['suiteRuns']>('suiteRuns', { suiteId: true, page: true, pageSize: true }),
  comparison: legacyDatasetRead('comparison', ['suiteRunId', 'ordinal', 'q', 'page', 'pageSize', 'sorting', 'filters']),
  rerunDiff: legacyDatasetRead('rerunDiff', ['fromRunId', 'toRunId', 'page', 'pageSize', 'kinds']),
};
const datasetReads: Record<string, EndpointSpec<DatasetParams, unknown>> = datasetEndpoints;
// The suite-run drawer reads the lifecycle queue's `unclaimedProfiles` (#3524). The id belongs to the log-models menu
// (`logLifecycle.queueStatus`, declared once there): this private copy is not exported so the endpoint scan sees it once.
const queueStatusEndpoint = defineEndpoint<DatasetParams, unknown>({
  id: 'logLifecycle.queueStatus', menuId: 'log-validation-requests', permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: {},
});
export const datasetReadSpec = (name: string): EndpointSpec<DatasetParams, unknown> | undefined => (name === 'queueStatus' ? queueStatusEndpoint : datasetReads[name]);
const datasetInputs: Record<string, string[]> = { baselineApprove: ['id', 'reason'], suiteRun: ['suiteId', 'idempotencyKey'], reviewLabelAdd: ['suiteRunId', 'ordinal', 'datasetRevisionId', 'ruleId', 'label', 'reason'] };
export const datasetActions: Record<string, ActionSpec<DatasetParams, Record<string, unknown>>> = Object.fromEntries(Object.entries(datasetInputs).map(([name, input]) => [name, defineAction<DatasetParams, Record<string, unknown>>({ id: `logDataset.${name}`, menuId: 'log-datasets', permission: name === 'baselineApprove' ? DATASET_APPROVE : name === 'suiteRun' ? DATASET_RUN : DATASET_MANAGE, requiresScope: false, inputKeys: datasetKeys(input), concurrency: name === 'baselineApprove' ? 'version' : 'none', invalidates: Object.values(datasetEndpoints) })]));
export const datasetEndpointSpecs = Object.values(datasetEndpoints);
