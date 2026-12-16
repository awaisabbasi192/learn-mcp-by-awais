// The ONE place the Worker talks to Neon (the business database). Tools never open a connection
// or a transaction themselves: they call forTenant.
//
//   tool ──► forTenant(identity, fn)
//              ├─ connect through Hyperdrive (a pool of warm connections near Neon), as stockroom_app
//              ├─ BEGIN
//              ├─ set_config('app.tenant_id', <company from the verified token>, true)
//              │      ↳ row-level security now shows this transaction only that company's rows
//              ├─ fn(db)  the tool's fixed queries (which ALSO filter on org_id: two guards)
//              ├─ COMMIT  (or ROLLBACK if anything failed: all or nothing)
//              └─ close   (Hyperdrive keeps the real connection to Neon open for the next request)
//
// The "true" in set_config means "for this transaction only". When the transaction ends, the
// setting is gone, so a pooled connection can never carry one company's setting into the next
// request. That's why the company is set inside the transaction, never on the connection.

import { env } from "cloudflare:workers";
import pg from "pg";
import type { Identity } from "./tenant.ts";

export async function forTenant<T>(identity: Pick<Identity, "orgId">, fn: (db: pg.Client) => Promise<T>): Promise<T> {
	const db = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString });
	// Without a listener, a dropped connection is an unhandled error that crashes the request.
	// With one, it is logged (no rows, no connection string) and the running query fails normally.
	db.on("error", (error) => console.error(JSON.stringify({ event: "db_connection_error", code: (error as { code?: string }).code ?? "unknown" })));
	await db.connect();
	try {
		await db.query("BEGIN");
		try {
			// A parameter ($1), never pasted into the SQL text.
			await db.query("SELECT set_config('app.tenant_id', $1, true)", [identity.orgId]);
			const result = await fn(db);
			await db.query("COMMIT");
			return result;
		} catch (error) {
			await db.query("ROLLBACK").catch(() => {});
			throw error;
		}
	} finally {
		await db.end();
	}
}
