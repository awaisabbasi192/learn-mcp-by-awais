-- Step 7: which database each company lives in, and each company's own settings.
--
-- These migrations run on EVERY tenant database (npm run db:migrate:all): the shared one and each
-- enterprise company's dedicated one, so all of them always have the same tables.

-- The tenant router's map (read in src/tenant.ts). Only the SHARED database's copy is used: it is
-- where the router looks a company up before it knows where its data lives.
--   tier      shared      → the shared database, with row-level security (most companies)
--             enterprise  → a dedicated Neon database, for a client who pays for its own
--   database  the Worker's Hyperdrive binding for that database. Fixed choices, so a row can
--             never point the router at something the Worker doesn't have.
-- A company with no row here is shared: that's the default for every new sign-up.
CREATE TABLE tenants (
	org_id     text PRIMARY KEY,
	tier       text NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'enterprise')),
	database   text NOT NULL DEFAULT 'HYPERDRIVE' CHECK (database IN ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
	CHECK ((tier = 'shared') = (database = 'HYPERDRIVE'))
);

-- Per-company settings (get_company_settings / update_company_settings). One row per company,
-- created on first change; until then the tools show the defaults.
CREATE TABLE company_settings (
	org_id               text PRIMARY KEY,
	currency             text          NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
	fiscal_year_start    int           NOT NULL DEFAULT 7 CHECK (fiscal_year_start BETWEEN 1 AND 12),
	sales_threshold      numeric(12,2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
	updated_at           timestamptz   NOT NULL DEFAULT now(),
	updated_by           text          NOT NULL
);

-- The same guard as every business table (migration 006): forced, for every role, reads and writes.
DO $$
DECLARE
	t text;
BEGIN
	FOREACH t IN ARRAY ARRAY['tenants', 'company_settings'] LOOP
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

-- The Worker may read its own tenant row (never change its tier) and read or save its settings.
GRANT SELECT ON tenants TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC, CURRENT_USER;
