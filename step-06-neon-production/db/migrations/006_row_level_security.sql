-- Step 6: row-level security (RLS), the database's own guard behind the tool code (book 19.8, 19.9).
--
-- Every request sets the company for its transaction (src/db.ts, forTenant):
--     SELECT set_config('app.tenant_id', <company from the verified token>, true)
-- and on every business table this policy then decides which rows exist for that transaction:
--     USING       reads, updates, deletes: only rows of the company that was set
--     WITH CHECK  writes: a new or changed row must belong to that company
--
-- current_setting('app.tenant_id', true) is NULL when no company was set, and org_id = NULL is
-- never true: a query that forgot to set the company sees NO rows (it fails closed, not open).
--
-- ENABLE turns the policies on; FORCE applies them to the table's owner as well. The policy has no
-- "TO <role>", so it binds every role: a role without BYPASSRLS can't step around it.

DO $$
DECLARE
	t text;
BEGIN
	FOREACH t IN ARRAY ARRAY['categories', 'products', 'customers', 'orders', 'order_items', 'staging.flat_sales'] LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
		EXECUTE format(
			'CREATE POLICY company_rows ON %s
			   USING      (org_id = current_setting(''app.tenant_id'', true))
			   WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
			t
		);
	END LOOP;
END
$$;
