export * from './adapter/action.js';
export * from './adapter/adapter.js';
export {
  DATA_FILE_EXTENSIONS,
  DATA_FILE_MIME_TYPES,
  DATA_FILE_SNIFF_BYTES,
  DATA_FILE_UPLOAD_TIMEOUT_MS,
  dataFileContentMismatch,
  dataFileExtension,
  detectTextPreviewDelimiter,
  TEXT_PREVIEW_DELIMITER_BY_EXTENSION,
  PEOPLE_LOOKUP_MAX,
  PREFERENCE_KEY_PATTERN,
  PREFERENCE_KEYS_MAX,
  PREFERENCE_REQUEST_MAX_BYTES,
  PREFERENCE_VALUE_MAX_BYTES,
  UPLOAD_FILE_MAX_BYTES,
  UPLOAD_FILE_MAX_BYTES_BY_PROFILE,
  UPLOAD_RELOGIN_REQUIRED,
} from './adapter/service-ports.js';
export type {
  CreateNoticeInput,
  DeleteNoticeInput,
  Notice,
  NoticeDraft,
  NoticeListPage,
  PreferencesImport,
  PreferencesPatch,
  PreferencesSnapshot,
  SaveNoticeInput,
  UpdateNoticeInput,
  RestoreNoticeInput,
  UploadedFile,
  UploadFileInput,
  UploadFileResponse,
  UploadFileProfile,
} from './adapter/service-ports.js';
export { clientCorrelationId } from './adapter/correlation.js';
export { isUuid, randomUuidV4, shortId, shortUuidsIn } from './adapter/uuid.js';
export { disambiguateLabels, disambiguatePersonLabels, labelComparisonKey, personChoice, personFallbackLabel, personLabel, personLabelAlternate, personLoginId, preferDistinctLabels, samePersonLoginId, shortestUniqueIdSuffix, type PersonLabelOption } from './adapter/person-label.js';
export * from './adapter/audit.js';
export * from './adapter/audit-order.js';
export * from './links/platform-inbound-link.js';
export { isRecord } from './guards.js';
export * from './host/host.js';
export * from './i18n.js';
export * from './values/instant.js';
export { MOTION_PREFERENCE_STORAGE_KEY, parseMotionPreference, type MotionPreference } from './values/motion-preference.js';
export {
  BUILT_IN_THEMES, DEFAULT_THEME, THEME_ACCENT_KEYS, THEME_CHART_MAX_BYTES, THEME_NAME_MAX, THEME_PREFERENCE_STORAGE_KEY,
  builtInOf, chooseBuiltInTheme, decodeThemePreference, isBuiltInTheme, isStorableTheme, parseThemePreference, selectedThemeCard, themeValueProblems,
  type BuiltInTheme, type OwnTheme, type ThemeAccent, type ThemePreference, type ThemeValueProblem,
} from './values/theme-preference.js';
export * from './menu/menu.js';
export * from './menu/menu-query.js';
export {
  CHUNK_PARAM_KEYS,
  CHUNK_VERSION_MAX_LENGTH,
  chunkParamsProblem,
  isValidColumnarRows,
  packColumnarRows,
  type ChunkSpec,
  type ColumnarColumn,
  type ColumnarDictionaryColumn,
  type ColumnarRows,
  type ColumnsSpec,
} from './menu/columnar.js';
export * from './values/measure.js';
export * from './adapter/paging.js';
export type { MatrixNode, MatrixColumn, MatrixWindowQuery, MatrixWindow, MatrixEmphasisRule, MatrixCell } from './adapter/matrix.js';
export * from './adapter/column-filters.js';
export * from './adapter/row-groups.js';
export * from './values/period.js';
export { formatWallClock, type CalendarPeriodPreset } from './values/period.js';
export * from './adapter/response.js';
export { isLostRead } from './adapter/response.js';
export { readQueryRecovery } from './adapter/query-recovery.js';
export { RETURN_TO_KEY, carriesReturnTo, withoutReturnTo } from './links/return-to.js';
export * from './links/url.js';
export { CONTEXT_FIELDS, missingRequiredContext, requiredContextError } from './menu/required-context.js';

export { PortError, PORT_ERROR_CODES, isPortError } from './adapter/selection-ports.js';
export type { PortErrorCode, MembershipPeriod, AxisOptionsInput, AxisOption, AxisOptionsPage, EquipmentSummary, EquipmentFacts, EquipmentSearchInput, EquipmentSearchPage, SelectionResolveInput, SelectionResolution, SelectionResolveResult } from './adapter/selection-ports.js';
export { compareHistoryText, compareQueryHistory, queryHistoryId } from './links/query-history.js';
export type { QueryHistoryKey, QueryHistoryEntry, QueryHistoryStore } from './links/query-history.js';
export { isWellFormedText, malformedTextPath } from './links/saved-view-json.js';
export { APPROVAL_TRANSITIONS, canTransition, CUSTOM_GROUP_AXIS, CUSTOM_GROUP_FIXED_MAX, isForbiddenSavedViewKey, projectSavedViewVisibility, SAVED_SCOPE_ID_MAX, summarizeOfficialViewEdit, summarizeOfficialViewRequest, validateSavedView } from './links/saved-view.js';
export type { CustomGroupDraft, CustomGroupTarget, CustomGroupView } from './links/saved-view.js';
export { RESULT_FAILURE_REASONS, type Result } from './links/result.js';
export { addressStateId, isAddressStateHref, ADDRESS_STATE_ID_PATTERN, ADDRESS_STATE_KEY, ADDRESS_STATE_TTL_MS } from './links/address-state.js';
export { LOGIN_ATTEMPT_KEY } from './links/login-attempt.js';
export type { AddressMode, AddressStateOpened, AddressStateOpenResult, AddressStateStore } from './links/address-state.js';
export { isShareSnapshotHref, isShareSnapshotInput, randomShareSnapshotId, SHARE_SNAPSHOT_HREF_MAX_BYTES, SHARE_SNAPSHOT_ID_PATTERN, SHARE_SNAPSHOT_LIVE_LIMIT, SHARE_SNAPSHOT_TTL_MS } from './links/share-snapshot.js';
export type { ShareSnapshotInput, ShareSnapshotIssued, ShareSnapshotOpened, ShareSnapshotOpenFailure, ShareSnapshotOpenResult, ShareSnapshotStore } from './links/share-snapshot.js';
export type { ApprovalAction, ApprovalRequestInfo, ChangeLine, ConditionSetDraft, ConditionSetView, DeniedSavedView, ExpectedVersion, GroupCapabilities, GroupMember, JsonValue, MenuView, MenuViewDraft, MigrateResult, OfficialViewSummarySource, PeopleSearch, SavedView, SavedViewBase, SavedViewContext, SavedViewDeletionReceipt, SavedViewDraft, SavedViewEntry, SavedViewKey, SavedViewKind, SavedViewListItem, SavedViewPatch, SavedViewRestoreReceipt, SavedViewStore, SavedViewSupport, ViewApproval, ViewCapabilities, ViewGroup, ViewGroupEntry, ViewSharing, ViewVisibility } from './links/saved-view.js';
export { CHART_CONFIG_COLORS, CHART_CONFIG_DECIMALS_MAX, CHART_CONFIG_FIELD_MAX, CHART_CONFIG_MEASURES_MAX, invalidChartConfig } from './links/chart-config.js';
export type { ChartConfig, ChartConfigColor, ChartConfigMeasure, ChartValueFormat } from './links/chart-config.js';
export { followHeldSets, heldSelectionProblem, PANEL_INSTANCES_MAX, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCE_TOKEN_MAX, invalidMenuViewPanels, panelOutputRef, readMenuViewPanels } from './links/menu-view-panels.js';
export type { MenuViewPanels, PanelInstance, PanelInstanceInput, PanelInstanceOutput, PanelInstanceSource } from './links/menu-view-panels.js';

export { HierarchyFailure, isHierarchyFailure, type HierarchyNode, type HierarchyPage, type HierarchySource } from './menu/hierarchy.js';
export * from './values/number.js';
export { createSha256, sha256Hex } from './values/sha256.js';
export { EQUIPMENT_ID_MAX, EQUIPMENT_ID_PATTERN, isEquipmentId } from './values/equipment-id.js';

export { PORT_INPUT_PATTERNS, AUDIT_TYPE_TOKEN, MENU_ID_PATTERN, FILTER_TEXT_PATTERN, invalidFilterText } from './adapter/input-patterns.js';

export { pageConditionKeys, isRepeatedPageCondition } from './menu/page-conditions.js';
export type { EndpointId, PageConditionCategory, PageConditions, PageConditionOption, PageConditionOptionSource, PageConditionOptionsResponse, PageConditionGroupedOptionsResponse, PageConditionTreeSource } from './menu/page-conditions.js';

export type { AnalysisSelection, AnalysisSelectionShape, AnalysisSelectionUse, PanelBinding, PanelContextKey, PanelDeclaration, PanelInputBinding, PanelInputs, PanelOutputBinding } from './menu/panels.js';
export { DATE_SELECTION_DIMENSION, EQUIPMENT_SELECTION_DIMENSION } from './menu/panels.js';
export { CHART_PANEL_DECIMALS, CHART_PANEL_KINDS, CHART_PANEL_OUTPUT_KEY, assignMappingSlot, chartFieldMeta, chartPanelProblem, chartPanelTitle, createChartPanel, mappingSlotProblem, nextChartPanelId, readChartPanel, readChartPanelDraft, sameChartConfig } from './menu/chart-fields.js';
export type { ChartBreakdownDeclaration, ChartMeasureDeclaration, ChartPanelDecimals, ChartPanelDraft, ChartPermissionCheck, ChartPanelKind, ChartPanelProblem, ChartPanelProblemCode, MappingChip, MappingSlot, MenuChartFields, ReadChartPanel } from './menu/chart-fields.js';
export { MIN_GROUP_WIDTH, MAX_GROUP_LABEL_LENGTH, MAX_VIEW_TABLES, MAX_TABLE_KEY_LENGTH, MAX_GROUP_BASIS_LENGTH, MAX_COLUMN_GROUPS, MAX_GROUP_ID_LENGTH, MAX_GROUP_MEMBERS, isStoredColumnGroupItem, isStoredColumnGroups, isTableViewStates } from './links/table-view-state.js';
export type { StoredColumnGroupItem, StoredColumnGroups, TableViewState } from './links/table-view-state.js';

export { COMMENT_BODY_MAX, normalizeCommentDocument, type CommentDocumentResult } from './rich-content/comment-document.js';
export type { RichContentDocument } from './rich-content/sanitize.js';

export { PREVIEW_DELIMITERS, PREVIEW_ENCODINGS, PREVIEW_ERROR_CODES, type FilePreviewErrorCode, type FilePreviewRequest, type FilePreviewWindow } from './attachment-preview.js';
export { ROW_REFERENCE_LIMITS, type RowReference, type RowReferenceRead } from './row-reference.js';

export {
  LOG_ARCHIVE_ENTRY_MAX_BYTES, LOG_ARCHIVE_ENTRY_NAME_MAX, LOG_ARCHIVE_MAX_ENTRIES, LOG_ARCHIVE_MIME_TYPES,
  LOG_ARCHIVE_REFUSALS, isLogArchiveEntries, logArchiveExtension,
  type LogArchiveEntry, type LogArchiveInspection, type LogArchiveRefusal,
} from './adapter/log-archive.js';
export { ROUND_LOG_MAX_FILES, ROUND_LOG_MAX_COMPRESSED_BYTES, LOG_ARCHIVE_TOTAL_MAX_BYTES,
  roundLogBudgetCutoff, roundLogFileRef, roundLogFileResult, roundLogFiles, roundLogRefusal, roundLogSampleSet, roundLogUpload,
  type RoundLogFile, type RoundLogFileDeleteInput, type RoundLogFileDeleteReceipt, type RoundLogFileList, type RoundLogFileResult,
  type RoundLogInspectRow, type RoundLogUpload } from './adapter/log-archive.js';
export { inspectArchiveBytes, openInspectedArchiveEntry } from './adapter/log-archive-inspector.js';
export { ROUND_LOG_ENTRY_PREVIEW_ID, ROUND_LOG_ENTRY_PREVIEW_INVALID, ROUND_LOG_ENTRY_PREVIEW_PARAMS,
  ROUND_LOG_PREVIEW_REFUSALS,
  type RoundLogEntryPreview, type RoundLogEntryPreviewRequest, type RoundLogPreviewRefusal } from './round-log-preview-policy.js';
export { parseRoundLogFileRef, readRoundLogWindow, validRoundLogPreviewParams } from './round-log-entry-preview.js';

export { VALIDATION_WORKER_KIND, VALIDATION_WORKER_KIND_MAX, VALIDATION_WORKER_NAME_MAX, type ValidationWorkerIdentity, type ValidationFileReadQuery } from './worker-identity.js';
export { ROUND_RESULT_SEND_ID, ROUND_RESULT_SEND_KEYS, type RoundResultSendInput, type RoundResultSendReceipt, type RoundResultSent, ROUND_WORKSPACE_ID, ROUND_WORKSPACE_PARAMS, type RoundLogFilesSummary, type RoundWorkspace, type RoundWorkspaceRequest } from './round-workspace.js';
