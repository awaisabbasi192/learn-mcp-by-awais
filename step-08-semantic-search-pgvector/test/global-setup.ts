// Runs once, in Node, before the tests: starts two real Postgres engines (PGlite) on this computer,
// one for the shared database and one for the enterprise company's dedicated database, and applies
// the same migrations to both, just as npm run db:migrate:all does on Neon. A mock couldn't catch a
// wrong SQL statement; this can. Nothing is sent to Neon, so the tests are safe to run any time.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { applyMigrations } from "../scripts/migrations.ts";
import { TEST_DATABASE_PORT, TEST_DATABASE_URL, TEST_ENTERPRISE_DATABASE_PORT, TEST_ENTERPRISE_DATABASE_URL } from "./database-url.ts";

async function startDatabase(port: number, url: string) {
	// With pgvector, like Neon: the vector type, the <=> operator and HNSW indexes.
	const db = await PGlite.create({ extensions: { vector } });
	const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
	await server.start();
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	await applyMigrations(client, "db/migrations");
	// From here on, this Postgres acts as stockroom_app: the role the Worker uses in production,
	// with no BYPASSRLS. (PGlite has one session shared by every connection, so this setting stays.)
	// A superuser would skip row-level security, and the tests would prove nothing.
	await client.query("SET ROLE stockroom_app");
	await client.end();
	return async () => {
		await server.stop();
		await db.close();
	};
}

export default async function setup(): Promise<() => Promise<void>> {
	const stopShared = await startDatabase(TEST_DATABASE_PORT, TEST_DATABASE_URL);
	const stopEnterprise = await startDatabase(TEST_ENTERPRISE_DATABASE_PORT, TEST_ENTERPRISE_DATABASE_URL);
	return async () => {
		await stopShared();
		await stopEnterprise();
	};
}
