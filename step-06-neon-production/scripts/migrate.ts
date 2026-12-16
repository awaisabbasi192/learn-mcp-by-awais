// npm run db:migrate [-- --env-file <file>]: applies the new files in db/migrations/ to Neon.
import { applyMigrations } from "./migrations.ts";
import { connect } from "./neon-cli.ts";

const db = await connect();
try {
	const applied = await applyMigrations(db, "db/migrations");
	console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Nothing to apply: the database is up to date.");
} finally {
	await db.end();
}
