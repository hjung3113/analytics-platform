export { createBrowserLocation, createBasePathLocation, type PlatformLocation } from './context/location';
export { drillEntryPage, useDrill, type DrillInvalid, type DrillLevelState, type DrillNavigationOptions, type DrillState, type DrillTrailStep } from './context/drill';
export { ANALYSIS_SELECTION_MAX_VALUES, AnalysisSelectionInstances, analysisSelectionParam, parseAnalysisSelection, useAnalysisSelectionChips, useAnalysisSelectionInputs, useAnalysisSelectionReader, useAnalysisSelectionOutput, HeldAnalysisSelections, type HeldAnalysisSelection, type AnalysisSelectionChip, type AnalysisSelectionOutputOptions, type AppliedAnalysisSelection, type ChipSelectionEditor, type ReplaceChipSelection } from './context/analysisSelection';
export type { AnalysisSelectionAvailability, AnalysisSelectionCompare } from './context/analysisSelectionAvailability';
export type { AddressTransition } from './platform/contexts';
export { contractErrorSentence, errorGuidance, formatText, I18nProvider, invalidValueSentence, objectParticle, parseFixedEquipmentLimit, queryMissingSentence, subjectParticle, topicParticle, useI18n, useMessages, type ErrorGuidance, type Key, type Lang, type Text, type TextParams } from './i18n';
export { formatFeedTime, formatListTime, formatSummaryTime, type TimeNotationOptions } from './notation/time';
export { formatFileSize } from './notation/size';
export { useTimeNotation, type TimeNotation } from './notation/useTimeNotation';
export { classifyMetricInit, type MetricInit } from './registry/metric-init';
export type { CarryProof } from './platform/return-origin';
export { RETURN_CONTEXT_LABELS, PlatformLink, PlatformProvider, usePlatform, usePlatformOptional, useRecentLinks, useRecentVisits, useScopeValidationId, useUnsavedGuard, type MenuPlatform, type AccessRequestSlot, type AccessRequestState, type AnalysisActionsProps, type AnalysisActionsSlot, type DroppedSelection, type FeatureEntry, type FeatureSlot, type HomeTodoSlot, type HomeTodoSource, type HomeTodoSourceState, type ObjectLink, type ObjectLinkOptions, type ObjectSelectionLink, type ObjectSelectionLinkOptions, type LinkOptions, type LinkResolution, type SelectionLinkResolution, type NavCountsSlot, type NotificationsSlot, type PlannedSpace, type PlatformSlots, type Recent, type ReturnContextKey, type ReturnOrigin, type ScopeControlSlot, type SpaceNavSectionSlot, type ScopeState, type Toast, type ToastAction, type ToastOptions, type UndeclaredMenu, type UndeclaredMenusSlot, type VocComposeContext, type VocComposeContextItem, type VocAvailability, type VocComposeProps, type VocComposeSlot } from './platform/platform';
export type { UnsavedGuardOptions } from './platform/navigationGuard';
export { useSavedViewSupport, diagnoseSavedView } from './saved-view';
export { useTabWork, type PlaceDestination, type TabWork, type WorkFacts, type WorkLoses } from './platform/useTabWork';
export { useSavedViewPanels, type SavedViewPanelsOutcome, type UnsavedPanels } from './saved-view/useSavedViewPanels';
export { useSavedViewOpened } from './saved-view/useSavedViewOpened';
export { followInput, followInstead, freePanelId, holdInput, holdsSelection, namesInstance, resolveHeldInputs } from './saved-view/panel-graph';
export { customGroupItemId, customGroupMembers, customGroupReadState, expandCustomGroups } from './saved-view/expand-custom-groups';
export type { ExpandCustomGroupsInput, ExpandCustomGroupsResult } from './saved-view/expand-custom-groups';
export type { DiagnoseCode, DiagnoseContext, DiagnoseReason, Migration, SavedViewDiagnosis } from './saved-view';
export { IsolatedMenuReadProvider } from './query/IsolatedMenuReadProvider';
export { useMenuAction, type MenuActionState } from './query/action';
export { useScreenReadRetry } from './platform/hierarchy-refresh';
export { useEndpointRefreshEpoch, useEntityAudit, useEntityQuery, useMenuFetch, useMenuQuery, usePlatformQuery, type AuditMore, type AuditMoreError, type AuditMoreLast, type AuditMoreStatus, type MenuFetch, type MenuQueryOptions, type MenuQueryState, type PlatformQueryOptions, type QueryState, type QueryStatus, type RequestState } from './query/query';
export { useProtectedPlatformQuery, type ProtectedPlatformQueryOptions } from './query/protected-query';
export { useProtectedRead, type ProtectedRead, type ProtectedReadOptions } from './query/protected-read';
export { useProtectedCursorList, type ProtectedCursorList, type ProtectedCursorListOptions } from './query/cursor-paging';
export { useProtectedChunks, type ProtectedChunkDescriptor, type ProtectedChunkPart, type ProtectedChunks, type ProtectedChunksOptions } from './query/chunks';
export { CONTEXT_LABELS } from './context/contextLabels';
export {
  CUSTOM_GROUP_LABELS, createRegistry, isBoardPath, PAGE_TYPE_LABELS, pathFor, routeParamNames, RegistryError,
  type AnyGroupId, type GroupDef, type MenuEntry, type MissingLinkTarget, type ModuleGroupDef, type ModuleMenuEntry, type PageProps, type PlatformGroupDef, type MenuSuccessor, type PlatformMenuEntry, type Registry, type RetiredMenu, type RouteMatch, withPagePreset,
} from './registry/registry';
export { mountModule, type MountOptions } from './registry/module';

export { useEquipmentAxes, UNDO_WINDOW_MS } from './platform/platform';
export { usePreferenceController, usePreferenceState } from './platform/preferenceContext';
export type { PreferenceController, PreferenceFailure, PreferenceState, PreferenceWriteOptions } from './platform/preferenceController';
export { labelledCondition } from './context/equipmentAxes';

export { useConditionPreset, useQueryContext, type ConditionPresetView } from './query/condition-preset';
export { useQueryDraft, type QueryDraft, type QueryMissing } from './query/query-draft';
export { useAxisOptions, useEquipmentFacts, useEquipmentSearch, useResolvedSelection } from './scope/selection-ports';
export type { PortContext, PortFailure, PortStatus, AxisOptionsParams, EquipmentSearchParams, PortPageResult, ResolvedSelectionParams, ResolvedSelectionResult } from './scope/selection-ports';


export { useSessionDraft } from './platform/useSessionDraft';
export { useSideBySide } from './platform/useOpenBeside';
export { lookupPeopleNames } from './people/lookupPeopleNames';
export { PeopleNamesScope, useActorLabels, usePeopleNames } from './people/usePeopleNames';

export { PAGE_CONDITION_EMPTY, PAGE_CONDITION_LIMITS, PageConditionError, decodePageConditions, encodePageConditions, summarizePageConditions, derivePageConditionExtension } from './query/page-conditions';
export type { PageConditionMenu, PageConditionIssueReason, PageConditionSummaryItem, PageConditionSummaryIssue, PageConditionRange, PageConditionValue, PageConditionValues, PageConditionIssue, DecodedPageConditions, PageConditionExtension, PageConditionSummaryInput } from './query/page-conditions';

export { disabledReason, projectQueryInputs, projectDisplayInputs, panelQueryIdentity } from './registry/panel-inputs';
export type { RegisteredPanel } from './registry/panels';
export { LentPanel, useLentPanel, type LentPanelOptions, type LentPanelProps, type LentPanelRegistration } from './registry/LentPanel';
export type { LentPanelBindingValues, LentPanelReason, LentPanelVerdict, RegisteredLentPanel } from './registry/lent-panels';
export { screenModule } from './platform/screen-module';

export { usePlatformSelector, usePageParam, usePageParams } from './platform/subscriptions';
