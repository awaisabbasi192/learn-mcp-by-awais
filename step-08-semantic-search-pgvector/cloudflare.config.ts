import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The address this Worker is reached at. Tokens are issued for <address>/mcp, so it must be exact:
// the live workers.dev address when deployed, the local dev server for `npm run dev`, and plain
// http://localhost for the tests (which send their requests there).
function publicUrl(mode: string | undefined): string {
	if (mode === "development") return "http://localhost:5173";
	if (mode === "test") return "http://localhost";
	return "https://learn-mcp-step-08.awaisabbaxi08.workers.dev";
}

// For `npm run dev` only: where the local Worker connects instead of each real Hyperdrive config.
// These include the password, so they live in a git-ignored file (.env.app-dev, written by
// scripts/set-app-password.ts), never in this file. They reach the step-08-dev branch as
// stockroom_app, the same role the deployed Worker uses, so local runs obey row-level security too.
function localDatabaseUrl(binding: string): string | undefined {
	if (!existsSync(".env.app-dev")) return undefined;
	const line = readFileSync(".env.app-dev", "utf8").split("\n").find((l) => l.startsWith(binding + "_URL="));
	return line?.slice(binding.length + 5).trim();
}

// Cloudflare's settings for this Worker (replaces the old wrangler.jsonc).
// A function, so it can pick the address for the mode it runs in.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-08",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-16",
		entrypoint,
		// Workers Logs, so problems can be traced. Query strings are removed because OAuth sends
		// one-time codes and signed requests in them, and those must never be stored in logs.
		observability: { enabled: true, redactQueryString: true },
		env: {
			// Sign-in data only (users, sessions, companies, roles, connected apps), never business data.
			// This step's own database (learn-mcp-step-08-auth).
			AUTH_DB: bindings.d1({ id: "93e0be9b-59dd-45d4-9e62-bd47e01209bc" }),
			// The public address of this Worker. Tokens are issued for it, so a token for another server is refused.
			BETTER_AUTH_URL: bindings.text(publicUrl(mode)),
			// Open app registration (Dynamic Client Registration): only for local development and the
			// tests, which use a plain test client. Off when deployed (see src/auth-plugins.ts).
			ALLOW_OPEN_CLIENT_REGISTRATION: bindings.text(mode === "development" || mode === "test" ? "true" : "false"),
			// Business data: Neon (branch step-08) through Hyperdrive, a pool of warm connections near
			// each database. The Worker holds no connection string or password: Hyperdrive has them.
			// Both connect as stockroom_app (no BYPASSRLS), with query caching OFF, because a cached
			// answer doesn't know which company asked for it. The tenant router (src/db.ts) picks one.
			//   HYPERDRIVE             the SHARED database (neondb): most companies, row-level security
			//   HYPERDRIVE_ENTERPRISE  a DEDICATED database (stockroom_enterprise) for one enterprise company
			HYPERDRIVE: bindings.hyperdrive({
				id: "b6fe60eb2a7f4f998de652a62710df42",
				dev: { connectionString: localDatabaseUrl("HYPERDRIVE") },
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "abc248bcc9a247b697b4921c4c1b237b",
				dev: { connectionString: localDatabaseUrl("HYPERDRIVE_ENTERPRISE") },
			}),
			// A cache of each company's settings, under org:<orgId>:settings (src/tenant.ts, tenantKey).
			// Neon is the source of truth; an update clears the company's entry.
			SETTINGS_CACHE: bindings.kv({ id: "d7ebc0a87859460ca9f5dd0c9adc30e9" }),
			// Workers AI: turns text into embeddings with @cf/baai/bge-m3 (1,024 numbers per text),
			// for search by meaning (src/embedding.ts). Always remote: there is no local model.
			AI: bindings.ai(),
			// Which embedder the Worker uses: "bge-m3" (the real model) or "test" (a deterministic
			// offline stand-in, only for unit tests and CI). Tests override this to "test".
			EMBEDDER: bindings.text("bge-m3"),
			// Signs sessions and keys. Set with `cf workers secrets update`, run by you, and in .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
