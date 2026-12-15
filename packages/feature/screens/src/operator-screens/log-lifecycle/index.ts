export { MissingModelRegistration } from '../../features/log-lifecycle/MissingModelRegistration';
export { ModelsScreen, ProtectedModelsScreen, MODEL_SEARCH_MAX_LENGTH } from '../../features/log-lifecycle/ModelsScreen';
export { ProjectScreen, workspaceRoundPanelAddress } from '../../features/log-lifecycle/ProjectScreen';
export { isWorkspaceStage } from '../../features/log-lifecycle/workspace-stages';
export { RequestsScreen } from '../../features/log-lifecycle/RequestsScreen';
export type { Project, Round, RoundDetail, ProjectSoftwarePickerProps, RequestRow, RequestDetail, RuleResult, Opinion, OpinionListRow, QueueStatus, GateDecision, CursorPage, ValidationIssueRow, ValidationIssueState, ValidationIssueDetail, IssueOccurrence, DiscussionComment, IssueHistoryEvent, LifecycleApi, ProtectedLifecycleApi, SharedLifecycleRead, Presentation, ProtectedPresentation, ScreenProps, Model, ProjectEvent, Column, TableParts, DrawerParts, Params, ReadState, Action, WriteResult, VfItemDetailParts } from '../../features/log-lifecycle/contracts';
export { MenuQueryHost } from '../../lib/host/MenuQueryHost';
export { isRequestPeriodValue } from '../../features/log-lifecycle/requestPeriod';
export { STAGE_LABEL, STAGE_TEXT, STATE_TEXT, GATE_LABEL, GATE_TEXT, ISSUE_STATE_TEXT, isClosedProjectStage } from '../../features/log-lifecycle/contracts';
export { VF_CHOICE_BY_CLASS, VF_DECISION_CLASSES, VF_LEGACY_CLASS_BY_CHOICE, VF_RECOMMENDATION_AGREEMENT_REASON, type VfDecisionClass } from '@ap/feature-shared';
export { VF_CHOICES, VF_EXCEPTIONS } from '../../features/log-lifecycle/VfReview.types';
export type { VfBinding, VfBlock, VfChoice, VfConflictCode, VfDecision, VfDetail, VfDraft, VfException, VfFilter, VfFollowup, VfFrozenDecision, VfReference, VfReview, VfRow, VfTarget } from '../../features/log-lifecycle/VfReview.types';
export { postSaveItemId, useVfWriteController } from '../../features/log-lifecycle/VfWriteController';
export type { VfWriteController, VfWriteControllerOptions } from '../../features/log-lifecycle/VfWriteController';
export { useVfAccess, VfDecisionBadges, withdrawal } from '../../features/log-lifecycle/VfReviewPanel';
// #3809: the VF item detail moved to the log-models menu (ADR-0133 move); it keeps the screen's copy, rules and write owner.
export { formatModelLabel, HeldRegion, ReadView, WriteError } from '../../features/log-lifecycle/presentation';

export { formText, projectText, sharedText, writeErrorText } from '../../features/log-lifecycle/messages';
export { vfText } from '../../features/log-lifecycle/VfReview.messages';
export { sameVfBinding, vfConflictCode, vfReasonTooLong, vfReasonValidationError, type VfReasonUnit } from '../../features/log-lifecycle/VfReviewConflict';
export { PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, parseResultRecipient, projectMaterialDeleteReason, reasonNamesFile, type ProjectMaterial, type ProjectMaterials } from '@ap/feature-shared';
export { EvidenceExcerptDrawer, EvidenceExcerptText } from '../../features/log-lifecycle/EvidenceExcerptDrawer';
export { ProjectRegistrationFields } from '../../features/log-lifecycle/ProjectRegistrationFields';
export { combineAdmissions, nextStepDecision, readAdmission, type Admission, type NextStepDecision } from '../../features/log-lifecycle/readAdmission';
export type { ProjectOwnerInput, ProjectRegistrationInput } from '../../features/log-lifecycle/contracts';

export { assertSubject, evaluateSubject, proveRead, requireRight, type SubjectHandle } from '../../features/log-lifecycle/readAdmission';
export { useSubject } from '../../features/log-lifecycle/protectedSubject';
