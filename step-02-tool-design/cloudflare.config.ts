import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Cloudflare's settings for this Worker (replaces the old wrangler.jsonc).
export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-02",
		// Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			// The notes live in Workers KV, which every copy of the Worker can read.
			// This step's own namespace (learn-mcp-step-02-notes), never step 1's or a later step's.
			NOTES: bindings.kv({ id: "d688bbca2465447d9d9c44522407b7d2" }),
		},
	},
});
