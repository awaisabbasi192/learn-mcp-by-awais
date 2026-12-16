// The tenant router: the ONE place the Worker talks to Neon. Tools never open a connection or a
// transaction, and never know which database or tier they are using: they call forTenant.
//
//   tool ──► forTenant(ctx, fn)
//              ├─ pick the database from the tenant context:
//              │     tier shared     → HYPERDRIVE             (shared database, row-level security)
//              │     tier enterprise → HYPERDRIVE_ENTERPRISE  (the company's own Neon database)
//              ├─ connect through that Hyperdrive config, as stockroom_app
//              ├─ BEGIN
//              ├─ set_config('app.tenant_id', <company from the verified token>, true)
//              ├─ fn(db)  the tool's fixed queries (which ALSO filter on org_id: two guards)
//              ├─ COMMIT  (or ROLLBACK if anything failed: all or nothing)
//              └─ close   (Hyperdrive keeps the real connection open for the next request)
//
// The company is set inside the transaction ("true" = this transaction only), never on the
// connection, so a pooled connection can never carry one company's setting into the next request.
// Row-level security runs in the dedicated database too: defence in depth, even with one company.

import { env } from "cloudflare:workers";
import pg from "pg";
import type { TenantContext, TenantDatabase, Tier } from "./tenant.ts";

const HYPERDRIVES: Record<TenantDatabase, () => Hyperdrive> = {
	HYPERDRIVE: () => env.HYPERDRIVE,
	HYPERDRIVE_ENTERPRISE: () => env.HYPERDRIVE_ENTERPRISE,
};

async function inTransaction<T>(database: TenantDatabase, orgId: string, fn: (db: pg.Client) => Promise<T>): Promise<T> {
	const db = new pg.Client({ connectionString: HYPERDRIVES[database]().connectionString });
	// Without a listener, a dropped connection is an unhandled error that crashes the request.
	// With one, it is logged (no rows, no connection string) and the running query fails normally.
	db.on("error", (error) => console.error(JSON.stringify({ event: "db_connection_error", code: (error as { code?: string }).code ?? "unknown" })));
	await db.connect();
	try {
		await db.query("BEGIN");
		try {
			// A parameter ($1), never pasted into the SQL text.
			await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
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

// Where does this company's data live? Asked once per request, by the /mcp lock, of the SHARED
// database's tenants table, with the company set so row-level security shows only its own row.
// No row means the default: shared.
export async function lookupTier(orgId: string): Promise<{ tier: Tier; database: TenantDatabase }> {
	const row = await inTransaction("HYPERDRIVE", orgId, async (db) => {
		const { rows } = await db.query<{ tier: Tier; database: TenantDatabase }>("SELECT tier, database FROM tenants WHERE org_id = $1", [orgId]);
		return rows[0];
	});
	return row ?? { tier: "shared", database: "HYPERDRIVE" };
}

export async function forTenant<T>(ctx: Pick<TenantContext, "orgId" | "database" | "tier" | "requestId">, fn: (db: pg.Client) => Promise<T>): Promise<T> {
	// Which database each company's queries reached, without any row data: the proof in the logs.
	console.log(JSON.stringify({ event: "tenant_db", org: ctx.orgId, tier: ctx.tier, database: ctx.database, requestId: ctx.requestId }));
	return inTransaction(ctx.database, ctx.orgId, fn);
}
