// Creates the Hyperdrive config from hyperdrive.json (written by scripts/set-app-password.ts).
//
// Why a script: Windows PowerShell 5.1 strips the " marks from an argument it passes to another
// program, so `cf hyperdrive create --body (Get-Content hyperdrive.json -Raw)` arrives as broken
// JSON. Here Node passes the JSON to cf directly, with no shell in between to change it.
//
// You run it yourself (`npm run hyperdrive:create`), because the request holds the database password.
// It prints only the new config's ID and name, never the password, then deletes hyperdrive.json.

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";

const body = readFileSync("hyperdrive.json", "utf8");
JSON.parse(body); // fail here, clearly, if the file is broken

const result = spawnSync(process.execPath, ["node_modules/cf/bin/cf", "hyperdrive", "create", "--body", body], { encoding: "utf8" });
const output = `${result.stdout}\n${result.stderr}`;
const id = output.match(/\b([0-9a-f]{32})\b/)?.[1];

if (result.status === 0 && id) {
	rmSync("hyperdrive.json");
	console.log(`✅ Hyperdrive config created. ID: ${id}`);
	console.log("hyperdrive.json was deleted. Give Claude only the ID above.");
} else {
	// Show cf's error, but never a line that could contain the password.
	const safe = output
		.split("\n")
		.filter((line) => !/password/i.test(line))
		.join("\n")
		.trim();
	console.log(`❌ cf couldn't create it (exit code ${result.status}). hyperdrive.json was kept.\n${safe}`);
	process.exitCode = 1;
}
