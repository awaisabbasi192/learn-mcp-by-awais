// Gives stockroom_app (the Worker's role, made by migration 005) a new random password on one Neon
// branch, and writes where to use it straight into a git-ignored file. The password is never printed,
// so it never appears in a terminal, a chat or git.
//
//   npm run db:app-password -- --env-file .dev.vars    --for dev         → .env.app-dev (local npm run dev)
//   npm run db:app-password -- --env-file .env.step-06 --for hyperdrive  → hyperdrive.json (cf hyperdrive create)
//
// Run it again any time to rotate the password; then update the place that uses it.

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { connect, connectionString } from "./neon-cli.ts";

const target = process.argv[process.argv.indexOf("--for") + 1];
if (target !== "dev" && target !== "hyperdrive") throw new Error("Say where the password goes: --for dev or --for hyperdrive.");

// 32 random bytes in base64url: letters, digits, - and _ only, so it is safe inside SQL quotes.
const password = randomBytes(32).toString("base64url");
const db = await connect();
await db.query(`ALTER ROLE stockroom_app WITH LOGIN PASSWORD '${password}'`);
await db.end();

const owner = new URL(connectionString());
if (target === "dev") {
	// Local runs use Neon's pooled endpoint, the same as the owner's string, but as stockroom_app.
	const app = new URL(owner);
	app.username = "stockroom_app";
	app.password = password;
	writeFileSync(".env.app-dev", `APP_DATABASE_URL=${app.toString()}\n`);
	console.log("stockroom_app's password was set on this branch and written to .env.app-dev (git-ignored).");
} else {
	// Hyperdrive does its own pooling, so it connects to the DIRECT endpoint (without -pooler).
	const body = {
		name: "learn-mcp-step-06-neon",
		origin: {
			scheme: "postgresql",
			host: owner.hostname.replace("-pooler", ""),
			port: 5432,
			database: owner.pathname.slice(1),
			user: "stockroom_app",
			password,
		},
		// Off: a cached answer doesn't know which company asked for it (book lesson 19.9).
		caching: { disabled: true },
	};
	writeFileSync("hyperdrive.json", JSON.stringify(body, null, 2));
	console.log("stockroom_app's password was set on this branch and written to hyperdrive.json (git-ignored).");
	console.log("Now run, in your own terminal:  npx cf hyperdrive create --body (Get-Content hyperdrive.json -Raw)");
}
