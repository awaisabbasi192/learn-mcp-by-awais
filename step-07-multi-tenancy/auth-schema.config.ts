// Used only by Better Auth's CLI to generate the D1 tables (npm run auth:generate).
// The Worker never imports this file. It uses the same plugin list as the Worker, with
// placeholder values and an empty in-memory SQLite database (D1 speaks SQLite), so the CLI writes
// every table. Generating tables needs no real database, secret or URL.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authPlugins, ipAddressOptions, rateLimitOptions } from "./src/auth-plugins.ts";

export const auth = betterAuth({
	database: new DatabaseSync(":memory:"),
	baseURL: "https://example.invalid",
	secret: "only-used-to-generate-the-schema-not-a-real-secret",
	emailAndPassword: { enabled: true },
	rateLimit: rateLimitOptions,
	advanced: ipAddressOptions,
	plugins: authPlugins("https://example.invalid/mcp", async () => null, async () => [], true),
});
