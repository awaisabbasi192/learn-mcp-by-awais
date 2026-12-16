// npm run db:seed -- <companyId> [--env-file <file>]: copies the demo sales into one company,
// in the database the tenant router sends it to (its tier, from the tenants table):
//   shared      → the shared database (neondb)
//   enterprise  → its dedicated database (stockroom_enterprise)
// So set the tier FIRST (npm run db:set-tier), then seed.
// Find your company ID with: npx cf d1 query <auth database id> --sql 'SELECT id, name FROM organization'
import { copyDemoData, setTenant } from "./migrations.ts";
import { connect, connectionStringFor } from "./neon-cli.ts";
import { TENANT_DATABASES } from "./tenant-databases.ts";

const orgId = process.argv[2];
if (!orgId || orgId.startsWith("--")) {
	console.error("Usage: npm run db:seed -- <companyId> [--env-file <file>]");
	process.exit(1);
}

// Where does this company live? Ask the router's map in the shared database.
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

const db = await connect(connectionStringFor(target.database));
try {
	console.log(`Seeding ${orgId} in ${target.database} (${binding}).`);
	console.log("Copied rows:", await copyDemoData(db, orgId));
} finally {
	await db.end();
}
