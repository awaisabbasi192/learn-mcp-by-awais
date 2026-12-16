import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The address this Worker is reached at. Tokens are issued for <address>/mcp, so it must be exact:
// the live workers.dev address when deployed, the local dev server for `npm run dev`, and plain
// http://localhost for the tests (which send their requests there).
function publicUrl(mode: string | undefined): string {
	if (mode === "development") return "http://localhost:5173";
	if (mode === "test") return "http://localhost";
	return "https://learn-mcp-step-06.awaisabbaxi08.workers.dev";
}

// For `npm run dev` only: where the local Worker connects instead of the real Hyperdrive. It must
// include the password, so it lives in a git-ignored file (.env.app-dev, written by
// scripts/set-app-password.ts), never in this file. It connects to the step-06-dev branch as
// stockroom_app, the same role the deployed Worker uses, so local runs obey row-level security too.
function localDatabaseUrl(): string | undefined {
	if (!existsSync(".env.app-dev")) return undefined;
	return readFileSync(".env.app-dev", "utf8").match(/^APP_DATABASE_URL=(.+)$/m)?.[1]?.trim();
}

// Cloudflare's settings for this Worker (replaces the old wrangler.jsonc).
// A function, so it can pick the address for the mode it runs in.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-06",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-16",
		entrypoint,
		// Workers Logs, so problems can be traced. Query strings are removed because OAuth sends
		// one-time codes and signed requests in them, and those must never be stored in logs.
		observability: { enabled: true, redactQueryString: true },
		env: {
			// Sign-in data only (users, sessions, companies, roles, connected apps), never business data.
			// This step's own database (learn-mcp-step-06-auth).
			AUTH_DB: bindings.d1({ id: "b1a89481-9ff7-470d-b7e1-ce09a97f186d" }),
			// The public address of this Worker. Tokens are issued for it, so a token for another server is refused.
			BETTER_AUTH_URL: bindings.text(publicUrl(mode)),
			// Open app registration (Dynamic Client Registration): only for local development and the
			// tests, which use a plain test client. Off when deployed (see src/auth-plugins.ts).
			ALLOW_OPEN_CLIENT_REGISTRATION: bindings.text(mode === "development" || mode === "test" ? "true" : "false"),
			// Business data: Neon (branch step-06) through Hyperdrive, a pool of warm connections near
			// the database. The Worker holds no connection string or password: Hyperdrive has them.
			// Hyperdrive connects as stockroom_app (no BYPASSRLS), and its query caching is OFF,
			// because a cached answer doesn't know which company asked for it.
			HYPERDRIVE: bindings.hyperdrive({
				id: "775fcc6b69b94e32b770ac600b91d828",
				dev: { connectionString: localDatabaseUrl() },
			}),
			// Signs sessions and keys. Set with `cf workers secrets update`, run by you, and in .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
