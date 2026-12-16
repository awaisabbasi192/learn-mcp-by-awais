// Runs the same numbered migrations on EVERY tenant database of a branch, so the shared database
// and each dedicated one always have identical tables. A dedicated database that doesn't exist
// yet is created first.
//
//   npm run db:migrate:all                           (dev branch, from .dev.vars)
//   npm run db:migrate:all -- --env-file .env.step-07 (production branch)

import { applyMigrations } from "./migrations.ts";
import { connect, connectionStringFor } from "./neon-cli.ts";
import { TENANT_DATABASES } from "./tenant-databases.ts";

const shared = await connect();
for (const { database } of TENANT_DATABASES) {
	const exists = await shared.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
	if (!exists.rowCount) {
		// The name comes from tenant-databases.ts, never from input, and is checked anyway.
		if (!/^[a-z_][a-z0-9_]*$/.test(database)) throw new Error(`Bad database name: ${database}`);
		await shared.query(`CREATE DATABASE ${database}`);
		console.log(`Created database ${database}`);
	}
}
await shared.end();

for (const { database } of TENANT_DATABASES) {
	const db = await connect(connectionStringFor(database));
	try {
		const applied = await applyMigrations(db, "db/migrations");
		console.log(`  ${database}: ${applied.length ? `applied ${applied.join(", ")}` : "already up to date"}`);
	} finally {
		await db.end();
	}
}
