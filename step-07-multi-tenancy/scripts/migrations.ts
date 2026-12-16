// The Neon migration runner and the demo-data copier, used by the npm scripts and by the tests.
//
// A migration is a numbered SQL file in db/migrations/ (001_..., 002_...). Each one runs ONCE,
// in order, inside a transaction: if any statement fails, the whole file is undone and nothing
// is recorded. The table schema_migrations remembers which files have run.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClientBase } from "pg";

export async function applyMigrations(db: ClientBase, dir: string): Promise<string[]> {
	await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
		name       text PRIMARY KEY,
		applied_at timestamptz NOT NULL DEFAULT now()
	)`);
	const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
	// Sorted by name, so 001 runs before 002. The number prefix is what fixes the order.
	const files = (await readdir(dir)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
	const applied: string[] = [];
	for (const file of files) {
		if (done.has(file)) continue;
		const sql = await readFile(join(dir, file), "utf8");
		try {
			await db.query("BEGIN");
			await db.query(sql);
			await db.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
			await db.query("COMMIT");
		} catch (error) {
			await db.query("ROLLBACK");
			throw new Error(`Migration ${file} failed, so it was rolled back: ${(error as Error).message}`);
		}
		applied.push(file);
	}
	return applied;
}

// The tables that hold a company's sales, in an order that respects the foreign keys.
const COMPANY_TABLES = ["staging.flat_sales", "categories", "products", "customers", "orders", "order_items"] as const;

// Sets the company for the rest of the current transaction, exactly as the Worker does
// (src/db.ts). Row-level security is FORCED on the business tables, so scripts set it too.
export async function setTenant(db: ClientBase, orgId: string): Promise<void> {
	await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

// Copies the demo company's sales into another company, so a signed-in user sees data.
// Safe to run twice: rows that already exist are skipped. IDs stay the same, which is fine
// because the company is part of every key.
//
// Row-level security allows only one company per moment, so each table is copied in two moves:
//   company = demo-company → read its rows as JSON (with org_id already changed to the target)
//   company = target       → insert them, which WITH CHECK allows because they are now the target's
export async function copyDemoData(db: ClientBase, targetOrgId: string): Promise<Record<string, number>> {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(targetOrgId)) throw new Error("That doesn't look like a company ID.");
	const copied: Record<string, number> = {};
	await db.query("BEGIN");
	try {
		for (const table of COMPANY_TABLES) {
			// Table names come from the list above, never from user input; the company ID is a parameter.
			await setTenant(db, "demo-company");
			const { rows } = await db.query<{ data: unknown[] }>(
				`SELECT coalesce(jsonb_agg((to_jsonb(t) - 'row_id') || jsonb_build_object('org_id', $1::text)), '[]') AS data
				 FROM ${table} t WHERE org_id = 'demo-company'`,
				[targetOrgId],
			);
			await setTenant(db, targetOrgId);
			// The spreadsheet's rows have no business key (only a row number), so they are copied
			// only when the company has none yet. Other tables skip rows whose key already exists.
			if (table === "staging.flat_sales") {
				const existing = await db.query("SELECT 1 FROM staging.flat_sales WHERE org_id = $1 LIMIT 1", [targetOrgId]);
				if (existing.rowCount) {
					copied[table] = 0;
					continue;
				}
			}
			const cols = (
				await db.query<{ column_name: string }>(
					`SELECT column_name FROM information_schema.columns
					 WHERE table_schema = $1 AND table_name = $2 AND column_name <> 'row_id' ORDER BY ordinal_position`,
					table.includes(".") ? table.split(".") : ["public", table],
				)
			).rows
				.map((r) => `"${r.column_name}"`)
				.join(", ");
			const result = await db.query(
				`INSERT INTO ${table} (${cols})
				 SELECT ${cols} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)
				 ON CONFLICT DO NOTHING`,
				[JSON.stringify(rows[0]!.data)],
			);
			copied[table] = result.rowCount ?? 0;
		}
		await db.query("COMMIT");
	} catch (error) {
		await db.query("ROLLBACK");
		throw error;
	}
	return copied;
}
