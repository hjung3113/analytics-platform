// The audit events of the shipped server: the core's own and every product table `shippedServerContributions` returns.

import { serverAuditEvents } from '../composition/contributions.js';
import type { AppConfig } from '../config.js';
import { auditActionsOf } from '../modules/core/audit/index.js';
import { shippedServerContributions } from '../server.js';

// Only the route and menu callbacks read `config`, and nothing here calls them.
const shipped = shippedServerContributions({ config: {} as AppConfig });

/** The product tables as the core builder receives them. */
export const SHIPPED_AUDIT_EVENT_TABLES = shipped.auditEvents;
export const SHIPPED_AUDIT_EVENTS = serverAuditEvents(shipped);
export const SHIPPED_AUDIT_ACTIONS = auditActionsOf(SHIPPED_AUDIT_EVENTS);
