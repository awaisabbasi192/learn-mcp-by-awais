// Creates the Hyperdrive configs from the hyperdrive-<binding>.json files written by
// scripts/set-app-password.ts: one per tenant database.
//
// Why a script: Windows PowerShell 5.1 strips the " marks from an argument it passes to another
// program, so `cf hyperdrive create --body (Get-Content file -Raw)` arrives as broken JSON. Here
// Node passes the JSON to cf directly, with no shell in between to change it.
//
// You run it yourself (`npm run hyperdrive:create`), because each request holds the database
// password. It prints only each config's binding and ID, never the password, and deletes each
// file once its config exists.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { TENANT_DATABASES } from "./tenant-databases.ts";

let failed = false;
for (const { binding } of TENANT_DATABASES) {
	const file = `hyperdrive-${binding}.json`;
	if (!existsSync(file)) continue;
	const body = readFileSync(file, "utf8");
	JSON.parse(body); // fail here, clearly, if the file is broken
	const result = spawnSync(process.execPath, ["node_modules/cf/bin/cf", "hyperdrive", "create", "--body", body], { encoding: "utf8" });
	const output = `${result.stdout}\n${result.stderr}`;
	const id = output.match(/\b([0-9a-f]{32})\b/)?.[1];
	if (result.status === 0 && id) {
		rmSync(file);
		console.log(`✅ ${binding}: ${id}`);
	} else {
		failed = true;
		// Show cf's error, but never a line that could contain the password.
		const safe = output.split("\n").filter((line) => !/password/i.test(line)).join("\n").trim();
		console.log(`❌ ${binding}: cf couldn't create it (exit code ${result.status}). ${file} was kept.\n${safe}`);
	}
}
console.log(failed ? "Fix the error above and run it again." : "Give Claude only the binding names and IDs above.");
if (failed) process.exitCode = 1;
