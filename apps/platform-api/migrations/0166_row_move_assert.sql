-- #3764: Abort a row move and its transaction when the source and destination counts disagree.
-- Rollback: none for the backend (additive); DROP FUNCTION platform.row_move_assert(int, int) with the release that removes it.
CREATE FUNCTION platform.row_move_assert(deleted int, inserted int)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF deleted IS DISTINCT FROM inserted THEN
    RAISE EXCEPTION 'row_move_incomplete: removed %, inserted %', deleted, inserted USING ERRCODE = 'P0001';
  END IF;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION platform.row_move_assert(int, int) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION platform.row_move_assert(int, int) TO platform_app;
