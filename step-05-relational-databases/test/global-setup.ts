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
	await client.end();
	return async () => {
		await server.stop();
		await db.close();
	};
}
