// Runs once, in Node, before the tests: starts a real Postgres engine (PGlite) on this computer and
// applies the same migrations Neon gets. A mock couldn't catch a wrong SQL statement; this can.
// Nothing is sent to Neon, so the tests are safe to run any time.
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { applyMigrations } from "../scripts/migrations.ts";
import { TEST_DATABASE_URL, TEST_DATABASE_PORT } from "./database-url.ts";

export default async function setup(): Promise<() => Promise<void>> {
	const db = await PGlite.create();
	const server = new PGLiteSocketServer({ db, port: TEST_DATABASE_PORT, host: "127.0.0.1" });
	await server.start();
	const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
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
