// Every tenant database on a Neon branch, and the Worker binding that reaches each one.
// Add a line here (and a Hyperdrive binding in cloudflare.config.ts) for each new dedicated database.
//
//   neondb                the SHARED database: most companies, kept apart by row-level security
//   stockroom_enterprise  a DEDICATED database for one enterprise company

export const TENANT_DATABASES = [
	{ database: "neondb", binding: "HYPERDRIVE" },
	{ database: "stockroom_enterprise", binding: "HYPERDRIVE_ENTERPRISE" },
] as const;

// Opens a connection (as the owner) to the database the tenant router uses for one company:
// it reads the company's tier from the shared database's tenants table (no row = shared).
export async function connectToCompanyDatabase(orgId: string) {
	const { connect, connectionStringFor } = await import("./neon-cli.ts");
	const { setTenant } = await import("./migrations.ts");
	const shared = await connect();
	let binding = "HYPERDRIVE";
	try {
		await shared.query("BEGIN");
		await setTenant(shared, orgId);
		const { rows } = await shared.query<{ database: string }>("SELECT database FROM tenants WHERE org_id = $1", [orgId]);
		await shared.query("COMMIT");
		binding = rows[0]?.database ?? "HYPERDRIVE";
	} finally {
		await shared.end();
	}
	const target = TENANT_DATABASES.find((d) => d.binding === binding);
	if (!target) throw new Error(`No database for binding ${binding} in scripts/tenant-databases.ts.`);
	console.log(`${orgId} lives in ${target.database} (${binding}).`);
	return connect(connectionStringFor(target.database));
}
