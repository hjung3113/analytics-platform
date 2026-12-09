-- Requester-visible refusal (#3764, WP-4). The requester reads why a request was REJECTED and learns that it was explicitly DENIED:
-- one more read-only audit projection next to core.latest_permission_request_question, same owner role and grants (0131 pattern).
-- The reason of an explicit deny is the operator's record and never leaves this function (docs api/permissions.md: no deny-reason
-- leakage into requester detail): a denied event returns outcome 'denied' with a NULL reason. The caller authorizes the owner first.
-- Rollback: DROP FUNCTION core.latest_permission_request_decision(uuid,uuid).
GRANT CREATE ON SCHEMA core TO platform_core_audit_reader_owner;
--> statement-breakpoint
SET ROLE platform_core_audit_reader_owner;
--> statement-breakpoint
CREATE FUNCTION core.latest_permission_request_decision(p_workspace uuid, p_request uuid)
RETURNS TABLE (outcome text, reason text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE a.event_type WHEN 'permission_rejected' THEN 'rejected' ELSE 'denied' END,
    CASE a.event_type WHEN 'permission_rejected' THEN a.detail->>'reason' END,
    a.created_at FROM core.audit_log a
  WHERE a.workspace_id = p_workspace AND a.subject_type = 'permission_request'
    AND a.subject_id = p_request AND a.event_type IN ('permission_rejected', 'permission_denied')
  ORDER BY a.created_at DESC, a.id DESC LIMIT 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.latest_permission_request_decision(uuid,uuid) FROM PUBLIC, platform_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION core.latest_permission_request_decision(uuid,uuid) TO platform_app;
--> statement-breakpoint
RESET ROLE;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA core FROM platform_core_audit_reader_owner;
