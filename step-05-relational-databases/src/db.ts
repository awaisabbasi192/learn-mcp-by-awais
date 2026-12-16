// The one place the Worker opens a connection to Neon (the business database).
//
//   tool ──► withDb(fn) ──► new pg Client ──► Neon ──► fn runs its fixed queries ──► client closed
//
// A Worker keeps nothing in memory between requests, so each tool call opens its own connection
// and closes it when it is done. Step 6 puts Hyperdrive in front, which keeps a pool of warm
// connections near Neon so this stays fast.

import { env } from "cloudflare:workers";
import pg from "pg";

export async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
	const db = new pg.Client({ connectionString: env.DATABASE_URL });
	// Without a listener, a dropped connection is an unhandled error that crashes the request.
	// With one, it is logged and the query that was running fails with a normal error instead.
	db.on("error", (error) => console.error(JSON.stringify({ event: "db_connection_error", message: error.message })));
	await db.connect();
	try {
		return await fn(db);
	} finally {
		await db.end();
	}
}
