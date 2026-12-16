import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The address this Worker is reached at. Tokens are issued for <address>/mcp, so it must be exact:
// the live workers.dev address when deployed, the local dev server for `npm run dev`, and plain
// http://localhost for the tests (which send their requests there).
function publicUrl(mode: string | undefined): string {
	if (mode === "development") return "http://localhost:5173";
	if (mode === "test") return "http://localhost";
	return "https://learn-mcp-step-04.awaisabbaxi08.workers.dev";
}

// Cloudflare's settings for this Worker (replaces the old wrangler.jsonc).
// A function, so it can pick the address for the mode it runs in.
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-04",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-13",
		entrypoint,
		// Workers Logs, so problems can be traced. Query strings are removed because OAuth sends
		// one-time codes and signed requests in them, and those must never be stored in logs.
		observability: { enabled: true, redactQueryString: true },
		env: {
			// The notes live in Workers KV, which every copy of the Worker can read.
			// This step's own namespace (learn-mcp-step-04-notes), never an earlier or later step's.
			NOTES: bindings.kv({ id: "dfd20befe9ea4bc9bf1d2ac996276c66" }),
			// Sign-in data only (users, sessions, companies, roles, connected apps), never business data.
			// This step's own database (learn-mcp-step-04-auth).
			AUTH_DB: bindings.d1({ id: "3ba0c36f-f556-4d44-b62f-25f672e9f865" }),
			// The public address of this Worker. Tokens are issued for it, so a token for another server is refused.
			BETTER_AUTH_URL: bindings.text(publicUrl(mode)),
			// Open app registration (Dynamic Client Registration): only for local development and the
			// tests, which use a plain test client. Off when deployed (see src/auth-plugins.ts).
			ALLOW_OPEN_CLIENT_REGISTRATION: bindings.text(mode === "development" || mode === "test" ? "true" : "false"),
			// Signs sessions and keys. Set with `cf workers secrets update`, run by you, and in .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
