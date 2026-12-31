export type { ChartChrome, ChartChromeOptions } from './chart/chartChrome';
export { TreeMatrix, type TreeMatrixProps } from './matrix/TreeMatrix';
export { MatrixLevelOrder, type MatrixLevelOrderProps } from './matrix/MatrixLevelOrder';
export { MatrixEmphasisBar, type MatrixEmphasisBarProps } from './matrix/MatrixEmphasisBar';
export { MatrixToneLegend, type MatrixToneLegendProps } from './matrix/MatrixToneLegend';
export type { MatrixCellTone } from './matrix/tones';
export { sameValueRule, type MatrixValueOf } from './matrix/emphasis';
export type { MatrixNode, MatrixColumn, MatrixWindowQuery, MatrixWindow, MatrixEmphasisRule, MatrixCell } from '@ap/contracts';
export type { ChartBounds, ChartBoundLabels } from './chart/chartBounds';
export type { ChartStatus, ChartRowGroups } from './chart';
export { orderRows, type OrderableRow, type RowOrderOptions, type RowOrderResult, type RowOrderSort } from './chart/rowOrder';
export type { CategoryTopN } from './chart/categoryTopN';
export { AnalysisChart, type AnalysisChartProps, type ChartSpec, type DonutSpec, type DonutSlice, type ScatterPoint, type ScatterSpec, type TimeScatterSpec, type BoxStats, type BoxPlotSpec, type ParetoSpec, type TopNBarSpec, type TopNBarItem, type HistogramSpec, type HistogramBin } from './chart/AnalysisChart';
export type { HeatmapSpec, HeatmapCell, HeatmapCategory } from './chart/heatmapOption';
export type { SankeyItem, SankeyPath, SankeyPlace, SankeySelection, SankeySpec, SankeySteppedTotal, SankeyTotal, SankeyVisit } from './chart/sankeySpec';
export { resolveChartConfig, type ChartConfigProblem, type ChartConfigRow, type ChartFieldMeta, type ResolveChartConfigResult, type ResolvedChartFrame } from './chart/resolveChartConfig';
export { AnalysisChartFrame, type AnalysisChartFrameProps, type AnalysisChartVerticalOptions, type AnalysisChartHorizontalOptions, type ChartSeries, type ChartPoint, type ChartPointAction, type ChartSelectionAction } from './chart/AnalysisChartFrame';
export { SmallMultiplesGrid, type SmallMultiplesGridProps, type SmallMultiplesSortOption, type SmallMultiplesTableColumn, type SmallMultiplesTableOptions, type SmallMultiplesTableRow } from './chart/SmallMultiplesGrid';
export type { SmallMultiplesSeries } from './chart/smallMultiplesPlot';
export type { ChartReferenceMark, ChartReferenceLine, ChartReferenceBand } from './chart/referenceMarks';
export type { NextAnalysisRows, NextAnalysisSourceRows } from './chart/NextAnalysisRowsDrawer';
export { heatmapMinCanvasHeight, rowPitchChartHeight } from './chart/analysisChartGeometry';
export { AuditTimeline, type AuditTimelineProps, type AuditFieldDisplay } from './drawer/AuditTimeline';
export { ActivityStream, type ActivityStreamEntry, type ActivityStreamProps } from './activity/ActivityStream';
export { RichCommentComposer, useCommentFieldErrorText, type RichCommentComposerProps } from './activity/RichCommentComposer';
export { FileAttachButton, type FileAttachBatchDecision, type FileAttachBatchReceipt, type FileAttachBatchDropZoneOptions, type FileAttachHandoffDropZoneOptions, type FileAttachStagedBatch, type FileAttachButtonProps, type FileAttachDropZoneOptions, type FileAttachRejection } from './file-attach/FileAttachButton';
export { FileAttachmentRegion, FileAttachmentEntry, type FileAttachmentRegionProps } from './file-attach/FileAttachmentRegion';
export { useFileAttachments, useFileAttachmentPreview, useFileLinkQueue, attachmentReferenceError, type AttachmentFileRow, type FileAttachmentsOptions, type FileCitationDraft } from './file-attach/useFileAttachments';
export { FileLink, type FileLinkProps } from './file-attach/FileLink';
export { FilePreview, type FilePreviewProps } from './file-preview/FilePreview';
export { RowReferenceChip, type RowReferenceChipProps } from './file-preview/RowReferenceChip';
export type { FilePreviewErrorCode, FilePreviewRequest, FilePreviewWindow } from '@ap/contracts';
export type { FilePreviewFetch } from './file-preview/usePreviewWindows';
export type { FilePreviewInitialRange, FilePreviewRange } from './file-preview/rowRange';
export { useCommentSends, type CommentSend, type CommentSendComposerProps, type CommentSendResult, type CommentSends, type CommentSendsOptions } from './activity/useCommentSends';
export { copyText, useCopyLink } from './state/copyText';
export { DataTrustIndicator } from './state/DataTrustIndicator';
export type { ChartTrust } from './state/trustFormat';
export * from './drawer/DetailDrawer';
export { DetailRegions, useDetailPartLoading, useDetailReading, type DetailRegionsProps } from './drawer/DetailRegions';
export { PanelSettingsDrawer, type PanelSettingsDrawerProps, type PanelSettingsMapping, type PanelSettingsSection } from './workspace/PanelSettingsDrawer';
// Explicit: strokeToken·baseTextStyle stay package-internal (chart plumbing and tests only).
/** @deprecated use '@ap/components/host'; removed next SDK minor */
export { chartTheme } from './chart/EChart';
/** @deprecated use '@ap/components/host'; removed next SDK minor */
export { EChart } from './chart/EChart';
/** @deprecated use '@ap/components/host'; removed next SDK minor */
export { token } from './chart/EChart';
/** @deprecated use '@ap/components/host'; removed next SDK minor */
export { type BrushCursor, type EChartProps } from './chart/EChart';
export * from './filters/PageFilterBar';
export { FilterLine, type FilterLineProps } from './filters/FilterLine';
export { AnalysisSelectionChipZone, type AnalysisSelectionChipZoneFit } from './filters/AnalysisSelectionChipZone';
export { getAnalysisSelectionFilterBadge, resolveAnalysisSelectionFilter, type AnalysisSelectionFilter } from './filters/analysisSelectionFilter';
export { PageConditionCategories, type PageConditionCategoriesProps, type PageConditionOptions, type PageConditionOptionsLoader } from './filters/PageConditionCategories';
export { PageConditionTree, type PageConditionTreeProps } from './filters/PageConditionTree';
export { usePageConditionOptionsLoader, PageConditionOptionsError } from './filters/usePageConditionOptionsLoader';
export * from './table/PlatformDataTable';
export { PastedRowsInput, type PastedRowsColumn, type PastedRowError, type PastedRowsInputHandle, type PastedRowsInputProps } from './table/PastedRowsInput';
export type { PlatformColumnGroup } from './table/PlatformDataTable';
export * from './table/tableUrlWarning';
export { TableQuickSearch, type TableQuickSearchProps } from './table/TableQuickSearch';
export type { FilterValueCheck, LegacyFilterKey, TableFilterOption, TableFilterProblem, TableFilterRead } from './table/tableFilterUrl';
export { FILTER_OP_LABELS } from './table/filterOps';
export { instantToLocalField, localFieldToInstant, type LocalFieldFailure, type LocalFieldResult } from './table/zonedInstant';
export type { InstantEntry } from './table/filterFields';
export { useTableFilterDeclaration } from './table/useTableFilterDeclaration';
export type { TableFilterDeclaration, TableFilterColumnProps } from './table/useTableFilterDeclaration';
export { useClearFiltersAction } from './table/useClearFiltersAction';
export type { ClearFiltersActionOptions } from './table/useClearFiltersAction';
export { RecoverButton } from './state/RecoverButton';
export { AccessRequestEntry, scopeRequestTarget, useAccessRequestSlot, useScopeAccessRequest, type AccessRequestEntryRead } from './state/AccessRequestEntry';
export { useAccessRequestRead, useAccessRequestState } from './state/useAccessRequestState';
export { focusPageFallback } from './state/pageFocus';
export { focusChartPlot } from './chart/useFrameFocus';
export { useCursorWalk, type CursorWalk, type CursorWalkOptions, type CursorWalkPage, type CursorWalkRead } from './state/useCursorWalk';
export { useInPlaceDetail, type InPlaceDetail, type InPlaceDetailControl, type InPlaceDetailOptions, type InPlaceDetailRows } from './state/useInPlaceDetail';
export { checkWorkbook, toWorkbookXlsx, WorkbookError, WORKBOOK_LIMITS, type WorkbookCell, type WorkbookErrorCode, type WorkbookSheet } from './table/workbook';
export { toXlsx, type ExportHeaders } from './table/tableExport';
export { downloadBlob } from './table/download';
export { useWorkbookExport, WorkbookRefusal, type WorkbookExport, type WorkbookExportOptions, type WorkbookExportResult } from './table/useWorkbookExport';
export * from './archetypes/PlatformPage';
export { HeaderOverflowItem } from './archetypes/HeaderOverflowItem';
export { PlatformPageBodyBoundary, PlatformPageHeadCorner, PlatformPageHeadInLine, PlatformPageOneLineHead, PlatformPageTitleLead, useHeaderOverflowDialog, type HeaderOverflowDialogControl } from './archetypes/pageHost';
export * from './RadioGroup';
export { RowAction, type RowActionProps } from './drawer/RowAction';
export { DeferredStatusChangeControl, StatusChangeControl, type DeferredStatusChangeControlProps, type StatusChangeControlProps, type StatusChangeFields, type StatusChangeMessages, type StatusChangeResult, type StatusChangeTarget, type StatusChangeValues } from './status-change/StatusChangeControl';
export { ACTION_OUTCOME_DURATION_MS, useActionOutcome, type ActionOutcome, type ActionOutcomeError, type ActionOutcomeOpen, type ActionOutcomeSpec, type ActionOutcomeUndo } from './action-outcome/useActionOutcome';
export { useWriteAttempts, type WriteAttempt, type WriteAttemptSpec, type WriteAttempts } from './action-outcome/useWriteAttempts';
export * from './state/StatCard';
// Explicit: OutcomeContent stays package-internal (QueryView and PlatformDataTable draw through it; no new public contract).
export { OutcomeView, QueryView, useOutcomeLabel } from './StateView';
export { LoadingBlock, StateMessage } from './state/StateMessage';
export type { QueryPanelOptions } from './state/QueryPanel';

export { ManagementLayout, type ManagementLayoutProps } from './archetypes/ManagementLayout';

export { badgeCountText } from './workspace/PanelBadge';
export { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspacePanel, type PanelWorkspacePersistence, type PanelWorkspacePreset, type PanelWorkspaceProps, type PanelWorkspaceSelectionDrop, type PanelWorkspaceStorage, type WorkspacePanelSplit } from './workspace/PanelWorkspace';
export { workspace } from './workspace/declaration/compile';
export { DeclaredWorkspace, declaredWorkspace, type DeclaredWorkspaceProps } from './workspace/panels/DeclaredWorkspace';
export { column, conditional, named, preset, split, tabs, type WorkspaceAddedRole, type WorkspaceConditionalRole, type WorkspaceMenuItem, type WorkspacePlacement, type WorkspaceRole, type WorkspaceTree } from './workspace/declaration/schema';
export { MadeChartFrame, type MadeChartPanel } from './workspace/panels/MadeChartFrame';
export { panelSlots, type PanelRefusal } from './workspace/panels/model';
export type { OpenPanel } from './workspace/panels/projection';
export { useWorkspacePanels, type WorkspacePanels } from './workspace/panels/useWorkspacePanels';
export { PANEL_RECIPE_ITEM, panelRecipe, type PanelRecipe, type PanelRecipeCode, type PanelRecipeFeature, type PanelRecipeFeatureState, type PanelRecipeHost, type PanelRecipeInput, type PanelRecipeKey } from './panel-recipe/panelRecipe';
export { PanelRecipeBack, PanelRecipeFrame } from './panel-recipe/PanelRecipeBack';
export { changedPanelOptions, PANEL_OPTIONS_COLLAPSE_BELOW, PanelOptionChips, PanelOptions, usePanelOptions, type PanelOption, type PanelOptionChipsProps, type PanelOptionChoice, type PanelOptionsProps, type PanelOptionValues } from './workspace/PanelOptions';
export { PanelAddMenu, usePinnedPanels, type AnalysisPanelAddition, type AnalysisPanelDraft, type PanelAddItem, type PanelAddMenuProps } from './workspace/PanelAdd';
export { usePanelPreview } from './workspace/panelPreview';
export { useRestingValue } from './workspace/useRestingValue';
export { EmbeddedPane, useWorkspacePanelRemove, type WorkspacePanelRemove } from './workspace/panelContext';
export { AnalysisLayout, type AnalysisLayoutProps, type AnalysisSection } from './archetypes/AnalysisLayout';
export { DrillLayout, DrillPath, ReturnLink, type DrillLayoutProps, type DrillPathProps, type DrillRecentScreen, type DrillSibling, type DrillSiblings } from './archetypes/DrillLayout';
export { LegendTree, type LegendTreeNode, type LegendTreeSort, type LegendTreeProps } from './chart/LegendTree';

export { formatQuerySummary, presetOutsideAxes, querySummaryItems, summaryPreset, type QuerySummaryOptions, type QuerySummaryItem, type SummaryPreset } from './filters/querySummary';
export { WorkspaceQueryBarRow } from './archetypes/WorkspaceQueryBar';
export { useReportQueryBarStatus, useRegisterContextEditorFocus, useFocusContextEditor, type QueryBarStatus } from './filters/QueryBarStatus';
export { useCompactPageDensity } from './pageDensity';
export { QueryBarExtensionContext, QueryBarExtensionsProvider, useQueryBarExtension, type QueryBarExtension } from './filters/QueryBarExtension';
export { OrderedIntervalTrack } from './chart/OrderedIntervalTrack';
export { ORDERED_TRACK_RESPONSE_LIMIT, type OrderedIntervalTrackProps, type OrderedTrackLane, type OrderedTrackState, type OrderedTrackItem, type OrderedTrackMarker, type OrderedTrackStatus, type OrderedTrackLoadState } from './chart/orderedIntervalTypes';
export type { ChartExportActionsPolicy } from './chart/ChartImageCopyButton';
export { Timeline, type TimelineProps } from './chart/Timeline';
export type { ChartMenuItem } from './chart/FramePointTools';
export type { ScreenGestureOf, TimelineGesture, TimelinePart } from './chart/timeline/timelineGestures';
export { useTimelineView, type TimelineMove, type TimelineView, type TimelineViewState } from './chart/timeline/timelineView';
export { LaneTimeline, type LaneTimelineProps, type LaneTimelineHandle, type TimelineLane, type TimelineSegment, type TimelineOverlay } from './chart/LaneTimeline';
export { TIMELINE_NO_ROW, type TimelineChunk, type TimelineData, type TimelinePlacement, type TimelineRows, type TimelinePaint } from './chart/timelineTypes';
export { placeTimelineBars, paintTimelineBars, sumTimelineRange, type TimelineColumns, type TimelineRowBasis, type TimelineRangeSums } from './chart/timelineCalc';
export { decodeTimelineChunk, type TimelineChunkDecodeSpec, type TimelineChunkGap, type DecodedTimelineChunk } from './chart/decodeTimelineChunk';
export { useRangeBrush, RANGE_BRUSH_DRAG_THRESHOLD, type AxisRange, type RangeBrush, type RangeBrushOptions, type RangeBrushKey } from './chart/useRangeBrush';
export { findSequenceMatches, findRepeatedSequences, sequenceSteps, itemsInRange, SEQUENCE_MAX_LENGTH, type SequenceLane, type SequenceMatch, type SequenceMatchOptions, type RepeatedSequence, type RepeatedSequenceOptions } from './chart/sequenceMatch';
export { Inspector, type InspectorProps, type InspectorSection } from './inspector/Inspector';

export * from './floating';

export { ViewSelector, type ViewFilter, type ViewSelectorProps, type ViewSelectorState } from './saved-view/ViewSelector';
export { SaveViewDialog, type SaveViewDialogProps, type SaveViewSubmit } from './saved-view/SaveViewDialog';
export { VisibilityOptionsPicker, type VisibilityOption, type VisibilityOptionsPickerProps } from './saved-view/VisibilityOptionsPicker';
export { summarizeContext as summarizeSavedViewContext } from './saved-view/text';
export { failureText } from './saved-view/failureText';
export { ShareTargetPicker, type ShareGroupsState, type ShareMode, type ShareTargetDraft, type ShareTargetPickerProps } from './saved-view/ShareTargetPicker';
export { GroupEditor, type GroupEditorProps } from './saved-view/GroupEditor';
export { ActorName, type ActorNameProps } from './people/ActorName';
export { EntityPicker, type EntityOption, type EntityPickerProps } from './people/EntityPicker';
export { PersonPicker, type PersonPickerProps } from './people/PersonPicker';
export { personLabel, usePeopleSearch, type PeopleSearch, type PeopleSearchState } from './people/people';
export { toggleMember } from './saved-view/people';
export { ViewManagement, type ViewManagementFilter, type ViewManagementProps } from './saved-view/ViewManagement';
export { ApprovalQueue, type ApprovalQueueProps, type ApprovalQueueStatus } from './saved-view/ApprovalQueue';
export type { ApprovalRequestInfo, ViewActionOutcome, ViewDecideHandler, ViewDiagnosis, ViewRevokeHandler } from './saved-view/viewInfo';

export { HierarchyNav, type HierarchyNavProps } from './hierarchy/HierarchyNav';
export { useHierarchyNavState } from './hierarchy/useHierarchyNavState';
export { type HierarchyNavState } from './hierarchy/hierarchyState';
export { ObjectLinks, type ObjectLinksProps } from './archetypes/ObjectLinks';

export { browserPreferenceKey } from './preferences/browserPreference';
export { followScrollOffset, type FollowEnd, type FollowLimit, type ScrollFollowOptions } from './visibleArea';
export { useCollapsePreference, type CollapsePreference, type CollapsePreferenceOptions } from './filters/useCollapsePreference';

export { PageConditionLayer, type PageConditionLayerProps } from './filters/PageConditionLayer';
export type { PageConditionLayerOptions } from './filters/DeclaredPageConditions';

export { FacetedSetDialog, type FacetedSetDialogProps } from './filters/FacetedSetDialog';
export type { FacetedSetFacet, FacetedSetItem, FacetedSetValue } from './filters/facetedSet';
export { ApprovalReviewPanel, type ApprovalReviewPanelProps } from './saved-view/ApprovalReviewPanel';

export { OUTCOME_OPEN_CONDITIONS } from './messages';

export { KernelFormSurfaceHost } from './forms/FormSurface';
export { BatchActionBar, type BatchAction, type BatchActionBarProps, type BatchRowOutcome, type BatchUndoResult } from './table/BatchActionBar';
export { useTableSelection } from './table/useTableSelection';
export { useRowOrderMotion } from './table/useRowOrderMotion';
export { preloadWorkspaceEngines } from './preloadWorkspaceEngines';
export { isProgrammaticFocus, programmaticFocus } from './dock/programmaticFocus';
