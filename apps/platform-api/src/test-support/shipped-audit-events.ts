// The audit events of the shipped server: the core's own and every product table `server.ts` contributes.

import { serverAuditEvents } from '../composition/contributions.js';
import { auditActionsOf } from '../modules/core/audit/index.js';
import { shippedAuditEvents } from '../server.js';

export const SHIPPED_AUDIT_EVENTS = serverAuditEvents({ auditEvents: shippedAuditEvents });
export const SHIPPED_AUDIT_ACTIONS = auditActionsOf(SHIPPED_AUDIT_EVENTS);
