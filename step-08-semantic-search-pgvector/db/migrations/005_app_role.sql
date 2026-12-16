-- Step 6: the role the Worker connects as (through Hyperdrive), with least privilege.
--
--   neondb_owner   runs migrations and seed scripts (from your computer). Made in the Neon console,
--                  so it has BYPASSRLS: it must never be what the Worker uses.
--   stockroom_app  what the Worker uses. Reads the business tables, can add orders, and nothing
--                  else: no schema changes, no DELETE, no TRUNCATE, and NO BYPASSRLS.
--
-- The role is created here in SQL, not in the Neon console, on purpose: a role made in the console
-- joins neon_superuser and gets BYPASSRLS, which would skip every row-level security policy.
-- It has no password yet: scripts/set-app-password.ts sets one per branch, so no password is in git.

DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
		CREATE ROLE stockroom_app LOGIN NOINHERIT NOBYPASSRLS;
	END IF;
	-- If the role already existed, it must not have powers the Worker shouldn't. (Neon lets only its
	-- own superuser change these, so the migration checks them and stops instead of changing them.)
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app'
	           AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
		RAISE EXCEPTION 'stockroom_app has more power than it should (superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION). Drop it and run the migration again.';
	END IF;
END
$$;

-- Nobody but the owner may create objects in these schemas.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public, staging TO stockroom_app;

-- Reading: the five business tables, and the flat spreadsheet for compare_designs.
GRANT SELECT ON categories, products, customers, orders, order_items TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;
-- Writing: only what create_order needs. Customers, products and categories stay read-only.
GRANT INSERT ON orders, order_items TO stockroom_app;

-- New order numbers. One sequence for all companies is fine, because the key is (org_id, order_id);
-- it starts above every existing order so a new one never collides.
CREATE SEQUENCE IF NOT EXISTS order_id_seq;
SELECT setval('order_id_seq', greatest((SELECT coalesce(max(order_id), 0) FROM orders), 1000));
GRANT USAGE ON SEQUENCE order_id_seq TO stockroom_app;

-- Row-level security doesn't apply to TRUNCATE, which empties a table for EVERY company at once.
-- The app role never had it; take it from the owner too, so a slip in a script can't do it.
REVOKE TRUNCATE ON categories, products, customers, orders, order_items, staging.flat_sales FROM PUBLIC, CURRENT_USER;
