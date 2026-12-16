// Shared by the db:* npm scripts: reads the connection string and opens one connection.
//
// The string comes from the DATABASE_URL environment variable, or from a git-ignored env file
// (.dev.vars by default, or --env-file <file>), so it never appears in a command or in git.

import { readFileSync } from "node:fs";
import pg from "pg";

export function connectionString(): string {
	if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
	const flag = process.argv.indexOf("--env-file");
	const file = flag > -1 ? process.argv[flag + 1]! : ".dev.vars";
	const match = readFileSync(file, "utf8").match(/^DATABASE_URL=(.+)$/m);
	if (!match) throw new Error(`No DATABASE_URL in ${file}.`);
	return match[1]!.trim();
}

export async function connect(): Promise<pg.Client> {
	const client = new pg.Client({ connectionString: connectionString() });
	// Without a listener, a dropped connection would crash the script with an unhandled error.
	client.on("error", (error) => console.error("Database connection error:", error.message));
	await client.connect();
	// Show which database this is (host only, never the password), so it's clear where changes go.
	const host = new URL(connectionString()).hostname;
	console.log(`Connected to ${host}`);
	return client;
}
