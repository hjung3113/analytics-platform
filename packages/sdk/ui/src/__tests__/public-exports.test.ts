import { expect, it } from 'vitest';
import * as ui from '../index';
import type { IconButtonProps } from '../index';
import type { ButtonProps, CreateDecisionUndoToastActionOptions, DecisionImpactConfirmDialogProps, DecisionReasonFieldProps, DecisionRuleKind, DecisionUndoToastAction, FormFieldProps, FormLayoutProps, FormSurfaceGuardProps, FormSurfaceOptions, GroupedSelectionGroup, GroupedSelectionItem, GroupedSelectionListProps, GroupedSelectionMessages, GroupedSelectionOptionMessages, GroupedSelectionPreset, KeyboardShortcutProps, LineErrorListMessages, LineErrorListProps, LineValidationError, LineValidationRule, PersonLabelOption, RequiredMarkProps, ShortHashProps, SkeletonBlock, SkeletonBlocksProps, SkeletonRowsProps, StepperProps, UseValidatedSubmitOptions, UseValidatedSubmitResult, ValidateLinesOptions, ValidationErrors } from '../index';

// Types are erased at runtime, so `Object.keys(ui)` cannot see them: this alias fails `tsc` if one stops being exported.
export type PublicTypes = [ButtonProps, IconButtonProps, CreateDecisionUndoToastActionOptions, DecisionImpactConfirmDialogProps, DecisionReasonFieldProps, DecisionRuleKind, DecisionUndoToastAction, FormFieldProps, FormLayoutProps, FormSurfaceGuardProps, FormSurfaceOptions<{ field: string }>, GroupedSelectionGroup, GroupedSelectionItem, GroupedSelectionListProps, GroupedSelectionMessages, GroupedSelectionOptionMessages, GroupedSelectionPreset, KeyboardShortcutProps, LineErrorListMessages, LineErrorListProps, LineValidationError, LineValidationRule, PersonLabelOption, RequiredMarkProps, ShortHashProps, SkeletonBlock, SkeletonBlocksProps, SkeletonRowsProps, StepperProps, UseValidatedSubmitOptions<{ field: string }>, UseValidatedSubmitResult<{ field: string }>, ValidateLinesOptions, ValidationErrors<{ field: string }>];

// An accidental drop or addition changes the platform's public primitive API (06 §13); change this list on purpose.
const PUBLIC_EXPORTS = [
  'Alert', 'AlertDescription', 'AlertTitle',
  'Badge', 'badgeVariants',
  'Button', 'buttonVariants', 'IconButton',
  'DECISION_RULE_KINDS', 'DecisionImpactConfirmDialog', 'DecisionReasonField', 'createDecisionUndoToastAction', 'requiredDecisionReasonError',
  'navRowVariants', 'NavCurrentMarker', 'navDrillAffordance',
  'Checkbox',
  'DetailPanelSlotProvider',
  'Dialog', 'DialogClose', 'DialogContent', 'DialogDescription', 'DialogFooter', 'DialogHeader', 'DialogOverlay', 'DialogPortal', 'DialogTitle', 'DialogTrigger',
  'Dot',
  'DropdownMenu', 'DropdownMenuCheckboxItem', 'DropdownMenuContent', 'DropdownMenuGroup', 'DropdownMenuItem', 'DropdownMenuLabel', 'DropdownMenuPortal', 'DropdownMenuRadioGroup', 'DropdownMenuRadioItem', 'DropdownMenuSeparator', 'DropdownMenuShortcut', 'DropdownMenuSub', 'DropdownMenuSubContent', 'DropdownMenuSubTrigger', 'DropdownMenuTrigger',
  'Input',
  'ToolbarSearchSizeProvider',
  'Label',
  'Popover', 'PopoverAnchor', 'PopoverContent', 'PopoverTrigger',
  'RadioGroup', 'RadioGroupItem',
  'RequiredMark',
  'Select', 'SelectContent', 'SelectGroup', 'SelectItem', 'SelectLabel', 'SelectScrollDownButton', 'SelectScrollUpButton', 'SelectSeparator', 'SelectTrigger', 'SelectValue',
  'Skeleton',
  'ShortHash',
  'StatusBadge', 'Stepper',
  'Table', 'TableCaption', 'TableHeader', 'TableBody', 'TableRow', 'TableHead', 'TableCell',
  'Tabs', 'TabsContent', 'TabsList', 'TabsTrigger',
  'FocusTooltip',
  'Tooltip', 'TooltipContent', 'TooltipProvider', 'TooltipTrigger',
  'cn',
  'copyText',
  'isDevelopment', 'isMacPlatform', 'isProductionEnv',
  'applyMotionPreference', 'motionScroll', 'parseMotionPreference', 'prefersReducedMotion', 'readBrowserMotionPreference',
  'setBrowserMotionPreference', 'subscribeMotion', 'useMotionPreference',
  'readLocalStorage', 'writeLocalStorage',
  'shortcutLabel',
  'useDetailPanelSlot', 'useDetailPanelSlotHost', 'useDetailPanelEscape',
  'useHorizontalOverflow',
  // Moved from FeedbackOps in #442 (ADR-0046/0047).
  'ActiveFilterBar', 'Callout', 'DatePicker', 'DetailPanelFullscreenContext', 'DetailPanelFullscreenToggle', 'DetailPanelHeader', 'DetailPanelHeaderActions', 'DetailPanelReadingColumn', 'DetailPanelSectionNav', 'StatusBadgeFrame', 'DirtyConfirmation', 'EmptyState', 'FieldLabel', 'FieldList', 'FieldRow', 'FormField', 'FormLayout', 'GROUPED_SELECTION_MESSAGES', 'GroupedSelectionList', 'InfoTip', 'LineErrorList', 'ListFilterButton', 'ListShell', 'ListSortButton', 'ListTabs', 'ListToolbar', 'NestedTextBlock', 'PageShell', 'PanelSectionTitle', 'PanelTitleBlock', 'PreviewModal', 'SearchInput', 'useImeEnterGuard', 'useValidatedSubmit', 'validateLines', 'ShellHeader', 'ToolbarKicker', 'UndoToast', 'WorkbenchShell', 'useDetailPanelContent',
  // Re-exported sonner for the analysis board's single <Toaster> and toast.custom() undo (#497).
  'Toaster', 'toast', 'TransientOverlayScope',
  // The surface that owns detail-slot registrants is covered but mounted (ADR-0088, #893 893c2).
  'SurfacePauseScope', 'useSurfacePaused',
  // Domain-neutral parts retained from FeedbackOps in #443 (ADR-0046); ADR-0050 returned the coupled parts.
  // Rich content restored by ADR-0052.
  'RichEditor', 'AttachButton', 'RichContentRenderer', 'AttachmentRef', 'Mention', 'richContentPlainText', 'COMMENT_BODY_MAX',
  'SeverityIndicator', 'ProgressMeter', 'UserAvatar', 'UserChip', 'disambiguateLabels', 'disambiguatePersonLabels', 'personFallbackLabel', 'personLabel', 'personLoginId', 'samePersonLoginId', 'shortestUniqueIdSuffix', 'ObjectRow', 'ListTable', 'ListTableRow', 'ListTableCell', 'ListTableLowerLine', 'ListTableLoadingRow', 'FactLine', 'Fact', 'RowSelectionBar', 'PermissionBlockedPanel',
  // Opened for the feature screens' `@ap/feature-ui` thin re-export (its consumer; ADR-0046). `TabsListBase`/`TabsTriggerBase` are the unwrapped shadcn tabs.
  'AlertDialog', 'AlertDialogAction', 'AlertDialogCancel', 'AlertDialogContent', 'AlertDialogDescription', 'AlertDialogFooter', 'AlertDialogHeader', 'AlertDialogOverlay', 'AlertDialogPortal', 'AlertDialogTitle', 'AlertDialogTrigger',
  'Avatar', 'AvatarFallback', 'AvatarImage',
  'Card', 'CardContent', 'CardDescription', 'CardFooter', 'CardHeader', 'CardTitle',
  'Combobox', 'ColorField', 'ColorPalette', 'parseHexColor',
  'MultiCombobox',
  'HoverCard', 'HoverCardContent', 'HoverCardTrigger',
  'Sheet', 'SheetClose', 'SheetContent', 'SheetDescription', 'SheetFooter', 'SheetHeader', 'SheetOverlay', 'SheetPortal', 'SheetTitle', 'SheetTrigger',
  'Textarea', 'ToggleGroup', 'ToggleGroupItem', 'DialogContentBare', 'TabsListBase', 'TabsTriggerBase',
  'KeyboardShortcut', 'SkeletonBlocks', 'SkeletonRows',
  'FORM_SURFACE_MESSAGES', 'FormSurfaceHost', 'FormSurfaceSubmit', 'requestFormExit', 'useFormSurface',
  'DIALOG_CONTENT_MOTION', 'POPPER_CONTENT_MOTION', 'SCRIM_MOTION', 'SELECT_CONTENT_MOTION', 'SHEET_CONTENT_MOTION', 'readMotionTiming', 'useListMotion', 'useIsTruncated', 'isToastTarget', 'useMovableHost', 'canTakeFocus', 'isFocusUnclaimed', 'listenForFocusClaim', 'notifyFocusLayoutSettled', 'setLastFocusHolder', 'useFocusHome', 'useRowRemoval',
  'useActionBatch', 'formatRetryAfterSeconds', 'rateLimitedMessage', 'RATE_LIMIT_TITLE',
];

it('pins the @ap/ui public export names', () => {
  expect(Object.keys(ui).sort()).toEqual([...PUBLIC_EXPORTS].sort());
});
