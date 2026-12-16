import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { builtinModules } from "node:module";
import { defineConfig } from "vite-plus";
import { TEST_DATABASE_URL, TEST_ENTERPRISE_DATABASE_URL } from "./test/database-url.ts";

// Tests run in the Workers runtime with a fresh local D1 (sign-in) and a real local Postgres for
// the sales data (PGlite, started by test/global-setup.ts). The auth tables are created from the
// same migration files the real database uses (applied in test/apply-migrations.ts).
export default defineConfig(async () => {
	const migrations = await readD1Migrations("./migrations");
	return {
		plugins: [
			cloudflareTest({
				config: true,
				// Never reach Cloudflare from a test (the AI binding would otherwise be remote).
				remoteBindings: false,
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						// Throwaway values for tests only; never real secrets.
						BETTER_AUTH_SECRET: "test-only-secret-for-vitest-0123456789abcdef",
						// The offline, deterministic embedder: tests and CI need no network or login.
						EMBEDDER: "test",
					},
					// The Worker reaches the two test databases through local Hyperdrives, like Neon in production.
					hyperdrives: { HYPERDRIVE: TEST_DATABASE_URL, HYPERDRIVE_ENTERPRISE: TEST_ENTERPRISE_DATABASE_URL },
				},
			}),
		],
		test: {
			globalSetup: ["./test/global-setup.ts"],
			// One test file at a time: the test databases have one shared session (see global-setup.ts).
			fileParallelism: false,
			setupFiles: ["./test/apply-migrations.ts"],
			// pg is a CommonJS package; pre-bundling it lets the Workers test runtime load it.
			// Node built-ins (events, util, net...) stay as imports: the Workers runtime provides them.
			deps: {
				optimizer: {
					ssr: {
						enabled: true,
						include: ["pg"],
						rolldownOptions: { external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`), "cloudflare:sockets"] },
					},
				},
			},
		},
	};
});
