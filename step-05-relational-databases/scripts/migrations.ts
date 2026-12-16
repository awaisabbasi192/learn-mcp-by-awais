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

// Copies the demo company's sales into another company, so a signed-in user sees data.
// Safe to run twice: rows that already exist are skipped. IDs stay the same, which is fine
// because the company is part of every key.
export async function copyDemoData(db: ClientBase, targetOrgId: string): Promise<Record<string, number>> {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(targetOrgId)) throw new Error("That doesn't look like a company ID.");
	const copied: Record<string, number> = {};
	await db.query("BEGIN");
	try {
		for (const table of COMPANY_TABLES) {
			// Every column except org_id (and the spreadsheet's own row number), copied as-is.
			const { rows } = await db.query<{ column_name: string }>(
				`SELECT column_name FROM information_schema.columns
				 WHERE table_schema = $1 AND table_name = $2 AND column_name NOT IN ('org_id', 'row_id')
				 ORDER BY ordinal_position`,
				table.includes(".") ? table.split(".") : ["public", table],
			);
			const cols = rows.map((r) => `"${r.column_name}"`).join(", ");
			// Table and column names come from this file and the database, never from user input;
			// the company ID is a parameter ($1).
			// ON CONFLICT skips rows whose key already exists. The spreadsheet's rows have no business
			// key (only a row number), so they are copied only when the company has none yet.
			const result = await db.query(
				`INSERT INTO ${table} (org_id, ${cols})
				 SELECT $1, ${cols} FROM ${table} WHERE org_id = 'demo-company'
				 ${table === "staging.flat_sales" ? "AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)" : ""}
				 ON CONFLICT DO NOTHING`,
				[targetOrgId],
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
