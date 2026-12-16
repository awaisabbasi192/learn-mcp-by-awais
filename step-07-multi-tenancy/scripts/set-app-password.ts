// Gives stockroom_app (the Worker's role, made by migration 005) a new random password on one Neon
// branch, and writes where to use it straight into git-ignored files. The password is never printed,
// so it never appears in a terminal, a chat or git.
//
// A Neon role belongs to the whole branch, so ONE password covers every tenant database on it.
//
//   npm run db:app-password -- --for dev                               → .env.app-dev (local npm run dev)
//   npm run db:app-password -- --env-file .env.step-07 --for hyperdrive → hyperdrive-<binding>.json, one per database
//
// Run it again any time to rotate the password; then update every place that uses it.

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { connect, connectionStringFor } from "./neon-cli.ts";
import { TENANT_DATABASES } from "./tenant-databases.ts";

const target = process.argv[process.argv.indexOf("--for") + 1];
if (target !== "dev" && target !== "hyperdrive") throw new Error("Say where the password goes: --for dev or --for hyperdrive.");

// 32 random bytes in base64url: letters, digits, - and _ only, so it is safe inside SQL quotes.
const password = randomBytes(32).toString("base64url");
const db = await connect();
await db.query(`ALTER ROLE stockroom_app WITH LOGIN PASSWORD '${password}'`);
await db.end();

if (target === "dev") {
	// Local runs use Neon's pooled endpoint, as stockroom_app, one line per tenant database.
	const lines = TENANT_DATABASES.map(({ database, binding }) => {
		const app = new URL(connectionStringFor(database));
		app.username = "stockroom_app";
		app.password = password;
		return `${binding}_URL=${app.toString()}`;
	});
	writeFileSync(".env.app-dev", `${lines.join("\n")}\n`);
	console.log("stockroom_app's password was set on this branch and written to .env.app-dev (git-ignored).");
} else {
	for (const { database, binding } of TENANT_DATABASES) {
		const owner = new URL(connectionStringFor(database));
		// Hyperdrive does its own pooling, so it connects to the DIRECT endpoint (without -pooler).
		const body = {
			name: `learn-mcp-step-07-${database.replaceAll("_", "-")}`,
			origin: {
				scheme: "postgresql",
				host: owner.hostname.replace("-pooler", ""),
				port: 5432,
				database,
				user: "stockroom_app",
				password,
			},
			// Off: a cached answer doesn't know which company asked for it (book lesson 19.9).
			caching: { disabled: true },
		};
		writeFileSync(`hyperdrive-${binding}.json`, JSON.stringify(body, null, 2));
		console.log(`Written hyperdrive-${binding}.json (git-ignored) for the ${database} database.`);
	}
	console.log("Now run, in your own terminal:  npm run hyperdrive:create");
}
