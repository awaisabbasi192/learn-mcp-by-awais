// Shared by the db:* npm scripts: reads the connection string and opens one connection.
//
// The string comes from the DATABASE_URL environment variable, or from a git-ignored env file
// (.dev.vars by default, or --env-file <file>), so it never appears in a command or in git.
// It is the OWNER's string for the branch's shared database (neondb).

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

// The same server and owner, but another database on it (e.g. an enterprise company's).
export function connectionStringFor(database: string): string {
	const url = new URL(connectionString());
	url.pathname = `/${database}`;
	return url.toString();
}

export async function connect(url = connectionString()): Promise<pg.Client> {
	const client = new pg.Client({ connectionString: url });
	// Without a listener, a dropped connection would crash the script with an unhandled error.
	client.on("error", (error) => console.error("Database connection error:", error.message));
	await client.connect();
	// Show which database this is (host and name only, never the password).
	const { hostname, pathname } = new URL(url);
	console.log(`Connected to ${hostname}${pathname}`);
	return client;
}
