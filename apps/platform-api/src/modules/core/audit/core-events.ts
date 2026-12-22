// The audit events of the platform itself. A product's events live in that product module's `audit-events.ts`.

import {
  ACTOR_ROLE_AUDIT_EVENT_DETAIL_SCHEMAS,
  ANALYTICS_AREA_AUDIT_EVENT_DETAIL_SCHEMAS,
  API_TOKEN_AUDIT_EVENT_DETAIL_SCHEMAS,
  ATTACHMENT_AUDIT_EVENT_DETAIL_SCHEMAS,
  ENTITY_LINK_AUDIT_EVENT_DETAIL_SCHEMAS,
  MANAGED_SYSTEM_AUDIT_EVENT_DETAIL_SCHEMAS,
  PERMISSION_AUDIT_EVENT_DETAIL_SCHEMAS,
  PLATFORM_NOTICE_AUDIT_EVENT_DETAIL_SCHEMAS,
  PLATFORM_SAVED_VIEW_AUDIT_EVENT_DETAIL_SCHEMAS,
  PLATFORM_SHARE_SNAPSHOT_AUDIT_EVENT_DETAIL_SCHEMAS,
  WORKSPACE_SETTINGS_AUDIT_EVENT_DETAIL_SCHEMAS,
} from '@ap/feature-shared/core';

import { defineAuditEvents, joinAuditEvents } from './event-table.js';

export const CORE_AUDIT_EVENTS = joinAuditEvents(
  defineAuditEvents(PERMISSION_AUDIT_EVENT_DETAIL_SCHEMAS, {
    permission_group_created: 'create',
    permission_group_updated: 'update',
    permission_group_archived: 'retire',
    permission_group_shared: 'update',
    permission_department_rule_created: 'create',
    permission_department_rule_deleted: 'delete',
    rule_grant: 'update',
    rule_revoke: 'retire',
    permission_requested: 'create',
    permission_approved: 'update',
    permission_rejected: 'update',
    permission_needs_more_info: 'update',
    permission_denied: 'update',
    permission_more_info_submitted: 'create',
    permission_request_updated: 'update',
    permission_request_cancelled: 'update',
    permission_revoked: 'retire',
    permission_deny_revoked: 'retire',
    permission_granted: 'update',
  }),
  defineAuditEvents(MANAGED_SYSTEM_AUDIT_EVENT_DETAIL_SCHEMAS, {
    managed_system_registered: 'create',
    managed_system_updated: 'update',
    managed_system_archived: 'retire',
  }),
  defineAuditEvents(ANALYTICS_AREA_AUDIT_EVENT_DETAIL_SCHEMAS, {
    analytics_area_registered: 'create',
    analytics_area_updated: 'update',
    analytics_area_archived: 'retire',
  }),
  defineAuditEvents(ATTACHMENT_AUDIT_EVENT_DETAIL_SCHEMAS, {
    attachment_uploaded: 'create',
    attachment_read: 'update',
  }),
  defineAuditEvents(ENTITY_LINK_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'entity_link.created': 'create',
    'entity_link.detached': 'delete',
  }),
  defineAuditEvents(WORKSPACE_SETTINGS_AUDIT_EVENT_DETAIL_SCHEMAS, {
    workspace_settings_updated: 'update',
  }),
  defineAuditEvents(PLATFORM_SAVED_VIEW_AUDIT_EVENT_DETAIL_SCHEMAS, {
    saved_view_official_requested: 'create',
    saved_view_official_approved: 'update',
    saved_view_official_rejected: 'update',
    saved_view_official_revoked: 'retire',
    saved_view_official_withdrawn: 'retire',
    saved_view_visibility_changed: 'update',
    saved_view_deleted: 'delete',
    saved_view_restored: 'update',
    saved_view_group_created: 'create',
    saved_view_group_updated: 'update',
    saved_view_import_submitted: 'create',
  }),
  defineAuditEvents(PLATFORM_SHARE_SNAPSHOT_AUDIT_EVENT_DETAIL_SCHEMAS, {
    share_snapshot_issued: 'create',
    share_snapshot_revoked: 'retire',
  }),
  defineAuditEvents(ACTOR_ROLE_AUDIT_EVENT_DETAIL_SCHEMAS, {
    actor_role_changed: 'update',
  }),
  defineAuditEvents(PLATFORM_NOTICE_AUDIT_EVENT_DETAIL_SCHEMAS, {
    platform_notice_created: 'create',
    platform_notice_updated: 'update',
    platform_notice_deleted: 'delete',
    platform_notice_restored: 'update',
  }),
  defineAuditEvents(API_TOKEN_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'api_token.issue': 'create',
    'api_token.revoke': 'retire',
    'api_token.auth_failed': 'update',
    'api_token.session_required_denied': 'update',
  }),
);

export type CoreAuditEvent = keyof typeof CORE_AUDIT_EVENTS;
