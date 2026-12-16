// Moves a company to a tier: which database the tenant router sends it to.
//
//   npm run db:set-tier -- <companyId> enterprise [--env-file .env.step-08]
//   npm run db:set-tier -- <companyId> shared     [--env-file .env.step-08]
//
// It only changes the router's map in the shared database. Moving existing rows between databases
// is a separate job (a copy, then a check, then a delete), so do it before or after this, not never.

import { setTenant } from "./migrations.ts";
import { connect } from "./neon-cli.ts";

const [orgId, tier] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--env-file");
if (!orgId || !/^[A-Za-z0-9_-]{1,64}$/.test(orgId)) throw new Error("Give a company ID.");
if (tier !== "shared" && tier !== "enterprise") throw new Error("The tier is shared or enterprise.");

const db = await connect();
await db.query("BEGIN");
// Row-level security is forced on tenants too, so even the owner says which company it means.
await setTenant(db, orgId);
await db.query(
	`INSERT INTO tenants (org_id, tier, database) VALUES ($1, $2, $3)
	 ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, database = excluded.database`,
	[orgId, tier, tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE"],
);
await db.query("COMMIT");
await db.end();
console.log(`${orgId} is now ${tier}.`);
