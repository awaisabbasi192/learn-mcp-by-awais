// npm run db:seed -- <companyId> [--env-file <file>]: copies the demo sales into one company.
// Find your company ID with: npx cf d1 query <auth database id> --sql 'SELECT id, name FROM organization'
import { copyDemoData } from "./migrations.ts";
import { connect } from "./neon-cli.ts";

const orgId = process.argv[2];
if (!orgId || orgId.startsWith("--")) {
	console.error("Usage: npm run db:seed -- <companyId> [--env-file <file>]");
	process.exit(1);
}
const db = await connect();
try {
	console.log("Copied rows:", await copyDemoData(db, orgId));
} finally {
	await db.end();
}
