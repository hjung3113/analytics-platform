// `@ap/feature-shared/core`: the platform vocabulary and wire definitions the core server uses. A file under `src/core/`
// imports nothing outside it, by value or type (boundary rule 17). A closed list here may name a product
// when it backs a stored value or check constraint; a product record's wire shape, statuses and rules stay outside.
export * from './enums/actors.js';
export * from './enums/attachments.js';
export * from './enums/capabilities.js';
export { CAPABILITY_LABELS, CAPABILITY_LABELS_EN } from './enums/capability-labels.js';
export * from './enums/core.js';
export * from './enums/permissions.js';
export * from './enums/platform.js';
export * from './audit/actor-role.js';
export * from './audit/analytics-area.js';
export * from './audit/api-token.js';
export * from './audit/attachments.js';
export * from './audit/entity-link.js';
export * from './audit/managed-system.js';
export * from './audit/permission.js';
export * from './audit/platform-notice.js';
export * from './audit/platform-saved-view.js';
export * from './audit/platform-share-snapshot.js';
export * from './audit/workspace-settings.js';
export * from './auth/list-actors.js';
export { SESSION_ACTOR_HEADER } from './auth/session-actor.js';
export * from './coverage-thresholds.js';
export * from './entity-links.js';
export * from './errors/codes.js';
export { FILE_NAME_MATCH_MIN_CHARS, reasonHasEmail, reasonNamesFile } from './file-delete-reason.js';
export * from './list-page.js';
export * from './managed-system-diagnostics.js';
export * from './notifications.js';
export * from './permissions/index.js';
export * from './platform-systems.js';
export * from './recovery-categories.js';
export * from './registry-lists.js';
export { SECRET_PATTERNS, findSecretPattern, looksSecret } from './secret-text.js';
export { unsafeText } from './text-safety.js';
