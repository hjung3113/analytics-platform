import { isUuid, personFallbackLabel, shortId, type AuditEvent, type Text } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import { ADMIN_MESSAGES } from './messages';

/** One human-readable before/after entry for the audit screen (#4039). */
export type AuditChangeEntry = {
  field: string;
  label: string;
  before: string;
  after: string;
  beforeTitle?: string;
  afterTitle?: string;
  rawBefore: string | null;
  rawAfter: string | null;
};

const PERSON_FIELDS: ReadonlySet<string> = new Set([
  'default_owner_actor_id',
  'default_reviewer_actor_id',
]);

const ID_FIELDS: ReadonlySet<string> = new Set([
  'default_owner_team_id',
  'default_reviewer_team_id',
  'owner_team_id',
]);

const FIELD_LABELS: Readonly<Record<string, Text>> = {
  voc_cluster_suggestions_enabled: ADMIN_MESSAGES.auditTrailChangeFieldSuggestions,
  permission_self_approval: ADMIN_MESSAGES.auditTrailChangeFieldSelfApproval,
  survey_anonymity_threshold: ADMIN_MESSAGES.auditTrailChangeFieldAnonymityThreshold,
  name: ADMIN_MESSAGES.auditTrailChangeFieldName,
  default_owner_actor_id: ADMIN_MESSAGES.auditTrailChangeFieldDefaultOwnerActor,
  default_owner_team_id: ADMIN_MESSAGES.auditTrailChangeFieldDefaultOwnerTeam,
  default_reviewer_actor_id: ADMIN_MESSAGES.auditTrailChangeFieldDefaultReviewerActor,
  default_reviewer_team_id: ADMIN_MESSAGES.auditTrailChangeFieldDefaultReviewerTeam,
  voc_create_mode: ADMIN_MESSAGES.auditTrailChangeFieldVocCreateMode,
  owner_team_id: ADMIN_MESSAGES.auditTrailChangeFieldOwnerTeam,
  scopes: ADMIN_MESSAGES.auditTrailChangeFieldScopes,
};

const COVERAGE_METRICS: Readonly<Record<string, Text>> = {
  'voc-task': ADMIN_MESSAGES.auditTrailChangeMetricVocTask,
  'finding-execution': ADMIN_MESSAGES.auditTrailChangeMetricFindingExecution,
  'high-followup': ADMIN_MESSAGES.auditTrailChangeMetricHighFollowup,
  'released-update': ADMIN_MESSAGES.auditTrailChangeMetricReleasedUpdate,
  'analytics-area': ADMIN_MESSAGES.auditTrailChangeMetricAnalyticsArea,
};

const COVERAGE_BANDS: Readonly<Record<string, Text>> = {
  good_min_percent: ADMIN_MESSAGES.auditTrailChangeCoverageGood,
  warn_min_percent: ADMIN_MESSAGES.auditTrailChangeCoverageWarn,
};

const ENUM_LABELS: Readonly<Record<string, Readonly<Record<string, Text>>>> = {
  voc_cluster_suggestions_enabled: {
    true: ADMIN_MESSAGES.auditTrailChangeEnumEnabled,
    false: ADMIN_MESSAGES.auditTrailChangeEnumDisabled,
  },
  permission_self_approval: {
    allowed: ADMIN_MESSAGES.auditTrailChangeEnumAllowed,
    forbidden: ADMIN_MESSAGES.auditTrailChangeEnumForbidden,
  },
  voc_create_mode: {
    open: ADMIN_MESSAGES.auditTrailChangeEnumVocOpen,
    restricted: ADMIN_MESSAGES.auditTrailChangeEnumVocRestricted,
  },
};

const SCOPE_LABELS: Readonly<Record<string, Text>> = {
  'validation.worker': ADMIN_MESSAGES.auditTrailScopeValidationWorker,
  'workspace.read': ADMIN_MESSAGES.auditTrailScopeWorkspaceRead,
  'workspace.admin': ADMIN_MESSAGES.auditTrailScopeWorkspaceAdmin,
  'scope.read': ADMIN_MESSAGES.auditTrailScopeScopeRead,
  'saved_view.approve': ADMIN_MESSAGES.auditTrailScopeSavedViewApprove,
  'voc.triage': ADMIN_MESSAGES.auditTrailScopeVocTriage,
  'voc.read': ADMIN_MESSAGES.auditTrailScopeVocRead,
  'voc.read_public': ADMIN_MESSAGES.auditTrailScopeVocReadPublic,
  'voc.create': ADMIN_MESSAGES.auditTrailScopeVocCreate,
  'finding.read': ADMIN_MESSAGES.auditTrailScopeFindingRead,
  'finding.manage': ADMIN_MESSAGES.auditTrailScopeFindingManage,
  'survey.read': ADMIN_MESSAGES.auditTrailScopeSurveyRead,
  'survey.manage': ADMIN_MESSAGES.auditTrailScopeSurveyManage,
  'survey.export': ADMIN_MESSAGES.auditTrailScopeSurveyExport,
  'knowledge.catalog.manage': ADMIN_MESSAGES.auditTrailScopeKnowledgeCatalogManage,
  'knowledge.catalog.import': ADMIN_MESSAGES.auditTrailScopeKnowledgeCatalogImport,
  'knowledge.draft.create': ADMIN_MESSAGES.auditTrailScopeKnowledgeDraftCreate,
  'improvement.manage': ADMIN_MESSAGES.auditTrailScopeImprovementManage,
  'validation.catalog.report': ADMIN_MESSAGES.auditTrailScopeValidationCatalogReport,
  'explorer.source.read': ADMIN_MESSAGES.auditTrailScopeExplorerSourceRead,
  'explorer.export': ADMIN_MESSAGES.auditTrailScopeExplorerExport,
  'explorer.investigate': ADMIN_MESSAGES.auditTrailScopeExplorerInvestigate,
  'explorer.handoff': ADMIN_MESSAGES.auditTrailScopeExplorerHandoff,
  'dataset.manage': ADMIN_MESSAGES.auditTrailScopeDatasetManage,
  'dataset.suite.run': ADMIN_MESSAGES.auditTrailScopeDatasetSuiteRun,
  'eqv.view': ADMIN_MESSAGES.auditTrailScopeEqvView,
  'eqv.layout.edit': ADMIN_MESSAGES.auditTrailScopeEqvLayoutEdit,
  'eqv.rules.edit': ADMIN_MESSAGES.auditTrailScopeEqvRulesEdit,
  'eqv.window.import': ADMIN_MESSAGES.auditTrailScopeEqvWindowImport,
};

const COVERAGE_KEY = /^coverage_thresholds\.([^.]+)\.(good_min_percent|warn_min_percent)$/;
const INTEGER_TEXT = /^\d+$/;

function ownEntry<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  if (!Object.hasOwn(table, key)) return undefined;
  const value = table[key];
  if (value === undefined) throw new Error(`Missing audit change entry for ${key}`);
  return value;
}

export function auditChangeFieldLabel(field: string, lang: Lang): string {
  const coverage = COVERAGE_KEY.exec(field);
  if (coverage) {
    const [, metric, band] = coverage;
    if (metric && band) {
      const metricLabel = ownEntry(COVERAGE_METRICS, metric);
      const bandLabel = ownEntry(COVERAGE_BANDS, band);
      if (metricLabel && bandLabel) {
        return formatText(ADMIN_MESSAGES.auditTrailChangeCoverageLabel, lang, {
          metric: metricLabel[lang],
          band: bandLabel[lang],
        });
      }
    }
  }
  return ownEntry(FIELD_LABELS, field)?.[lang] ?? field;
}

function auditScopeTokens(raw: string): string[] {
  return raw.split(',').map(token => token.trim()).filter(Boolean);
}

function formatScopes(raw: string, lang: Lang): string {
  const tokens = auditScopeTokens(raw);
  if (tokens.length === 0) return raw;
  return tokens.map(token => ownEntry(SCOPE_LABELS, token)?.[lang] ?? token).join(' · ');
}

function formatValue(field: string, value: string | null, lang: Lang): { text: string; title?: string } {
  if (value === null) return { text: ADMIN_MESSAGES.auditTrailChangeNone[lang] };
  if (PERSON_FIELDS.has(field)) {
    const text = personFallbackLabel({ displayName: value, unavailableText: ADMIN_MESSAGES.auditTrailUnknownActor[lang] });
    return isUuid(value.trim()) ? { text, title: value } : { text };
  }
  if (ID_FIELDS.has(field) && isUuid(value)) {
    return {
      text: formatText(ADMIN_MESSAGES.auditTrailChangeUnknownId, lang, { id: shortId(value, { style: 'prefix' }) }),
      title: value,
    };
  }
  const enumMap = ownEntry(ENUM_LABELS, field);
  if (enumMap) {
    const enumLabel = ownEntry(enumMap, value);
    if (enumLabel) return { text: enumLabel[lang] };
  }
  if (field === 'survey_anonymity_threshold' && INTEGER_TEXT.test(value)) {
    return { text: formatText(ADMIN_MESSAGES.auditTrailChangeResponses, lang, { count: value }) };
  }
  if (COVERAGE_KEY.test(field) && INTEGER_TEXT.test(value)) {
    return { text: formatText(ADMIN_MESSAGES.auditTrailChangePercent, lang, { value }) };
  }
  if (field === 'scopes') {
    return { text: formatScopes(value, lang) };
  }
  return { text: value };
}

/** Converts an audit event's released `changes` pairs into human-readable labels and formatted before/after values. */
export function formatAuditChanges(event: AuditEvent, lang: Lang): AuditChangeEntry[] {
  if (!event.changes) return [];
  const entries: AuditChangeEntry[] = [];
  for (const [field, [rawBefore, rawAfter]] of Object.entries(event.changes)) {
    const before = formatValue(field, rawBefore, lang);
    const after = formatValue(field, rawAfter, lang);
    entries.push({
      field,
      label: auditChangeFieldLabel(field, lang),
      before: before.text,
      after: after.text,
      ...(before.title ? { beforeTitle: before.title } : {}),
      ...(after.title ? { afterTitle: after.title } : {}),
      rawBefore,
      rawAfter,
    });
  }
  return entries;
}
