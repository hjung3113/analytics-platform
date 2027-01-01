export { clearAddressStateCache, retireAddressStateSession } from './context/address-state-location';
/**
 * Host entry `@ap/kernel/host` (ADR-0076): the full platform value and the shell-only Providers and helpers.
 * Only the shell, the platform components and the app import it (lint gate); menus use `usePlatform()` from `@ap/kernel`; host modules read only their injected `ModuleHost` (ADR-0053).
 */
export { PaneScreenProvider, PaneQueryDraftProvider, SideScreenProvider, useHostPlatform, useHostPlatformOptional, useOverlayState, useToastList, useLeaveRequest, useScreenPlace, type HostPlatform, type OverlayState, type PaneScreen } from './platform/platform';
export { hierarchyOwner, hierarchyReadOnline, useHierarchyRefreshSubscription } from './platform/hierarchy-refresh';
export { queryRecoveryEvidence } from './query/recovery-evidence';
export { hasRequiredContextAlternative, TARGET_CONTEXT_KEYS } from './query/condition-preset';
export { textFor } from './i18n';
export { isChunkLoadFailure } from './error/chunkFailure';
export { startMenuDownload, startMenuPreload } from './platform/link-preload';
export { isTransientReadError, useAdapterRequest, useChartAnnotationList, useEndpointWatchSnapshot, useKeptAnswers, type KeptAnswers } from './query/query';
export { type PageFocus, type PageNavigation } from './context/pageNavigation';
export { useArrivalFocus, type ArrivalFocusOptions } from './platform/useArrivalFocus';
export { useConfirmedPreference, useToldPreferenceFailures, type ToldPreferenceFailures } from './platform/preferenceContext';
export { useAfterPress } from './platform/useAfterPress';
export { useScreenIdentity } from './platform/useScreenIdentity';
export { useMainTab, useMainTabOptional, useFirstScreenKey, useTabKey, useTabNote } from './platform/useMainTab';
export { useTabDisplay, type TabDisplay } from './platform/useTabDisplay';
export type { TabNote } from './platform/tab-memory';
export { cellOf, drawnPane, readFirst, readPaneScreen, recordPlace, sideIdsOver, sidePlace, type Place } from './platform/tab-stamp';
export { successorScreen } from './platform/retiredMenus';
export { useCarriedPeriod, useOpenBeside, type OpenBeside } from './platform/useOpenBeside';
export { registerMainScrollReset } from './platform/main-scroll';
export { useModuleHost, type ModuleShellPorts } from './registry/module-host';
export { BOARD_PATH, isImplementedMenu, placeableMenus } from './registry/registry';
export { hasDotSegment } from './context/location';
export { drillHistorySummary, drillPlace, drillStepText } from './context/drillValueLabel';
export { useHasRecentScreens, useKeepsRecentScreens, useRecentScreens, type RecentScreenRow, type RecentScreens } from './context/recentScreens';
export { useShareArrival, type ShareArrivalState } from './platform/useShareArrival';
export { buildShareLink, NAVIGATION_URL_MAX_LENGTH, SHARE_LINK_MAX_LENGTH, type ShareLinkFailure, type ShareLinkKind, type ShareLinkResult } from './context/shareLink';
export { admitPaneScreen, canMountPaneScreen, hasPaneAddress, paneHref, withPaneContext } from './context/paneContext';
export { useQueryHistory, type QueryHistory, type QueryHistoryRow } from './query/query-history';
export { captureApplied } from './saved-view/capture';
export { createFirstSave, type FirstSave, type FirstSaveResult } from './saved-view/first-save';
export { useMyMenus, useMyMenuSelectionChange } from './saved-view/my-menus';
export { ScreenContentLoading } from './saved-view/useSavedViews';
export { useSavedViews, type SaveInput, type SavedViews, type SelectOutcome, type Unsupported, type ViewState } from './saved-view';
export { type LeaveRequest } from './platform/navigationGuard';
export { type ScopeSelectorRequest } from './scope/scopeSelectorRequest';
export { useConfirmedSelections, type ConfirmedSelectionsResult, type SelectionConfirmation, type SelectionConfirmStatus } from './scope/selection-ports';
export { useCustomGroupList, type CustomGroupList } from './saved-view/useCustomGroupList';
export { useSavedViewTableState, type SavedViewTableStateResult } from './saved-view/useSavedViewTableState';
export type { Opening } from './saved-view/opening';
export { useHoldsPanels } from './saved-view/useSavedViewPanels';
export { registerLentPanel } from './registry/LentPanel';
export { useOptionalAnalysisSelectionOutput, useAnalysisSelectionChannelName, useAnalysisSelectionLabels, useAnalysisSelectionHoverTarget, useAnalysisSelectionSourceHighlighted, useChartInstanceSelectionOutput } from './context/analysisSelection';
export { prepareSavedViewPreview, SavedViewPreview, useReadOnlyPreviewDisclosureDismissal, useReadOnlyPreviewGestures, useReadOnlyPreviewTabs } from './saved-view/SavedViewPreview';

export { useDownloadAhead, useScreenSessionGeneration, useWriteAttemptContext } from './platform/hooks';
export { BoardFailureScope, useFailurePlace, useLinkEquipmentSelectionNotice } from './platform/hooks';
export { RowActionLinkNoticeLayout } from './platform/equipment-selection-notice';
export type { WriteAttemptStore } from './platform/write-attempts';
export { createScreenModule, preloadScreenFile, screenModuleFor, useScreenModule } from './platform/screen-module';
export { menuAccess } from './registry/menu-access';
export { useHostPlatformSelector, useHostPlatformSelectorOptional, useReadHostPlatform, useReadLiveScreenScope, useSubscribeScreen } from './platform/subscriptions';
export type { ScreenVisit } from './platform/visit';
