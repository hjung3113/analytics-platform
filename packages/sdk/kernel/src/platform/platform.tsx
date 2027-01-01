// Public surface of the platform runtime; the code lives in the sibling files (ADR-0090, #713d). Names are listed on purpose so the export surface stays visible.
export { RETURN_CONTEXT_LABELS, UNDO_WINDOW_MS } from './types';
export type { AccessRequestSlot, AccessRequestState, AnalysisActionsProps, AnalysisActionsSlot, DroppedSelection, FeatureEntry, FeatureSlot, HomeTodoSlot, HomeTodoSource, HomeTodoSourceState, HostPlatform, ObjectLink, ObjectLinkOptions, ObjectSelectionLink, ObjectSelectionLinkOptions, LinkOptions, LinkResolution, SelectionLinkResolution, MenuPlatform, NavCountsSlot, NotificationsSlot, PlannedSpace, PlatformSlots, Recent, ReturnContextKey, ReturnOrigin, ScopeControlSlot, ScopeState, SpaceNavSectionSlot, Toast, ToastAction, ToastOptions, UndeclaredMenu, UndeclaredMenusSlot, VocAvailability, VocComposeContext, VocComposeContextItem, VocComposeProps, VocComposeSlot } from './types';
export type { OverlayState } from './contexts';
export { PlatformProvider } from './PlatformProvider';
export { PaneQueryDraftProvider, PaneScreenProvider, SideScreenProvider, type PaneScreen } from './PaneProviders';
export { PlatformLink, useEquipmentAxes, useHostPlatform, useHostPlatformOptional, useOverlayState, usePlatform, usePlatformOptional, useQueryEngine, useScopeValidationId, useUnsavedGuard, useLeaveRequest, useScreenPlace, useRecentLinks, useRecentVisits, useSelectionPortCache, useToastList } from './hooks';

export { useSessionDraft } from './useSessionDraft';
