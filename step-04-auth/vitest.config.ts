import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Tests run in the Workers runtime with a fresh local D1 and KV. The auth tables are created from
// the same migration files the real database uses (applied in test/apply-migrations.ts).
export default defineConfig(async () => {
	const migrations = await readD1Migrations("./migrations");
	return {
		plugins: [
			cloudflareTest({
				config: true,
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						// A throwaway value for tests only; never a real secret.
						BETTER_AUTH_SECRET: "test-only-secret-for-vitest-0123456789abcdef",
					},
				},
			}),
		],
		test: { setupFiles: ["./test/apply-migrations.ts"] },
	};
});
